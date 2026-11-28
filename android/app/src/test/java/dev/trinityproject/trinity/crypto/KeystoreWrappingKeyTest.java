package dev.trinityproject.trinity.crypto;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import java.io.File;
import java.security.GeneralSecurityException;
import java.security.KeyStoreException;
import java.security.SecureRandom;
import java.util.ArrayDeque;
import java.util.Deque;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class KeystoreWrappingKeyTest {

    @Rule
    public TemporaryFolder folder = new TemporaryFolder();

    private static final byte[] AAD = CryptoStores.associatedData("@a:example.org", "DEVICE");

    /**
     * An in-memory Keystore. Scripted answers come first: `null` is a lookup Android answered
     * "not there" (its own failures included), an exception one that failed loudly.
     */
    private static final class FakeKeystore implements KeystoreWrappingKey.Keystore {
        final Deque<Object> script = new ArrayDeque<>();
        final AtomicInteger finds = new AtomicInteger();
        final AtomicInteger generated = new AtomicInteger();
        volatile SecretKey stored;

        @Override
        public SecretKey find() throws GeneralSecurityException {
            finds.incrementAndGet();
            Object next;
            synchronized (script) {
                next = script.isEmpty() ? stored : script.poll();
            }
            if (next instanceof GeneralSecurityException) throw (GeneralSecurityException) next;
            if (next instanceof RuntimeException) throw (RuntimeException) next;
            return next == MISSING ? null : (SecretKey) next;
        }

        @Override
        public SecretKey generate() throws GeneralSecurityException {
            generated.incrementAndGet();
            stored = aes();
            return stored;
        }

        @Override
        public void delete() {
            stored = null;
        }

        void answer(Object... answers) {
            synchronized (script) {
                for (Object answer : answers) script.add(answer == null ? MISSING : answer);
            }
        }
    }

    private static final Object MISSING = new Object();

    private static SecretKey aes() {
        try {
            KeyGenerator generator = KeyGenerator.getInstance("AES");
            generator.init(256);
            return generator.generateKey();
        } catch (GeneralSecurityException error) {
            throw new IllegalStateException(error);
        }
    }

    private File root() {
        return new File(folder.getRoot(), "crypto");
    }

    private KeystoreWrappingKey wrapping(FakeKeystore keystore) {
        return new KeystoreWrappingKey(root(), keystore, 0);
    }

    private StoreKeys keys(FakeKeystore keystore) {
        return new StoreKeys(wrapping(keystore), new SecureRandom());
    }

    private File store(String device) {
        return CryptoStores.directory(folder.getRoot(), "@a:example.org", device);
    }

    @Test
    public void aFreshInstallGeneratesTheKeyOnceAndMarksIt() throws Exception {
        FakeKeystore keystore = new FakeKeystore();
        StoreKeys keys = keys(keystore);
        byte[] key = keys.getOrCreate(store("DEVICE"), AAD);
        assertEquals(1, keystore.generated.get());
        assertTrue(new File(root(), KeystoreWrappingKey.MARKER).exists());
        assertFalse(new File(root(), KeystoreWrappingKey.MARKER + ".partial").exists());
        // A second store reuses it.
        keys.getOrCreate(store("OTHER"), CryptoStores.associatedData("@a:example.org", "OTHER"));
        assertArrayEquals(key, keys.getOrCreate(store("DEVICE"), AAD));
        assertEquals(1, keystore.generated.get());
    }

    @Test
    public void aLookupThatFailsOnceIsNeverLostAndNeverGenerates() throws Exception {
        FakeKeystore keystore = new FakeKeystore();
        StoreKeys keys = keys(keystore);
        byte[] key = keys.getOrCreate(store("DEVICE"), AAD);

        // Android answered "not there" once (a swallowed failure), then the key.
        keystore.answer((Object) null);
        assertEquals(StoreKeys.Status.PRESENT, keys.status(store("DEVICE"), AAD));
        keystore.answer((Object) null);
        assertArrayEquals(key, keys.getOrCreate(store("DEVICE"), AAD));
        // A new store while the lookup misses: other stores' keys exist, so no new wrapping key.
        keystore.answer(null, null);
        keys.getOrCreate(store("NEW"), CryptoStores.associatedData("@a:example.org", "NEW"));
        // A loud failure, or one that hides a missing key, is retryable.
        keystore.answer(new KeyStoreException("busy"));
        assertEquals(StoreKeys.Status.UNAVAILABLE, keys.status(store("DEVICE"), AAD));
        keystore.answer(null, new IllegalStateException("keystore restarting"));
        assertEquals(StoreKeys.Status.UNAVAILABLE, keys.status(store("DEVICE"), AAD));
        keystore.answer(null, null, new KeyStoreException("busy"));
        assertEquals(StoreKeys.Status.UNAVAILABLE, keys.status(store("DEVICE"), AAD));
        assertEquals(StoreKeys.Status.PRESENT, keys.status(store("DEVICE"), AAD));
        assertEquals(1, keystore.generated.get());
    }

    @Test
    public void anAliasGoneWithAWrappedKeyOnDiskIsLostOnlyAfterTheConfirmations() throws Exception {
        FakeKeystore keystore = new FakeKeystore();
        keys(keystore).getOrCreate(store("DEVICE"), AAD);
        keystore.stored = null;
        keystore.finds.set(0);

        assertEquals(StoreKeys.Status.LOST, keys(keystore).status(store("DEVICE"), AAD));
        assertEquals(KeystoreWrappingKey.CONFIRMATIONS, keystore.finds.get());
        // Nor does a new store's key make a new wrapping key: the old one's loss is confirmed.
        assertThrows(StoreKeys.KeyUnavailable.class, () -> keys(keystore).getOrCreate(store("NEW"), AAD));
        assertEquals(1, keystore.generated.get());
    }

    /** Every account removed (sweep), the marker left, then the alias goes missing. */
    private FakeKeystore markerWithoutWrappedKeys() throws Exception {
        FakeKeystore keystore = new FakeKeystore();
        keys(keystore).getOrCreate(store("DEVICE"), AAD);
        CryptoStores.delete(store("DEVICE").getParentFile());
        keystore.stored = null;
        keystore.finds.set(0);
        return keystore;
    }

    @Test
    public void withNoWrappedKeyAConfirmedMissingKeyIsGeneratedAgain() throws Exception {
        FakeKeystore keystore = markerWithoutWrappedKeys();
        keys(keystore).getOrCreate(store("NEW"), AAD);
        assertEquals(KeystoreWrappingKey.CONFIRMATIONS, keystore.finds.get());
        assertEquals(2, keystore.generated.get());
        assertTrue(new File(root(), KeystoreWrappingKey.MARKER).exists());
    }

    @Test
    public void withNoWrappedKeyAFailingLookupGeneratesNothing() throws Exception {
        FakeKeystore keystore = markerWithoutWrappedKeys();
        keystore.answer(null, new KeyStoreException("busy"));
        assertThrows(StoreKeys.KeystoreUnreachable.class, () -> keys(keystore).getOrCreate(store("NEW"), AAD));
        assertEquals(1, keystore.generated.get());
        assertFalse(new File(store("NEW"), CryptoStores.KEY_FILE).exists());
    }

    @Test
    public void aStoreWithoutItsKeyIsLostButDoesNotBlockANewWrappingKey() throws Exception {
        FakeKeystore keystore = markerWithoutWrappedKeys();
        File orphan = store("ORPHAN");
        assertTrue(orphan.mkdirs());
        assertTrue(new File(orphan, CryptoStores.DATABASE_FILE).createNewFile());

        keys(keystore).getOrCreate(store("NEW"), AAD);
        assertEquals(2, keystore.generated.get());
        assertEquals(StoreKeys.Status.LOST, keys(keystore).status(orphan, AAD));
        // The sweep, keeping only the live account, removes the orphan.
        String live = MachineExecutors.key("@a:example.org", "NEW");
        assertTrue(CryptoStores.sweep(root(), java.util.Collections.singleton(live), new MachineExecutors(1, 1)));
        assertFalse(orphan.exists());
        assertTrue(store("NEW").exists());
    }

    @Test
    public void anEraseLetsTheNextStoreGenerateAgain() throws Exception {
        FakeKeystore keystore = new FakeKeystore();
        KeystoreWrappingKey wrapping = wrapping(keystore);
        keys(keystore).getOrCreate(store("DEVICE"), AAD);
        // wipeAll: the tree, then the alias and its marker.
        CryptoStores.delete(root());
        wrapping.delete();
        assertFalse(new File(root(), KeystoreWrappingKey.MARKER).exists());

        keys(keystore).getOrCreate(store("DEVICE"), AAD);
        assertEquals(2, keystore.generated.get());
        assertTrue(new File(root(), KeystoreWrappingKey.MARKER).exists());
    }

    @Test
    public void aStoreMidWrapHoldsOffAnotherStoresLookupsUntilItsKeyFileIsWritten() throws Exception {
        FakeKeystore keystore = new FakeKeystore();
        SecretKey real = aes();
        CountDownLatch obtained = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        // Store A gets the key, then stops inside its wrap (the cipher reads the key bytes).
        keystore.stored = new SecretKey() {
            @Override
            public String getAlgorithm() {
                return real.getAlgorithm();
            }

            @Override
            public String getFormat() {
                return real.getFormat();
            }

            @Override
            public byte[] getEncoded() {
                obtained.countDown();
                try {
                    release.await();
                } catch (InterruptedException interrupted) {
                    Thread.currentThread().interrupt();
                }
                return real.getEncoded();
            }
        };
        ExecutorService pool = Executors.newFixedThreadPool(2);
        Future<?> a = pool.submit(() -> keys(keystore).getOrCreate(store("A"), CryptoStores.associatedData("@a:example.org", "A")));
        assertTrue(obtained.await(10, TimeUnit.SECONDS));
        int findsBefore = keystore.finds.get();
        // Store B's lookups all miss: with no key file on disk it could generate at once.
        keystore.answer(null, null, null);
        Future<?> b = pool.submit(() -> keys(keystore).getOrCreate(store("B"), AAD));
        Thread.sleep(300);
        assertEquals("B looked up nothing while A was wrapping", findsBefore, keystore.finds.get());

        release.countDown();
        a.get(10, TimeUnit.SECONDS);
        java.util.concurrent.ExecutionException failed = assertThrows(java.util.concurrent.ExecutionException.class, () -> b.get(10, TimeUnit.SECONDS));
        // B then saw A's key file: confirmed missing with a wrapped key on disk is a loss, not a new key.
        assertTrue(failed.getCause() instanceof StoreKeys.KeyUnavailable);
        pool.shutdown();
        assertEquals(0, keystore.generated.get());
        assertTrue(new File(store("A"), CryptoStores.KEY_FILE).exists());
    }

    @Test
    public void concurrentFirstStoresGenerateExactlyOnce() throws Exception {
        FakeKeystore keystore = new FakeKeystore();
        int threads = 8;
        ExecutorService pool = Executors.newFixedThreadPool(threads);
        CountDownLatch start = new CountDownLatch(1);
        Future<?>[] done = new Future<?>[threads];
        for (int i = 0; i < threads; i++) {
            String device = "D" + i;
            // A plugin instance each, as a recreated activity makes.
            StoreKeys keys = keys(keystore);
            done[i] = pool.submit(() -> {
                start.await();
                return keys.getOrCreate(store(device), CryptoStores.associatedData("@a:example.org", device));
            });
        }
        start.countDown();
        for (Future<?> future : done) future.get(10, TimeUnit.SECONDS);
        pool.shutdown();
        assertEquals(1, keystore.generated.get());
        assertSame(keystore.stored, wrapping(keystore).get(false));
    }
}
