package dev.trinityproject.trinity.applock

import android.content.Context
import android.content.SharedPreferences
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Where sealed values live, by name. Every write reports whether it was saved. */
interface SecretEntries {
    fun get(name: String): String?
    fun put(name: String, value: String): Boolean
    fun remove(name: String): Boolean
    fun clear(): Boolean
}

/** The one AES key that seals every entry. */
interface SecretKeys {
    /** Null when the Keystore says there is none, which it can also answer for a key that exists. */
    fun existing(): SecretKey?
    fun create(): SecretKey
    fun delete()
}

/** Fixed text and no cause, so nothing about a secret reaches the web layer. */
class SecretStoreException : Exception("Secure storage is unavailable.")

/**
 * Named secrets sealed with AES-256-GCM, each bound to its name as associated data so a value
 * copied under another name does not open. Entries without their key read as absent: the key
 * is gone for good, and the next write clears them before it makes a new one. A key counts as
 * gone only after [CONFIRMATIONS] lookups, so never call this on the main thread.
 */
class SecretStore @JvmOverloads constructor(
    private val entries: SecretEntries,
    private val keys: SecretKeys,
    private val confirmDelayMs: Long = 200,
) {
    fun read(name: String): String? {
        val stored = try {
            entries.get(name)
        } catch (error: Exception) {
            throw SecretStoreException()
        } ?: return null
        try {
            val key = confirmedKey() ?: return null
            val sealed = PinBase64.decode(stored) ?: throw SecretStoreException()
            if (sealed.size < IV_BYTES) throw SecretStoreException()
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(TAG_BITS, sealed, 0, IV_BYTES))
            cipher.updateAAD(name.toByteArray(Charsets.UTF_8))
            return String(cipher.doFinal(sealed, IV_BYTES, sealed.size - IV_BYTES), Charsets.UTF_8)
        } catch (error: Exception) {
            throw SecretStoreException()
        }
    }

    fun write(name: String, value: String) {
        val saved = try {
            val key = confirmedKey() ?: run {
                if (!entries.clear()) throw SecretStoreException()
                keys.create()
            }
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.ENCRYPT_MODE, key)
            check(cipher.iv.size == IV_BYTES)
            cipher.updateAAD(name.toByteArray(Charsets.UTF_8))
            entries.put(name, PinBase64.encode(cipher.iv + cipher.doFinal(value.toByteArray(Charsets.UTF_8))))
        } catch (error: Exception) {
            false
        }
        if (!saved) throw SecretStoreException()
    }

    fun remove(name: String) {
        val removed = try {
            entries.remove(name)
        } catch (error: Exception) {
            false
        }
        if (!removed) throw SecretStoreException()
    }

    /** Only the entries' removal must succeed; a key left behind seals nothing. */
    fun clear() {
        val cleared = try {
            entries.clear()
        } catch (error: Exception) {
            false
        }
        if (!cleared) throw SecretStoreException()
        try {
            keys.delete()
        } catch (error: Exception) {
            // The next write reuses this key.
        }
    }

    private fun confirmedKey(): SecretKey? {
        repeat(CONFIRMATIONS) { lookup ->
            if (lookup > 0) Thread.sleep(confirmDelayMs)
            keys.existing()?.let { return it }
        }
        return null
    }

    private companion object {
        const val CONFIRMATIONS = 3
        const val TRANSFORMATION = "AES/GCM/NoPadding"
        const val IV_BYTES = 12
        const val TAG_BITS = 128
    }
}

/** A private SharedPreferences file, excluded from backup and device transfer by the host. */
class SharedPreferencesSecretEntries(context: Context) : SecretEntries {
    private val preferences: SharedPreferences =
        context.applicationContext.getSharedPreferences(FILE, Context.MODE_PRIVATE)

    override fun get(name: String): String? = preferences.getString(name, null)

    override fun put(name: String, value: String): Boolean = preferences.edit().putString(name, value).commit()

    override fun remove(name: String): Boolean = preferences.edit().remove(name).commit()

    override fun clear(): Boolean = preferences.edit().clear().commit()

    private companion object {
        const val FILE = "trinity_secure_storage"
    }
}

/** A non-exportable Android Keystore key. */
class KeystoreSecretKeys : SecretKeys {
    /** `getKey`, not `getEntry`, which answers null for any Keystore failure. */
    override fun existing(): SecretKey? = keyStore().getKey(ALIAS, null) as SecretKey?

    override fun create(): SecretKey {
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE)
        generator.init(
            KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build(),
        )
        return generator.generateKey()
    }

    override fun delete() {
        keyStore().deleteEntry(ALIAS)
    }

    private fun keyStore(): KeyStore = KeyStore.getInstance(KEYSTORE).apply { load(null) }

    private companion object {
        const val ALIAS = "trinity_secure_storage"
        const val KEYSTORE = "AndroidKeyStore"
    }
}
