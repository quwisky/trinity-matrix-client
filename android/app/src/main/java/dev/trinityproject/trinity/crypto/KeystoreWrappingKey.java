package dev.trinityproject.trinity.crypto;

import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import java.io.File;
import java.io.IOException;
import java.security.GeneralSecurityException;
import java.security.KeyStore;
import java.security.KeyStoreException;
import java.security.UnrecoverableKeyException;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;

/**
 * The Android Keystore AES key that wraps every store key: non-exportable, and usable without
 * user authentication so a background sync can open a store. It never leaves the device, so a
 * wrapped key restored elsewhere cannot be opened (the manifest also excludes all app data from
 * backup and device transfer).
 *
 * Android can answer a failed lookup as "no such alias" (API 24–30 logs and swallows Keystore
 * errors), so a missing alias is believed only after {@link #CONFIRMATIONS} lookups. A new key
 * under the shared alias would orphan every wrapped key, so none is generated while any wrapped
 * key exists: at once when the marker shows none was ever made, else once confirmed missing.
 */
final class KeystoreWrappingKey implements StoreKeys.WrappingKey {
    /** Written below `crypto/` when the key is generated; erased with the tree by `wipeAll`. */
    static final String MARKER = "wrapping-key.created";
    static final int CONFIRMATIONS = 3;
    static final long CONFIRM_DELAY_MS = 200;
    /**
     * Process-wide, not per instance: a recreated activity loads a second plugin instance, and two
     * that both found no alias would each generate one, the second replacing the first. Held
     * through a new store's wrap and key file write too (see {@link StoreKeys.WrappingKey#lock}).
     */
    private static final Object LOCK = new Object();

    /** The Keystore operations, swappable in tests. */
    interface Keystore {
        /** The key, or null when the Keystore says there is none; throws when it failed visibly. */
        SecretKey find() throws GeneralSecurityException;

        SecretKey generate() throws GeneralSecurityException;

        void delete() throws GeneralSecurityException;
    }

    private final File root;
    private final Keystore keystore;
    private final long confirmDelayMs;

    KeystoreWrappingKey(File root, Keystore keystore, long confirmDelayMs) {
        this.root = root;
        this.keystore = keystore;
        this.confirmDelayMs = confirmDelayMs;
    }

    /**
     * Never call on the main thread: a missing alias is looked up again after pauses. Gone after
     * every lookup (each one answered, none failed) throws {@link UnrecoverableKeyException}.
     */
    @Override
    public SecretKey get(boolean create) throws GeneralSecurityException {
        synchronized (LOCK) {
            for (int lookup = 1; ; lookup++) {
                SecretKey key = keystore.find();
                if (key != null) return key;
                // No wrapped key depends on it: at once on a fresh install, once confirmed after one.
                if (create && !wrappedKeyExists() && (lookup == CONFIRMATIONS || !new File(root, MARKER).exists())) {
                    return generate();
                }
                if (lookup == CONFIRMATIONS) throw new UnrecoverableKeyException("the wrapping key is gone");
                pause();
            }
        }
    }

    @Override
    public Object lock() {
        return LOCK;
    }

    /** Deletes the key and its marker, which leaves every wrapped store key unreadable; nothing there is success. */
    void delete() throws GeneralSecurityException {
        synchronized (LOCK) {
            keystore.delete();
            File marker = new File(root, MARKER);
            if (!marker.delete() && marker.exists()) throw new KeyStoreException("the marker could not be deleted");
        }
    }

    private SecretKey generate() throws GeneralSecurityException {
        SecretKey key = keystore.generate();
        try {
            StoreKeys.write(new File(root, MARKER), new byte[] { 1 });
        } catch (IOException error) {
            // Retryable: the next lookup finds the key, and no store depends on it yet.
            throw new KeyStoreException("the wrapping key could not be marked");
        }
        return key;
    }

    /** Whether any store's wrapped key is on disk; a store directory without one does not count. */
    private boolean wrappedKeyExists() {
        File[] users = root.listFiles(File::isDirectory);
        // An unreadable tree proves nothing, so only a missing one counts as fresh.
        if (users == null) return root.exists();
        for (File user : users) {
            File[] devices = user.listFiles(File::isDirectory);
            if (devices == null) return true;
            for (File device : devices) {
                if (new File(device, CryptoStores.KEY_FILE).exists()) return true;
            }
        }
        return false;
    }

    private void pause() throws KeyStoreException {
        try {
            Thread.sleep(confirmDelayMs);
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            throw new KeyStoreException("interrupted while confirming the wrapping key");
        }
    }

    static final class AndroidKeystore implements Keystore {
        private static final String PROVIDER = "AndroidKeyStore";
        private static final String ALIAS = "trinity-crypto-store-wrap";

        /**
         * `getKey`, not `getEntry`: `getEntry` asks `containsAlias` first, which answers false
         * for any Keystore failure on every API level.
         */
        @Override
        public SecretKey find() throws GeneralSecurityException {
            try {
                return (SecretKey) load().getKey(ALIAS, null);
            } catch (UnrecoverableKeyException error) {
                // AOSP's provider wraps every Keystore failure but invalidation with a cause.
                if (error.getCause() != null) throw new KeyStoreException("the keystore failed", error);
                throw error;
            }
        }

        @Override
        public SecretKey generate() throws GeneralSecurityException {
            KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, PROVIDER);
            generator.init(
                new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setKeySize(256)
                    .setUserAuthenticationRequired(false)
                    .setRandomizedEncryptionRequired(true)
                    .build()
            );
            return generator.generateKey();
        }

        /** `deleteEntry` passes over a missing alias and throws on a failure; `containsAlias` would hide one. */
        @Override
        public void delete() throws GeneralSecurityException {
            load().deleteEntry(ALIAS);
        }

        private static KeyStore load() throws GeneralSecurityException {
            KeyStore keyStore = KeyStore.getInstance(PROVIDER);
            try {
                keyStore.load(null);
            } catch (IOException error) {
                throw new KeyStoreException("the keystore could not be loaded");
            }
            return keyStore;
        }
    }
}
