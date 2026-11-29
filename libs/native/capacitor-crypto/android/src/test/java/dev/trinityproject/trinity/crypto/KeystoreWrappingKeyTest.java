package dev.trinityproject.trinity.crypto;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertNotSame;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import java.io.File;
import java.io.IOException;
import java.security.KeyStoreException;
import java.util.Collections;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import javax.crypto.SecretKey;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

/** One Keystore wrapping key per store: how each is made, confirmed lost and deleted. */
public class KeystoreWrappingKeyTest {

    @Rule
    public TemporaryFolder folder = new TemporaryFolder();

    private static final long WAIT_MS = 5000;

    private File root() {
        return CryptoStores.root(folder.getRoot());
    }

    private File store(String user, String device) {
        return CryptoStores.directory(folder.getRoot(), user, device);
    }

    private static byte[] aad(String user, String device) {
        return CryptoStores.associatedData(user, device);
    }

    private static StoreKeys keys(FakeKeystore keystore) {
        return StoreKeysTest.keys(keystore);
    }

    private static boolean hasKeyFile(File store) {
        return new File(store, CryptoStores.KEY_FILE).exists();
    }

    @Test
    public void aNewStoreMakesItsOwnAliasNamedLikeItsDirectory() throws Exception {
        FakeKeystore keystore = new FakeKeystore();
        File a = store("@a:example.org", "A");
        keys(keystore).getOrCreate(a, aad("@a:example.org", "A"));
        String alias = KeystoreWrappingKey.PREFIX + "." + CryptoStores.sha256("@a:example.org") + "." + CryptoStores.sha256("A");
        assertEquals(Collections.singleton(alias), keystore.keys.keySet());
        assertEquals(1, keystore.generated.get());
    }

    @Test
    public void storesHaveTheirOwnKeysAndLosingOneLeavesTheOthersWorking() throws Exception {
        FakeKeystore keystore = new FakeKeystore();
        File a = store("@a:example.org", "A");
        File b = store("@b:example.org", "B");
        keys(keystore).getOrCreate(a, aad("@a:example.org", "A"));
        byte[] keyB = keys(keystore).getOrCreate(b, aad("@b:example.org", "B"));
        assertNotEquals(KeystoreWrappingKey.alias(a), KeystoreWrappingKey.alias(b));
        assertNotSame(keystore.keys.get(KeystoreWrappingKey.alias(a)), keystore.keys.get(KeystoreWrappingKey.alias(b)));

        keystore.keys.remove(KeystoreWrappingKey.alias(a));
        assertEquals(StoreKeys.Status.LOST, keys(keystore).status(a, aad("@a:example.org", "A")));
        assertEquals(StoreKeys.Status.PRESENT, keys(keystore).status(b, aad("@b:example.org", "B")));
        assertArrayEquals(keyB, keys(keystore).getOrCreate(b, aad("@b:example.org", "B")));
    }

    @Test
    public void aMissingAliasWithItsKeyFileIsUnavailableUntilConfirmedThenLostAndNeverRemade() throws Exception {
        FakeKeystore keystore = new FakeKeystore();
        File a = store("@a:example.org", "A");
        byte[] aadA = aad("@a:example.org", "A");
        keys(keystore).getOrCreate(a, aadA);

        // Missing once (a failure Android swallowed), then there: present.
        keystore.answer((Object) null);
        assertEquals(StoreKeys.Status.PRESENT, keys(keystore).status(a, aadA));
        // Missing, then a lookup that fails: unavailable, nothing made.
        keystore.answer(null, null, new KeyStoreException("busy"));
        assertEquals(StoreKeys.Status.UNAVAILABLE, keys(keystore).status(a, aadA));
        keystore.answer(null, new IllegalStateException("keystore restarting"));
        assertThrows(StoreKeys.KeystoreUnreachable.class, () -> keys(keystore).getOrCreate(a, aadA));

        keystore.keys.clear();
        keystore.finds.set(0);
        assertEquals(StoreKeys.Status.LOST, keys(keystore).status(a, aadA));
        assertEquals(KeystoreWrappingKey.CONFIRMATIONS, keystore.finds.get());
        assertThrows(StoreKeys.KeyUnavailable.class, () -> keys(keystore).getOrCreate(a, aadA));
        assertEquals(1, keystore.generated.get());
        assertTrue(keystore.keys.isEmpty());
    }

    @Test
    public void aKeyLostAccountSignsInAsANewDeviceWhileItsOldStoreIsStillThere() throws Exception {
        FakeKeystore keystore = new FakeKeystore();
        File old = store("@a:example.org", "OLD");
        File other = store("@b:example.org", "B");
        keys(keystore).getOrCreate(old, aad("@a:example.org", "OLD"));
        keys(keystore).getOrCreate(other, aad("@b:example.org", "B"));
        assertTrue(new File(old, CryptoStores.DATABASE_FILE).createNewFile());
        keystore.keys.remove(KeystoreWrappingKey.alias(old));
        assertEquals(StoreKeys.Status.LOST, keys(keystore).status(old, aad("@a:example.org", "OLD")));

        File fresh = store("@a:example.org", "NEW");
        keys(keystore).getOrCreate(fresh, aad("@a:example.org", "NEW"));
        assertEquals(StoreKeys.Status.PRESENT, keys(keystore).status(fresh, aad("@a:example.org", "NEW")));

        // The new device's sign-in reclaims the old store: directory and alias.
        keys(keystore).delete(old, WAIT_MS);
        assertFalse(old.exists());
        assertFalse(keystore.keys.containsKey(KeystoreWrappingKey.alias(old)));
        assertEquals(StoreKeys.Status.PRESENT, keys(keystore).status(other, aad("@b:example.org", "B")));
    }

    @Test
    public void aStaleAliasWithoutAKeyFileIsReplaced() throws Exception {
        FakeKeystore keystore = new FakeKeystore();
        File a = store("@a:example.org", "A");
        SecretKey stale = FakeKeystore.aes();
        keystore.keys.put(KeystoreWrappingKey.alias(a), stale);
        keys(keystore).getOrCreate(a, aad("@a:example.org", "A"));
        assertEquals(1, keystore.generated.get());
        assertNotSame(stale, keystore.keys.get(KeystoreWrappingKey.alias(a)));
        assertEquals(StoreKeys.Status.PRESENT, keys(keystore).status(a, aad("@a:example.org", "A")));
    }

    @Test
    public void wipeRemovesEveryStoreAndEveryPrefixedAlias() throws Exception {
        FakeKeystore keystore = new FakeKeystore();
        keys(keystore).getOrCreate(store("@a:example.org", "A"), aad("@a:example.org", "A"));
        keys(keystore).getOrCreate(store("@b:example.org", "B"), aad("@b:example.org", "B"));
        keystore.keys.put(KeystoreWrappingKey.PREFIX, FakeKeystore.aes());
        keystore.keys.put(KeystoreWrappingKey.PREFIX + ".dead.beef", FakeKeystore.aes());
        keystore.keys.put("someone-else", FakeKeystore.aes());

        keys(keystore).wipe(root(), WAIT_MS);
        assertFalse(root().exists());
        assertEquals(Collections.singleton("someone-else"), keystore.keys.keySet());
    }

    @Test
    public void aWipeWhoseAliasListingFailsReportsFailureButStillDeletesEveryStoresKey() throws Exception {
        FakeKeystore keystore = new FakeKeystore();
        File a = store("@a:example.org", "A");
        keys(keystore).getOrCreate(a, aad("@a:example.org", "A"));
        keystore.keys.put(KeystoreWrappingKey.PREFIX + ".dead.beef", FakeKeystore.aes());
        keystore.listingFailure = new KeyStoreException("cannot list");

        assertThrows(KeyStoreException.class, () -> keys(keystore).wipe(root(), WAIT_MS));
        assertFalse(root().exists());
        assertFalse(keystore.keys.containsKey(KeystoreWrappingKey.alias(a)));
    }

    @Test
    public void theSweepDeletesTheAliasesOfStoresThatAreGone() throws Exception {
        FakeKeystore keystore = new FakeKeystore();
        File kept = store("@a:example.org", "A");
        File orphan = store("@b:example.org", "B");
        keys(keystore).getOrCreate(kept, aad("@a:example.org", "A"));
        keys(keystore).getOrCreate(orphan, aad("@b:example.org", "B"));
        keystore.keys.put(KeystoreWrappingKey.PREFIX + ".dead.beef", FakeKeystore.aes());

        String keep = MachineExecutors.key("@a:example.org", "A");
        assertTrue(CryptoStores.sweep(root(), Collections.singleton(keep), false, new MachineExecutors(1, 1), new TestDisk()));
        keys(keystore).deleteOrphanKeys(root(), Collections.singleton(keep), new MachineExecutors(1, 1), WAIT_MS);
        assertFalse(orphan.exists());
        assertEquals(Collections.singleton(KeystoreWrappingKey.alias(kept)), keystore.keys.keySet());
    }

    @Test
    public void theSweepNeverDeletesTheAliasOfAKeptOpenOrUnseenStore() throws Exception {
        FakeKeystore keystore = new FakeKeystore();
        File kept = store("@a:example.org", "A");
        File open = store("@b:example.org", "B");
        File unseen = store("@c:example.org", "C");
        for (File store : new File[] { kept, open, unseen }) {
            keys(keystore).getOrCreate(store, CryptoStores.associatedData("@x", store.getName()));
        }
        // Their folders cannot be seen right now (a stat fails, or another process moved them).
        CryptoStores.delete(kept, new TestDisk());
        CryptoStores.delete(open, new TestDisk());
        TestDisk disk = new TestDisk();
        disk.failing.add(unseen);
        MachineExecutors executors = new MachineExecutors(1, 1);
        assertEquals(MachineExecutors.Submitted.OK, executors.submit("@b:example.org", "B", true, () -> {}));

        StoreKeysTest.keys(keystore, disk).deleteOrphanKeys(
            root(),
            Collections.singleton(MachineExecutors.key("@a:example.org", "A")),
            executors,
            WAIT_MS
        );
        assertEquals(3, keystore.keys.size());
    }

    @Test
    public void anEraseWaitsForAStoreBeingMadeAndLeavesNoKeyFileWithoutItsAlias() throws Exception {
        FakeKeystore keystore = new FakeKeystore();
        CountDownLatch wrapping = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        keystore.nextGenerated = blockingKey(wrapping, release);
        File a = store("@a:example.org", "A");
        ExecutorService pool = Executors.newFixedThreadPool(2);
        Future<?> init = pool.submit(() -> keys(keystore).getOrCreate(a, aad("@a:example.org", "A")));
        assertTrue(wrapping.await(10, TimeUnit.SECONDS));
        Future<?> wipe = pool.submit(() -> {
            keys(keystore).wipe(root(), WAIT_MS);
            return null;
        });
        Thread.sleep(200);
        assertFalse("the erase waits for the store", wipe.isDone());
        assertTrue("the alias is there, its key file not yet", keystore.keys.containsKey(KeystoreWrappingKey.alias(a)));

        release.countDown();
        init.get(10, TimeUnit.SECONDS);
        wipe.get(10, TimeUnit.SECONDS);
        assertFalse(a.exists());
        assertTrue(keystore.keys.isEmpty());

        // A late init after the erase makes a complete fresh store.
        keys(keystore).getOrCreate(a, aad("@a:example.org", "A"));
        assertTrue(hasKeyFile(a));
        assertTrue(keystore.keys.containsKey(KeystoreWrappingKey.alias(a)));
        pool.shutdown();
    }

    @Test
    public void anEraseThatCannotGetTheKeystoreReportsFailureInsteadOfWaitingForever() throws Exception {
        FakeKeystore keystore = new FakeKeystore();
        CountDownLatch holding = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        keystore.nextGenerated = blockingKey(holding, release);
        ExecutorService pool = Executors.newSingleThreadExecutor();
        Future<?> hung = pool.submit(() -> keys(keystore).getOrCreate(store("@a:example.org", "A"), aad("@a:example.org", "A")));
        assertTrue(holding.await(10, TimeUnit.SECONDS));
        assertThrows(IOException.class, () -> keys(keystore).wipe(root(), 100));
        assertThrows(IOException.class, () -> keys(keystore).delete(store("@a:example.org", "A"), 100));
        assertThrows(IOException.class, () -> keys(keystore).deleteOrphanKeys(root(), Collections.emptySet(), new MachineExecutors(1, 1), 100));
        release.countDown();
        hung.get(10, TimeUnit.SECONDS);
        pool.shutdown();
    }

    /** A key whose first use (the cipher reading its bytes) waits for `release`. */
    private static SecretKey blockingKey(CountDownLatch reached, CountDownLatch release) {
        SecretKey real = FakeKeystore.aes();
        return new SecretKey() {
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
                reached.countDown();
                try {
                    release.await();
                } catch (InterruptedException interrupted) {
                    Thread.currentThread().interrupt();
                }
                return real.getEncoded();
            }
        };
    }
}
