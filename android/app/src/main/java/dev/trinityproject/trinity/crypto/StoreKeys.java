package dev.trinityproject.trinity.crypto;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import android.security.keystore.KeyPermanentlyInvalidatedException;
import java.security.GeneralSecurityException;
import java.security.UnrecoverableKeyException;
import java.security.SecureRandom;
import java.util.Arrays;
import javax.crypto.AEADBadTagException;
import javax.crypto.Cipher;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * A store's raw 32-byte key, kept only wrapped: AES-GCM under a wrapping key (on a phone a
 * non-exportable Android Keystore key), bound to its device by associated data. The raw key is
 * made on the store's first open and never leaves native code; callers wipe what they get.
 */
final class StoreKeys {
    static final int KEY_LENGTH = 32;
    private static final byte VERSION = 1;
    private static final int IV_LENGTH = 12;
    private static final int TAG_BITS = 128;

    /**
     * The key is gone for good: the wrapping key is lost or invalidated, a wrapped key does not
     * unwrap, or a store exists without its key. Only a new device can sign back in.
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

    interface WrappingKey {
        /**
         * The wrapping key; made first only when `create` (a new store's key) and no wrapping key
         * ever existed. A key confirmed missing throws {@link java.security.UnrecoverableKeyException}:
         * a new wrapping key could never open the wrapped keys made with the old one.
         */
        SecretKey get(boolean create) throws GeneralSecurityException;

        /** Held from getting the key until a new store's wrapped key is on disk. */
        default Object lock() {
            return this;
        }
    }

    private final WrappingKey wrappingKey;
    private final SecureRandom random;

    StoreKeys(WrappingKey wrappingKey, SecureRandom random) {
        this.wrappingKey = wrappingKey;
        this.random = random;
    }

    /**
     * The key of the store in `directory`, made and saved first when the store is new. An
     * existing store without its key is refused: a new key would not open it.
     */
    byte[] getOrCreate(File directory, byte[] associatedData)
        throws KeyUnavailable, KeystoreUnreachable, IOException {
        File keyFile = new File(directory, CryptoStores.KEY_FILE);
        if (keyFile.exists()) {
            return unwrap(read(keyFile), associatedData);
        }
        if (new File(directory, CryptoStores.DATABASE_FILE).exists()) {
            throw new KeyUnavailable("the store exists without its key");
        }
        byte[] key = new byte[KEY_LENGTH];
        random.nextBytes(key);
        try {
            // Another store's confirmation lookups must find this key file once the key is handed out.
            synchronized (wrappingKey.lock()) {
                write(keyFile, wrap(key, associatedData));
            }
            return key;
        } catch (KeyUnavailable | KeystoreUnreachable | IOException | RuntimeException error) {
            Arrays.fill(key, (byte) 0);
            throw error;
        }
    }

    /** Whether the store in `directory` can open: never makes or changes anything. */
    Status status(File directory, byte[] associatedData) {
        File keyFile = new File(directory, CryptoStores.KEY_FILE);
        if (!keyFile.exists()) {
            return new File(directory, CryptoStores.DATABASE_FILE).exists() ? Status.LOST : Status.ABSENT;
        }
        try {
            Arrays.fill(unwrap(read(keyFile), associatedData), (byte) 0);
            return Status.PRESENT;
        } catch (KeyUnavailable error) {
            return Status.LOST;
        } catch (KeystoreUnreachable | IOException error) {
            return Status.UNAVAILABLE;
        }
    }

    byte[] wrap(byte[] key, byte[] associatedData) throws KeyUnavailable, KeystoreUnreachable {
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            // The provider picks the IV (the Keystore requires it).
            cipher.init(Cipher.ENCRYPT_MODE, wrappingKey.get(true));
            cipher.updateAAD(associatedData);
            byte[] iv = cipher.getIV();
            byte[] sealed = cipher.doFinal(key);
            if (iv.length != IV_LENGTH) throw new KeyUnavailable("unexpected IV length");
            byte[] blob = new byte[1 + IV_LENGTH + sealed.length];
            blob[0] = VERSION;
            System.arraycopy(iv, 0, blob, 1, IV_LENGTH);
            System.arraycopy(sealed, 0, blob, 1 + IV_LENGTH, sealed.length);
            return blob;
        } catch (GeneralSecurityException error) {
            if (lost(error)) throw new KeyUnavailable("the store key could not be wrapped");
            throw new KeystoreUnreachable("the store key could not be wrapped");
        } catch (RuntimeException error) {
            // A Keystore that is down or restarting throws ProviderException or IllegalStateException.
            throw new KeystoreUnreachable("the store key could not be wrapped");
        }
    }

    byte[] unwrap(byte[] blob, byte[] associatedData) throws KeyUnavailable, KeystoreUnreachable {
        if (blob.length != 1 + IV_LENGTH + KEY_LENGTH + TAG_BITS / 8 || blob[0] != VERSION) {
            throw new KeyUnavailable("the wrapped store key is malformed");
        }
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, wrappingKey.get(false), new GCMParameterSpec(TAG_BITS, blob, 1, IV_LENGTH));
            cipher.updateAAD(associatedData);
            return cipher.doFinal(blob, 1 + IV_LENGTH, blob.length - 1 - IV_LENGTH);
        } catch (AEADBadTagException error) {
            throw new KeyUnavailable("the store key does not unwrap");
        } catch (GeneralSecurityException error) {
            if (lost(error)) throw new KeyUnavailable("the store key could not be unwrapped");
            throw new KeystoreUnreachable("the store key could not be unwrapped");
        } catch (RuntimeException error) {
            throw new KeystoreUnreachable("the store key could not be unwrapped");
        }
    }

    /** A lost or invalidated wrapping key is for good; any other Keystore failure may pass. */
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

    /** Written beside `file`, then renamed, so a crash never leaves half a file. */
    static void write(File file, byte[] blob) throws IOException {
        File directory = file.getParentFile();
        if (directory != null && !directory.isDirectory() && !directory.mkdirs()) {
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
    }
}
