package dev.trinityproject.trinity.crypto;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertTrue;

import java.io.File;
import java.util.Set;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class CryptoStoresTest {

    @Rule
    public TemporaryFolder folder = new TemporaryFolder();

    @Test
    public void theStoreLivesUnderNoBackupByHashedUserAndDevice() {
        File dir = CryptoStores.directory(new File("/data/no_backup"), "@alice:example.org", "ABCDEF");
        assertEquals(
            "/data/no_backup/crypto/" + CryptoStores.sha256("@alice:example.org") + "/" + CryptoStores.sha256("ABCDEF"),
            dir.getPath()
        );
        // SHA-256 of "abc", the FIPS 180-2 test vector.
        assertEquals("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", CryptoStores.sha256("abc"));
    }

    @Test
    public void devicesAndUsersNeverShareAStore() {
        File root = new File("/r");
        assertNotEquals(CryptoStores.directory(root, "@a:x", "D1"), CryptoStores.directory(root, "@a:x", "D2"));
        assertNotEquals(CryptoStores.directory(root, "@a:x", "D1"), CryptoStores.directory(root, "@b:x", "D1"));
    }

    @Test
    public void theSweepDeletesOnlyStoresNoAccountNamesAndNoMachineHasOpen() throws Exception {
        File noBackup = folder.getRoot();
        File kept = store(noBackup, "@kept:x", "D");
        File open = store(noBackup, "@open:x", "D");
        File orphan = store(noBackup, "@gone:x", "D");
        MachineExecutors executors = new MachineExecutors(8, 8);
        executors.submit("@open:x", "D", true, () -> {});

        assertTrue(CryptoStores.sweep(CryptoStores.root(noBackup), Set.of(MachineExecutors.key("@kept:x", "D")), false, executors, new TestDisk()));

        assertTrue(kept.isDirectory());
        assertTrue("a sign-in in progress keeps its store", open.isDirectory());
        assertFalse(orphan.exists());
        assertFalse("its empty user directory goes too", orphan.getParentFile().exists());
    }

    @Test
    public void anEmptyKeepListDeletesNothingUnlessTheCallerReadThatNoSessionExists() throws Exception {
        File noBackup = folder.getRoot();
        File only = store(noBackup, "@a:x", "D");
        MachineExecutors executors = new MachineExecutors(8, 8);
        // An unreadable session registry reads as empty: that must not erase every store.
        assertFalse(CryptoStores.sweep(CryptoStores.root(noBackup), Set.of(), false, executors, new TestDisk()));
        assertTrue(only.isDirectory());
        assertTrue(CryptoStores.sweep(CryptoStores.root(noBackup), Set.of(), true, executors, new TestDisk()));
        assertFalse(only.exists());
        // Refused before looking at the disk: a listing that fails would show no stores.
        assertFalse(CryptoStores.sweep(new File(noBackup, "missing"), Set.of(), false, executors, new TestDisk()));
    }

    @Test
    public void aDeletionThatLeavesAnythingBehindFails() throws Exception {
        File dir = store(folder.getRoot(), "@a:x", "D");
        // A file that cannot be deleted (its directory is read-only) is reported, not ignored.
        assertTrue(dir.setWritable(false));
        try {
            org.junit.Assert.assertThrows(java.io.IOException.class, () -> CryptoStores.delete(dir, new TestDisk()));
        } finally {
            assertTrue(dir.setWritable(true));
        }
        // So is one whose presence cannot be checked after a failed delete.
        assertTrue(dir.setWritable(false));
        TestDisk disk = new TestDisk();
        disk.failing.add(new File(dir, CryptoStores.DATABASE_FILE));
        try {
            org.junit.Assert.assertThrows(java.io.IOException.class, () -> CryptoStores.delete(dir, disk));
        } finally {
            assertTrue(dir.setWritable(true));
        }
        CryptoStores.delete(dir, new TestDisk());
        assertFalse(dir.exists());
    }

    private static File store(File noBackup, String userId, String deviceId) throws Exception {
        File dir = CryptoStores.directory(noBackup, userId, deviceId);
        assertTrue(dir.mkdirs());
        assertTrue(new File(dir, CryptoStores.DATABASE_FILE).createNewFile());
        return dir;
    }
}
