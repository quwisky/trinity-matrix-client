package dev.trinityproject.trinity.crypto;

import android.security.keystore.KeyPermanentlyInvalidatedException;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.security.GeneralSecurityException;
import java.security.SecureRandom;
import java.security.UnrecoverableKeyException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Set;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.locks.ReentrantLock;
import javax.crypto.AEADBadTagException;
import javax.crypto.Cipher;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * A store's raw 32-byte key, kept only wrapped: AES-GCM under the store's own wrapping key (on a
 * phone a non-exportable Android Keystore key), bound to its device by associated data. The raw
 * key is made on the store's first open and never leaves native code; callers wipe what they get.
 */
final class StoreKeys {
    static final int KEY_LENGTH = 32;
    private static final byte VERSION = 1;
    private static final int IV_LENGTH = 12;
    private static final int TAG_BITS = 128;

    /**
     * The key is gone for good: the store's wrapping key is confirmed missing or invalidated, its
     * wrapped key does not unwrap, or the store exists without its key. Only a new device (a new
     * store) can sign back in.
     */
    static final class KeyUnavailable extends Exception {
        KeyUnavailable(String message) {
            super(message);
        }
    }

    /** The Keystore cannot be reached right now (it did not load, a provider failed); retryable. */
    static final class KeystoreUnreachable extends Exception {
        KeystoreUnreachable(String message) {
            super(message);
        }
    }

    enum Status { PRESENT, ABSENT, LOST, UNAVAILABLE }

    private final KeystoreWrappingKey wrappingKeys;
    private final SecureRandom random;
    private final CryptoStores.Disk disk;

    StoreKeys(KeystoreWrappingKey wrappingKeys, SecureRandom random, CryptoStores.Disk disk) {
        this.wrappingKeys = wrappingKeys;
        this.random = random;
        this.disk = disk;
    }

    /**
     * The key of the store in `directory`, made and saved first when the store is new, with a new
     * wrapping key of its own. An existing store without its key is refused: a new key would not
     * open it. A new key is never made while the store's wrapped key exists.
     */
    byte[] getOrCreate(File directory, byte[] associatedData)
        throws KeyUnavailable, KeystoreUnreachable, IOException {
        ReentrantLock lock = wrappingKeys.lock();
        // An erase or sweep never runs between a new alias and its wrapped key reaching the disk.
        lock.lock();
        try {
            File keyFile = new File(directory, CryptoStores.KEY_FILE);
            if (disk.exists(keyFile)) {
                return unwrap(directory, read(keyFile), associatedData);
            }
            if (databaseExists(directory)) {
                throw new KeyUnavailable("the store exists without its key");
            }
            byte[] key = new byte[KEY_LENGTH];
            random.nextBytes(key);
            try {
                write(keyFile, wrap(directory, key, associatedData));
                return key;
            } catch (KeystoreUnreachable | IOException | RuntimeException error) {
                Arrays.fill(key, (byte) 0);
                throw error;
            }
        } finally {
            lock.unlock();
        }
    }

    /**
     * The key of a store that is there, for a caller that must never make one: without the key
     * file or the database it is refused, so neither a key nor (by `init`) a store is made.
     */
    byte[] existing(File directory, byte[] associatedData) throws KeyUnavailable, KeystoreUnreachable, IOException {
        File keyFile = new File(directory, CryptoStores.KEY_FILE);
        if (!disk.exists(keyFile) || !databaseExists(directory)) {
            throw new KeyUnavailable("there is no store");
        }
        return unwrap(directory, read(keyFile), associatedData);
    }

    /** Whether the store in `directory` can open: never makes or changes anything. */
    Status status(File directory, byte[] associatedData) {
        File keyFile = new File(directory, CryptoStores.KEY_FILE);
        try {
            if (!disk.exists(keyFile)) {
                return databaseExists(directory) ? Status.LOST : Status.ABSENT;
            }
            Arrays.fill(unwrap(directory, read(keyFile), associatedData), (byte) 0);
            return Status.PRESENT;
        } catch (KeyUnavailable error) {
            return Status.LOST;
        } catch (KeystoreUnreachable | IOException error) {
            return Status.UNAVAILABLE;
        }
    }

    /** Any of SQLite's files: a half-deleted store is a store, never one to give a fresh key. */
    private boolean databaseExists(File directory) throws IOException {
        for (String suffix : new String[] { "", "-wal", "-journal", "-shm" }) {
            if (disk.exists(new File(directory, CryptoStores.DATABASE_FILE + suffix))) return true;
        }
        return false;
    }

    /** Deletes the store's directory and wrapping key; nothing there is success. */
    void delete(File directory, long timeoutMs) throws IOException, GeneralSecurityException, InterruptedException {
        ReentrantLock lock = locked(timeoutMs);
        try {
            CryptoStores.delete(directory, disk);
            wrappingKeys.delete(directory);
        } finally {
            lock.unlock();
        }
    }

    /**
     * Deletes every store below `root` and every store wrapping key: each store's by name, so an
     * alias listing that fails silently still misses none of them, then any left by the listing.
     */
    void wipe(File root, long timeoutMs) throws IOException, GeneralSecurityException, InterruptedException {
        ReentrantLock lock = locked(timeoutMs);
        try {
            for (File store : CryptoStores.stores(root)) wrappingKeys.delete(store);
            CryptoStores.delete(root, disk);
            wrappingKeys.deleteOrphans(store -> false);
        } finally {
            lock.unlock();
        }
    }

    /**
     * Deletes the wrapping keys of stores gone from below `root`: never one that `keep` names or
     * `open` has open, nor one whose directory cannot be seen right now.
     */
    void deleteOrphanKeys(File root, Set<String> keep, MachineExecutors open, long timeoutMs)
        throws GeneralSecurityException, InterruptedException, IOException {
        ReentrantLock lock = locked(timeoutMs);
        try {
            wrappingKeys.deleteOrphans(store -> {
                if (keep.contains(store) || open.isOpen(store)) return true;
                try {
                    return disk.exists(new File(root, store));
                } catch (IOException unseen) {
                    return true;
                }
            });
        } finally {
            lock.unlock();
        }
    }

    /** The lock within `timeoutMs`: a Keystore call that never returns must not hold up an erase. */
    private ReentrantLock locked(long timeoutMs) throws InterruptedException, IOException {
        ReentrantLock lock = wrappingKeys.lock();
        if (!lock.tryLock(timeoutMs, TimeUnit.MILLISECONDS)) throw new IOException("the keystore is busy");
        return lock;
    }

    private byte[] wrap(File directory, byte[] key, byte[] associatedData) throws KeystoreUnreachable {
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            // The provider picks the IV (the Keystore requires it).
            cipher.init(Cipher.ENCRYPT_MODE, wrappingKeys.generate(directory));
            cipher.updateAAD(associatedData);
            byte[] iv = cipher.getIV();
            byte[] sealed = cipher.doFinal(key);
            if (iv.length != IV_LENGTH) throw new KeystoreUnreachable("unexpected IV length");
            byte[] blob = new byte[1 + IV_LENGTH + sealed.length];
            blob[0] = VERSION;
            System.arraycopy(iv, 0, blob, 1, IV_LENGTH);
            System.arraycopy(sealed, 0, blob, 1 + IV_LENGTH, sealed.length);
            return blob;
        } catch (GeneralSecurityException | RuntimeException error) {
            // Nothing depends on a new store's key yet, so its failure is always retryable.
            throw new KeystoreUnreachable("the store key could not be wrapped");
        }
    }

    private byte[] unwrap(File directory, byte[] blob, byte[] associatedData) throws KeyUnavailable, KeystoreUnreachable {
        if (blob.length != 1 + IV_LENGTH + KEY_LENGTH + TAG_BITS / 8 || blob[0] != VERSION) {
            throw new KeyUnavailable("the wrapped store key is malformed");
        }
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, wrappingKeys.get(directory), new GCMParameterSpec(TAG_BITS, blob, 1, IV_LENGTH));
            cipher.updateAAD(associatedData);
            return cipher.doFinal(blob, 1 + IV_LENGTH, blob.length - 1 - IV_LENGTH);
        } catch (AEADBadTagException error) {
            throw new KeyUnavailable("the store key does not unwrap");
        } catch (GeneralSecurityException error) {
            if (lost(error)) throw new KeyUnavailable("the store key could not be unwrapped");
            throw new KeystoreUnreachable("the store key could not be unwrapped");
        } catch (RuntimeException error) {
            // A Keystore that is down or restarting throws ProviderException or IllegalStateException.
            throw new KeystoreUnreachable("the store key could not be unwrapped");
        }
    }

    /** A confirmed missing or invalidated wrapping key is for good; any other Keystore failure may pass. */
    private static boolean lost(GeneralSecurityException error) {
        return error instanceof UnrecoverableKeyException
            || error instanceof java.security.UnrecoverableEntryException
            || error instanceof KeyPermanentlyInvalidatedException;
    }

    /** The whole file; minSdk 24 has no java.nio.file, so a stream, not `Files.readAllBytes`. */
    static byte[] read(File file) throws IOException {
        try (InputStream in = new FileInputStream(file)) {
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            byte[] buffer = new byte[256];
            for (int n; (n = in.read(buffer)) != -1; ) bytes.write(buffer, 0, n);
            return bytes.toByteArray();
        }
    }

    /**
     * Written beside `file`, then renamed, so a crash never leaves half a file; then the directory
     * (and each one made for it, and the one holding them) is synced, so a power cut cannot keep a
     * store's database and lose its key file.
     */
    private void write(File file, byte[] blob) throws IOException {
        File directory = file.getParentFile();
        List<File> toSync = new ArrayList<>();
        for (File d = directory; d != null; d = d.getParentFile()) {
            toSync.add(d);
            if (d.isDirectory()) break;
        }
        if (!directory.isDirectory() && !directory.mkdirs()) {
            throw new IOException("could not create the store directory");
        }
        File partial = new File(directory, file.getName() + ".partial");
        try (FileOutputStream out = new FileOutputStream(partial)) {
            out.write(blob);
            out.getFD().sync();
        }
        if (!partial.renameTo(file)) {
            partial.delete();
            throw new IOException("could not save " + file.getName());
        }
        for (File d : toSync) disk.sync(d);
    }
}
