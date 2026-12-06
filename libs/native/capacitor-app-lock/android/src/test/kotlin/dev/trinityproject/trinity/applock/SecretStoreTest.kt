package dev.trinityproject.trinity.applock

import java.security.UnrecoverableKeyException
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.SecretKeySpec
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The store's sealing and its absent/unreadable split, over an in-memory file and a plain JCE
 * key: the JVM has no Android Keystore, but the AES-GCM transformation is the same.
 */
class SecretStoreTest {
    private class MemoryEntries : SecretEntries {
        val map = HashMap<String, String>()
        var saves = true

        override fun get(name: String): String? = map[name]

        override fun put(name: String, value: String): Boolean {
            if (saves) map[name] = value
            return saves
        }

        override fun remove(name: String): Boolean {
            map.remove(name)
            return true
        }

        override fun clear(): Boolean {
            map.clear()
            return true
        }
    }

    private class MemoryKeys : SecretKeys {
        var key: SecretKey? = null
        var unrecoverable = false

        override fun existing(): SecretKey? {
            if (unrecoverable) throw UnrecoverableKeyException()
            return key
        }

        override fun create(): SecretKey =
            KeyGenerator.getInstance("AES").apply { init(256) }.generateKey().also { key = it }

        override fun delete() {
            key = null
            unrecoverable = false
        }
    }

    private val entries = MemoryEntries()
    private val keys = MemoryKeys()
    private val store = SecretStore(entries, keys)

    private fun assertRefused(block: () -> Unit) {
        try {
            block()
        } catch (error: SecretStoreException) {
            return
        }
        throw AssertionError("expected SecretStoreException")
    }

    @Test
    fun roundTripsUnicodeNamesAndValues() {
        store.write("matrix.accessToken:@ünï:server", "tökén✓")
        assertEquals("tökén✓", store.read("matrix.accessToken:@ünï:server"))
    }

    @Test
    fun readsAMissingEntryAsNull() {
        assertNull(store.read("absent"))
    }

    @Test
    fun refusesAValueCopiedUnderAnotherName() {
        store.write("a", "secret")
        entries.map["b"] = entries.map.getValue("a")
        assertRefused { store.read("b") }
    }

    @Test
    fun refusesGarbage() {
        store.write("other", "1")
        entries.map["x"] = "not base64!"
        assertRefused { store.read("x") }
    }

    @Test
    fun readsEntriesAsAbsentOnceTheirKeyIsGone() {
        store.write("a", "1")
        keys.delete()
        assertNull(store.read("a"))
    }

    @Test
    fun clearsOrphanedEntriesBeforeMakingANewKey() {
        store.write("a", "1")
        keys.delete()
        store.write("b", "2")
        assertEquals(setOf("b"), entries.map.keys)
        assertEquals("2", store.read("b"))
    }

    @Test
    fun readsEntriesAsAbsentWhenTheirKeyCannotSeal() {
        store.write("a", "1")
        // A key the cipher refuses, as a Keystore key that was permanently invalidated.
        keys.key = SecretKeySpec(ByteArray(5), "AES")
        assertNull(store.read("a"))
    }

    @Test
    fun readsEntriesAsAbsentWhenTheirKeyCannotBeRecovered() {
        store.write("a", "1")
        keys.unrecoverable = true
        assertNull(store.read("a"))
    }

    @Test
    fun replacesAnUnusableKeyAndItsEntriesOnWrite() {
        store.write("a", "1")
        keys.key = SecretKeySpec(ByteArray(5), "AES")
        store.write("b", "2")
        assertEquals(setOf("b"), entries.map.keys)
        assertEquals("2", store.read("b"))
    }

    @Test
    fun replacesAnUnrecoverableKeyOnWrite() {
        store.write("a", "1")
        keys.unrecoverable = true
        store.write("b", "2")
        assertEquals(setOf("b"), entries.map.keys)
        assertEquals("2", store.read("b"))
    }

    @Test
    fun clearRemovesEveryEntryAndTheKey() {
        store.write("a", "1")
        store.write("b", "2")
        store.clear()
        assertTrue(entries.map.isEmpty())
        assertNull(keys.existing())
    }

    @Test
    fun removeDeletesOneEntry() {
        store.write("a", "1")
        store.write("b", "2")
        store.remove("a")
        assertNull(store.read("a"))
        assertEquals("2", store.read("b"))
    }

    @Test
    fun writeFailsWhenTheEntryIsNotSaved() {
        entries.saves = false
        assertRefused { store.write("a", "1") }
    }
}
