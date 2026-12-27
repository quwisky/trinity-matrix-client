package dev.trinityproject.trinity.applock

import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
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

        /** How many of the next lookups answer "no key" although there is one, as Android can. */
        var missedLookups = 0

        override fun existing(): SecretKey? = if (missedLookups-- > 0) null else key

        override fun create(): SecretKey =
            KeyGenerator.getInstance("AES").apply { init(256) }.generateKey().also { key = it }

        override fun delete() {
            key = null
        }
    }

    private val entries = MemoryEntries()
    private val keys = MemoryKeys()
    private val store = SecretStore(entries, keys, confirmDelayMs = 0)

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
    fun readsAnEntryAlthoughALookupMissesItsKey() {
        store.write("a", "1")
        keys.missedLookups = 2
        assertEquals("1", store.read("a"))
    }

    @Test
    fun keepsTheOtherEntriesWhenALookupMissesTheKeyDuringAWrite() {
        store.write("a", "1")
        keys.missedLookups = 2
        store.write("b", "2")
        assertEquals("1", store.read("a"))
        assertEquals("2", store.read("b"))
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
