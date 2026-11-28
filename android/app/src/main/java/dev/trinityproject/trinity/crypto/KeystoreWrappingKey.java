package dev.trinityproject.trinity.crypto;

import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import java.io.File;
import java.io.IOException;
import java.security.GeneralSecurityException;
import java.security.KeyStore;
import java.security.KeyStoreException;
import java.security.UnrecoverableKeyException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.locks.ReentrantLock;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;

/**
 * The Android Keystore AES keys that wrap the store keys, one per store: non-exportable, and
 * usable without user authentication so a background sync can open a store. A store's alias is
 * named like its directory, so one store's loss never touches another's key. They never leave
 * the device (the manifest also excludes all app data from backup and device transfer).
 *
 * Android can answer a failed lookup as "no such alias" (API 24–30 logs and swallows Keystore
 * errors), so a missing alias is believed only after {@link #CONFIRMATIONS} lookups.
 */
final class KeystoreWrappingKey {
    static final String PREFIX = "trinity-crypto-store-wrap";
    static final int CONFIRMATIONS = 3;
    static final long CONFIRM_DELAY_MS = 200;
    /**
     * Process-wide, not per store or per instance (a recreated activity loads a second plugin):
     * held from getting or generating a store's alias until its wrapped key is on disk, and by
     * deletions, so an erase or sweep never runs between the two.
     */
    private static final ReentrantLock LOCK = new ReentrantLock();

    /** The Keystore operations, swappable in tests. */
    interface Keystore {
        /** The key, or null when the Keystore says there is none; throws when it failed visibly. */
        SecretKey find(String alias) throws GeneralSecurityException;

        /** Makes the key, replacing any under `alias`. */
        SecretKey generate(String alias) throws GeneralSecurityException;

        /** Nothing there is success. */
        void delete(String alias) throws GeneralSecurityException;

        List<String> aliases() throws GeneralSecurityException;
    }

    private final Keystore keystore;
    private final long confirmDelayMs;

    KeystoreWrappingKey(Keystore keystore, long confirmDelayMs) {
        this.keystore = keystore;
        this.confirmDelayMs = confirmDelayMs;
    }

    ReentrantLock lock() {
        return LOCK;
    }

    /** The store's alias: `<prefix>.<user hash>.<device hash>`, from its directory. */
    static String alias(File store) {
        return PREFIX + "." + store.getParentFile().getName() + "." + store.getName();
    }

    /**
     * The store's wrapping key. Never call on the main thread: a missing alias is looked up again
     * after pauses. Gone after every lookup (each answered, none failed) throws
     * {@link UnrecoverableKeyException}.
     */
    SecretKey get(File store) throws GeneralSecurityException {
        LOCK.lock();
        try {
            for (int lookup = 1; ; lookup++) {
                SecretKey key = keystore.find(alias(store));
                if (key != null) return key;
                if (lookup == CONFIRMATIONS) throw new UnrecoverableKeyException("the wrapping key is gone");
                pause();
            }
        } finally {
            LOCK.unlock();
        }
    }

    /** A new wrapping key for a store with no wrapped key yet; whatever was under its alias goes. */
    SecretKey generate(File store) throws GeneralSecurityException {
        LOCK.lock();
        try {
            return keystore.generate(alias(store));
        } finally {
            LOCK.unlock();
        }
    }

    void delete(File store) throws GeneralSecurityException {
        LOCK.lock();
        try {
            keystore.delete(alias(store));
        } finally {
            LOCK.unlock();
        }
    }

    /** Which stores (`<user hash>/<device hash>`) keep their alias. */
    interface Keep {
        boolean keep(String store);
    }

    /**
     * Deletes every store alias that `keep` lets go. Throws when the aliases cannot be listed or
     * one cannot be deleted.
     */
    void deleteOrphans(Keep keep) throws GeneralSecurityException {
        LOCK.lock();
        try {
            for (String alias : keystore.aliases()) {
                if (!alias.startsWith(PREFIX)) continue;
                String[] parts = alias.split("\\.");
                // Anything else under the prefix (an earlier shared key) has no store.
                if (parts.length != 3 || !keep.keep(parts[1] + "/" + parts[2])) keystore.delete(alias);
            }
        } finally {
            LOCK.unlock();
        }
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

        /**
         * `getKey`, not `getEntry`: `getEntry` asks `containsAlias` first, which answers false
         * for any Keystore failure on every API level.
         */
        @Override
        public SecretKey find(String alias) throws GeneralSecurityException {
            try {
                return (SecretKey) load().getKey(alias, null);
            } catch (UnrecoverableKeyException error) {
                throw mapped(error);
            }
        }

        /** AOSP's provider wraps every Keystore failure but invalidation with a cause: those may pass. */
        static GeneralSecurityException mapped(UnrecoverableKeyException error) {
            return error.getCause() != null ? new KeyStoreException("the keystore failed", error) : error;
        }

        @Override
        public SecretKey generate(String alias) throws GeneralSecurityException {
            KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, PROVIDER);
            generator.init(
                new KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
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
        public void delete(String alias) throws GeneralSecurityException {
            load().deleteEntry(alias);
        }

        /** API 31+ logs a failed listing and answers an empty one, so a listing proves no absence. */
        @Override
        public List<String> aliases() throws GeneralSecurityException {
            return new ArrayList<>(Collections.list(load().aliases()));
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
