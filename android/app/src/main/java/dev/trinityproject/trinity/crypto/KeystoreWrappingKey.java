package dev.trinityproject.trinity.crypto;

import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import java.security.GeneralSecurityException;
import java.security.KeyStore;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;

/**
 * The Android Keystore AES key that wraps every store key: non-exportable, and usable without
 * user authentication so a background sync can open a store. It never leaves the device, so a
 * wrapped key restored elsewhere cannot be opened (the manifest also excludes all app data from
 * backup and device transfer).
 */
final class KeystoreWrappingKey implements StoreKeys.WrappingKey {
    private static final String PROVIDER = "AndroidKeyStore";
    private static final String ALIAS = "trinity-crypto-store-wrap";
    /**
     * Process-wide, not per instance: a recreated activity loads a second plugin instance, and two
     * that both found no alias would each generate one, the second replacing the first.
     */
    private static final Object LOCK = new Object();

    @Override
    public SecretKey get(boolean create) throws GeneralSecurityException {
        synchronized (LOCK) {
            return getOrGenerate(create);
        }
    }

    /** Deletes the key, which leaves every wrapped store key unreadable; nothing there is success. */
    static void delete() throws GeneralSecurityException {
        synchronized (LOCK) {
            KeyStore keyStore = load();
            if (keyStore.containsAlias(ALIAS)) keyStore.deleteEntry(ALIAS);
        }
    }

    private static KeyStore load() throws GeneralSecurityException {
        KeyStore keyStore = KeyStore.getInstance(PROVIDER);
        try {
            keyStore.load(null);
        } catch (java.io.IOException error) {
            throw new GeneralSecurityException("the keystore could not be loaded");
        }
        return keyStore;
    }

    private static SecretKey getOrGenerate(boolean create) throws GeneralSecurityException {
        KeyStore keyStore = load();
        KeyStore.Entry entry = keyStore.getEntry(ALIAS, null);
        if (entry instanceof KeyStore.SecretKeyEntry) {
            return ((KeyStore.SecretKeyEntry) entry).getSecretKey();
        }
        if (!create) throw new java.security.UnrecoverableKeyException("the wrapping key is gone");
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
}
