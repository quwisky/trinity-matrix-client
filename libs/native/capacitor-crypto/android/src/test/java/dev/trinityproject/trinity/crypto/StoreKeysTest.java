package dev.trinityproject.trinity.crypto;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import java.io.File;
import java.nio.file.Files;
import java.security.KeyStoreException;
import java.security.SecureRandom;
import java.security.UnrecoverableKeyException;
import java.util.ArrayList;
import java.util.List;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class StoreKeysTest {

    @Rule
    public TemporaryFolder folder = new TemporaryFolder();

    static StoreKeys keys(FakeKeystore keystore) {
        return keys(keystore, new TestDisk());
    }

    static StoreKeys keys(FakeKeystore keystore, CryptoStores.Disk disk) {
        return new StoreKeys(new KeystoreWrappingKey(keystore, 0), new SecureRandom(), disk);
    }

    private static final byte[] AAD = CryptoStores.associatedData("@a:example.org", "DEVICE");

    private File store() {
        return CryptoStores.directory(folder.getRoot(), "@a:example.org", "DEVICE");
    }

    @Test
    public void aNewStoreGetsARandomKeyThatIsSavedOnlyWrapped() throws Exception {
        File dir = store();
        StoreKeys keys = keys(new FakeKeystore());
        byte[] key = keys.getOrCreate(dir, AAD);
        assertEquals(32, key.length);
        byte[] saved = Files.readAllBytes(new File(dir, CryptoStores.KEY_FILE).toPath());
        assertEquals(1 + 12 + 32 + 16, saved.length);
        assertFalse("the raw key is not in the file", indexOf(saved, key) >= 0);
        assertFalse(new File(dir, CryptoStores.KEY_FILE + ".partial").exists());
        // Opened again, the same key comes back.
        assertArrayEquals(key, keys.getOrCreate(dir, AAD));
    }

    @Test
    public void theKeyFileAndEveryDirectoryMadeForItAreSyncedAfterTheRename() throws Exception {
        File dir = store();
        List<File> synced = new ArrayList<>();
        StoreKeys keys = keys(new FakeKeystore(), new CryptoStores.Disk() {
            @Override
            public boolean exists(File file) {
                return file.exists();
            }

            @Override
            public void sync(File directory) {
                assertTrue("synced after the rename", new File(dir, CryptoStores.KEY_FILE).exists());
                synced.add(directory);
            }
        });
        keys.getOrCreate(dir, AAD);
        // The store, its user directory and `crypto/` were made; the folder holding them existed.
        List<File> expected = new ArrayList<>();
        expected.add(dir);
        expected.add(dir.getParentFile());
        expected.add(dir.getParentFile().getParentFile());
        expected.add(folder.getRoot());
        assertEquals(expected, synced);
    }

    @Test
    public void aKeyDoesNotUnwrapForAnotherDeviceOrWrappingKeyOrAfterTampering() throws Exception {
        FakeKeystore keystore = new FakeKeystore();
        File dir = store();
        keys(keystore).getOrCreate(dir, AAD);
        byte[] other = CryptoStores.associatedData("@a:example.org", "OTHER");
        assertThrows(StoreKeys.KeyUnavailable.class, () -> keys(keystore).getOrCreate(dir, other));
        File keyFile = new File(dir, CryptoStores.KEY_FILE);
        byte[] blob = Files.readAllBytes(keyFile.toPath());
        blob[20] ^= 1;
        Files.write(keyFile.toPath(), blob);
        assertThrows(StoreKeys.KeyUnavailable.class, () -> keys(keystore).getOrCreate(dir, AAD));
        Files.write(keyFile.toPath(), new byte[] { 1, 2, 3 });
        assertThrows(StoreKeys.KeyUnavailable.class, () -> keys(keystore).getOrCreate(dir, AAD));
        // A different key under the alias: the tag fails.
        keys(keystore).getOrCreate(store2(), AAD2);
        keystore.keys.put(KeystoreWrappingKey.alias(store2()), FakeKeystore.aes());
        assertThrows(StoreKeys.KeyUnavailable.class, () -> keys(keystore).getOrCreate(store2(), AAD2));
        assertEquals(2, keystore.generated.get());
    }

    private static final byte[] AAD2 = CryptoStores.associatedData("@a:example.org", "TWO");

    private File store2() {
        return CryptoStores.directory(folder.getRoot(), "@a:example.org", "TWO");
    }

    @Test
    public void anExistingStoreWithoutItsKeyIsRefusedNotGivenANewKey() throws Exception {
        File dir = store();
        assertTrue(dir.mkdirs());
        assertTrue(new File(dir, CryptoStores.DATABASE_FILE).createNewFile());
        FakeKeystore keystore = new FakeKeystore();
        assertThrows(StoreKeys.KeyUnavailable.class, () -> keys(keystore).getOrCreate(dir, AAD));
        assertFalse(new File(dir, CryptoStores.KEY_FILE).exists());
        assertEquals(0, keystore.generated.get());
        assertEquals(StoreKeys.Status.LOST, keys(keystore).status(dir, AAD));
    }

    @Test
    public void onlyARealLossOfTheKeyIsKeyUnavailable() throws Exception {
        FakeKeystore keystore = new FakeKeystore();
        File dir = store();
        keys(keystore).getOrCreate(dir, AAD);
        // The Keystore failed visibly: a retry may work.
        keystore.answer(new KeyStoreException("busy"));
        assertThrows(StoreKeys.KeystoreUnreachable.class, () -> keys(keystore).getOrCreate(dir, AAD));
        keystore.answer(new IllegalStateException("keystore restarting"));
        assertThrows(StoreKeys.KeystoreUnreachable.class, () -> keys(keystore).getOrCreate(dir, AAD));
        // Invalidated (Android's getKey says so without a cause): gone for good.
        keystore.answer(new UnrecoverableKeyException("invalidated"));
        assertThrows(StoreKeys.KeyUnavailable.class, () -> keys(keystore).getOrCreate(dir, AAD));
        assertEquals(1, keystore.generated.get());
    }

    @Test
    public void aNewStoreWhoseKeyCannotBeMadeIsRetryableAndLeavesNoKeyFile() throws Exception {
        FakeKeystore keystore = new FakeKeystore() {
            @Override
            public javax.crypto.SecretKey generate(String alias) {
                throw new java.security.ProviderException("keystore down");
            }
        };
        assertThrows(StoreKeys.KeystoreUnreachable.class, () -> keys(keystore).getOrCreate(store(), AAD));
        assertFalse(new File(store(), CryptoStores.KEY_FILE).exists());
    }

    @Test
    public void theStatusTellsALostKeyFromAMissingStoreAndAnUnreachableKeystore() throws Exception {
        FakeKeystore keystore = new FakeKeystore();
        File dir = store();
        assertEquals(StoreKeys.Status.ABSENT, keys(keystore).status(dir, AAD));
        keys(keystore).getOrCreate(dir, AAD);
        assertEquals(StoreKeys.Status.PRESENT, keys(keystore).status(dir, AAD));
        keystore.answer(new KeyStoreException("busy"));
        assertEquals(StoreKeys.Status.UNAVAILABLE, keys(keystore).status(dir, AAD));
        keystore.keys.clear();
        assertEquals(StoreKeys.Status.LOST, keys(keystore).status(dir, AAD));
    }

    @Test
    public void aKeyFileThatCannotBeStattedIsNeverReplacedAndNeverLost() throws Exception {
        FakeKeystore keystore = new FakeKeystore();
        File dir = store();
        byte[] key = keys(keystore).getOrCreate(dir, AAD);
        assertTrue(new File(dir, CryptoStores.DATABASE_FILE).createNewFile());
        TestDisk disk = new TestDisk();
        File keyFile = new File(dir, CryptoStores.KEY_FILE);
        disk.failing.add(keyFile);

        // File.exists() says false on EIO; only "no such file" may mean absent.
        assertThrows(java.io.IOException.class, () -> keys(keystore, disk).getOrCreate(dir, AAD));
        assertEquals(StoreKeys.Status.UNAVAILABLE, keys(keystore, disk).status(dir, AAD));
        assertEquals(1, keystore.generated.get());
        // An unseen database beside a missing key file is not a store without its key either.
        disk.failing.clear();
        assertTrue(keyFile.delete());
        disk.failing.add(new File(dir, CryptoStores.DATABASE_FILE));
        assertThrows(java.io.IOException.class, () -> keys(keystore, disk).getOrCreate(dir, AAD));
        assertEquals(StoreKeys.Status.UNAVAILABLE, keys(keystore, disk).status(dir, AAD));
        assertEquals(1, keystore.generated.get());
        assertEquals(32, key.length);
    }

    @Test
    public void sqliteFilesLeftWithoutTheirKeyMakeALostStoreNeverAFreshKey() throws Exception {
        for (String leftover : new String[] { "-wal", "-journal", "-shm" }) {
            File dir = CryptoStores.directory(folder.getRoot(), "@a:example.org", "D" + leftover);
            assertTrue(dir.mkdirs());
            assertTrue(new File(dir, CryptoStores.DATABASE_FILE + leftover).createNewFile());
            FakeKeystore keystore = new FakeKeystore();
            byte[] aad = CryptoStores.associatedData("@a:example.org", "D" + leftover);
            assertThrows(StoreKeys.KeyUnavailable.class, () -> keys(keystore).getOrCreate(dir, aad));
            assertEquals(StoreKeys.Status.LOST, keys(keystore).status(dir, aad));
            assertEquals(0, keystore.generated.get());
        }
    }

    @Test
    public void theAndroidAdapterMapsOnlyACauselessUnrecoverableKeyToLoss() throws Exception {
        FakeKeystore keystore = new FakeKeystore();
        File dir = store();
        keys(keystore).getOrCreate(dir, AAD);
        // AOSP wraps every Keystore failure but invalidation with the failure as its cause.
        UnrecoverableKeyException failed = new UnrecoverableKeyException("Failed to obtain information about key");
        failed.initCause(new Exception("SYSTEM_ERROR"));
        keystore.answer(KeystoreWrappingKey.AndroidKeystore.mapped(failed));
        assertEquals(StoreKeys.Status.UNAVAILABLE, keys(keystore).status(dir, AAD));
        keystore.answer(KeystoreWrappingKey.AndroidKeystore.mapped(new UnrecoverableKeyException("invalidated")));
        assertEquals(StoreKeys.Status.LOST, keys(keystore).status(dir, AAD));
    }

    @Test
    public void deletingAStoreRemovesTheKeyAndIsIdempotent() throws Exception {
        File dir = store();
        keys(new FakeKeystore()).getOrCreate(dir, AAD);
        assertTrue(new File(dir, "nested").mkdir());
        assertTrue(new File(dir, CryptoStores.DATABASE_FILE).createNewFile());
        CryptoStores.delete(dir, new TestDisk());
        assertFalse(dir.exists());
        CryptoStores.delete(dir, new TestDisk());
    }

    private static int indexOf(byte[] haystack, byte[] needle) {
        outer:
        for (int i = 0; i + needle.length <= haystack.length; i++) {
            for (int j = 0; j < needle.length; j++) if (haystack[i + j] != needle[j]) continue outer;
            return i;
        }
        return -1;
    }

    @Test
    public void readsAWholeFileLongerThanOneBuffer() throws Exception {
        File file = new File(folder.getRoot(), "long");
        byte[] bytes = new byte[1000];
        new SecureRandom().nextBytes(bytes);
        Files.write(file.toPath(), bytes);
        assertArrayEquals(bytes, StoreKeys.read(file));
        File empty = new File(folder.getRoot(), "empty");
        assertTrue(empty.createNewFile());
        assertEquals(0, StoreKeys.read(empty).length);
    }
}
