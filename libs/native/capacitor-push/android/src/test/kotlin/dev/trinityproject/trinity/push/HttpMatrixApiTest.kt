package dev.trinityproject.trinity.push

import com.sun.net.httpserver.HttpServer
import java.net.InetSocketAddress
import java.net.URLDecoder
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/** Runs HttpMatrixApi against a JDK HttpServer on the loopback interface. */
class HttpMatrixApiTest {
    private lateinit var server: HttpServer
    private val paths = mutableListOf<String>()
    private val queries = mutableListOf<String?>()
    private val authorizations = mutableListOf<String?>()

    @Before
    fun start() {
        server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.start()
    }

    @After
    fun stop() {
        server.stop(0)
    }

    private fun account() = HandoffAccount("http://127.0.0.1:${server.address.port}/", "secret", true)

    private fun respond(status: Int, body: String, delayMillis: Long = 0) {
        server.createContext("/") { exchange ->
            paths += exchange.requestURI.rawPath
            queries += exchange.requestURI.rawQuery
            authorizations += exchange.requestHeaders.getFirst("Authorization")
            Thread.sleep(delayMillis)
            val bytes = body.toByteArray()
            exchange.sendResponseHeaders(status, bytes.size.toLong())
            exchange.responseBody.use { it.write(bytes) }
        }
    }

    @Test
    fun encodesEachIdAsOnePathSegment() {
        assertEquals("%24abc%2Bdef%2Fghi", encodePathSegment("\$abc+def/ghi"))
        assertEquals("%21room%3Ahs", encodePathSegment("!room:hs"))
        assertEquals("%40alice%3Ahs", encodePathSegment("@alice:hs"))
    }

    @Test
    fun fetchesTheEventWithTheAccountsToken() {
        respond(200, """{"type":"m.room.message","sender":"@a:hs"}""")

        val read = HttpMatrixApi().event(account(), "!room:hs", "\$abc+def/ghi", Deadline.start())

        assertEquals("@a:hs", (read as PushEventRead.Event).json.getString("sender"))
        assertEquals(listOf("/_matrix/client/v3/rooms/%21room%3Ahs/event/%24abc%2Bdef%2Fghi"), paths)
        assertEquals(listOf<String?>("Bearer secret"), authorizations)
    }

    @Test
    fun aFetchSeparatesUnauthorizedFromFailed() {
        fun readAfter(status: Int, body: String = """{"errcode":"M_X"}"""): PushEventRead {
            respond(status, body)
            return HttpMatrixApi().event(account(), "!r:hs", "\$e", Deadline.start()).also { server.removeContext("/") }
        }

        assertEquals(PushEventRead.Unauthorized, readAfter(401))
        assertEquals(PushEventRead.Failed, readAfter(403))
        assertEquals(PushEventRead.Failed, readAfter(404))
        assertEquals(PushEventRead.Failed, readAfter(500))
        assertEquals(PushEventRead.Failed, readAfter(200, "<html>captive portal</html>"))
    }

    @Test
    fun aRejectedNameReadIsNoName() {
        respond(401, """{"errcode":"M_UNKNOWN_TOKEN"}""")

        assertNull(HttpMatrixApi().memberDisplayName(account(), "!r:hs", "@a:hs", Deadline.start()))
        assertNull(HttpMatrixApi().roomName(account(), "!r:hs", Deadline.start()))
    }

    @Test
    fun aReadEventNeverPrintsItsContent() {
        assertFalse(PushEventRead.Event(JSONObject().put("body", "Secret plans")).toString().contains("Secret"))
    }

    @Test
    fun givesUpWhenTheBudgetRunsOut() {
        respond(200, """{"type":"m.room.message"}""", delayMillis = 2_000)
        val started = monotonicMillis()

        val read = HttpMatrixApi().event(account(), "!r:hs", "\$e", Deadline(started + 300, ::monotonicMillis))

        assertEquals(PushEventRead.Failed, read)
        assertTrue(monotonicMillis() - started < 1_500)
    }

    @Test
    fun aBodyPastTheCapIsFailed() {
        fun bodyOf(size: Int): String {
            val wrapper = """{"type":"m.room.message","pad":""}"""
            return wrapper.replace("\"pad\":\"\"", "\"pad\":\"${"x".repeat(size - wrapper.length)}\"")
        }
        fun readOf(size: Int): PushEventRead {
            respond(200, bodyOf(size))
            return HttpMatrixApi().event(account(), "!r:hs", "\$e", Deadline.start()).also { server.removeContext("/") }
        }

        assertTrue(readOf(HttpMatrixApi.MAX_BODY_BYTES) is PushEventRead.Event)
        assertEquals(PushEventRead.Failed, readOf(HttpMatrixApi.MAX_BODY_BYTES + 1))
    }

    // Every byte arrives well inside the read timeout, so only the deadline check can end this.
    @Test(timeout = 10_000L)
    fun aDrippingBodyStopsAtTheDeadline() {
        server.createContext("/") { exchange ->
            exchange.sendResponseHeaders(200, 0)
            try {
                repeat(100) {
                    exchange.responseBody.write(' '.code)
                    exchange.responseBody.flush()
                    Thread.sleep(50)
                }
            } catch (error: java.io.IOException) {
                // The client gave up, which is what this test wants.
            }
            exchange.close()
        }
        val started = monotonicMillis()

        val read = HttpMatrixApi().event(account(), "!r:hs", "\$e", Deadline(started + 300, ::monotonicMillis))

        assertEquals(PushEventRead.Failed, read)
        assertTrue("took ${monotonicMillis() - started} ms", monotonicMillis() - started < 2_000)
    }

    @Test
    fun sendsNothingOnceTheBudgetIsSpent() {
        respond(200, """{"name":"Lobby"}""")

        assertNull(HttpMatrixApi().roomName(account(), "!r:hs", Deadline(0, { 1L })))
        assertNull(HttpMatrixApi().pendingToDevice(account(), Deadline(0, { 1L })))
        assertTrue(paths.isEmpty())
    }

    @Test
    fun readsAMissingDisplayNameAsNull() {
        respond(200, """{"membership":"join","displayname":null}""")

        assertNull(HttpMatrixApi().memberDisplayName(account(), "!r:hs", "@a:hs", Deadline.start()))
    }

    @Test
    fun neverFollowsARedirectWithTheToken() {
        val targetPaths = mutableListOf<String>()
        val target = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        target.createContext("/") { exchange ->
            targetPaths += exchange.requestURI.rawPath
            val bytes = """{"type":"m.room.message"}""".toByteArray()
            exchange.sendResponseHeaders(200, bytes.size.toLong())
            exchange.responseBody.use { it.write(bytes) }
        }
        target.start()
        try {
            server.createContext("/") { exchange ->
                paths += exchange.requestURI.rawPath
                exchange.responseHeaders.add("Location", "http://127.0.0.1:${target.address.port}/stolen")
                exchange.sendResponseHeaders(302, -1)
                exchange.close()
            }

            assertEquals(PushEventRead.Failed, HttpMatrixApi().event(account(), "!r:hs", "\$e", Deadline.start()))
            assertEquals(1, paths.size)
            assertTrue(targetPaths.isEmpty())
        } finally {
            target.stop(0)
        }
    }

    @Test
    fun pendingToDeviceAsksWithoutSinceAndWithTheFilterThatDropsRooms() {
        respond(200, "{}")

        HttpMatrixApi().pendingToDevice(account(), Deadline.start())

        assertEquals(listOf("/_matrix/client/v3/sync"), paths)
        assertEquals(listOf<String?>("Bearer secret"), authorizations)
        val query = queries.single()!!
        assertFalse(query.contains("since"))
        val parameters = query.split("&").associate { it.substringBefore("=") to it.substringAfter("=") }
        assertEquals(setOf("timeout", "set_presence", "filter"), parameters.keys)
        assertEquals("0", parameters["timeout"])
        assertEquals("offline", parameters["set_presence"])
        assertEquals(
            """{"room":{"rooms":[],"not_rooms":["ROOM"]},"presence":{"types":[]},"account_data":{"types":[]}}""",
            URLDecoder.decode(parameters["filter"], Charsets.UTF_8.name()).replace(Regex("![0-9a-f-]{36}:x"), "ROOM"),
        )
    }

    @Test
    fun eachPendingToDeviceReadDiffersSoNoCachedAnswerIsRepeated() {
        respond(200, "{}")

        repeat(2) { HttpMatrixApi().pendingToDevice(account(), Deadline.start()) }

        assertEquals(2, queries.toSet().size)
    }

    @Test
    fun unreadRoomsAsksForTheGivenRoomsAndReadsTheirCounts() {
        respond(
            200,
            """{"rooms":{"join":{"!read:hs":{"unread_notifications":{"notification_count":0}},""" +
                """"!unread:hs":{"unread_notifications":{"notification_count":2}},"!uncounted:hs":{}},""" +
                """"invite":{"!invited:hs":{}}}}""",
        )

        val unread = HttpMatrixApi().unreadRooms(account(), setOf("!read:hs"), Deadline.start())

        assertEquals(mapOf("!read:hs" to false, "!unread:hs" to true, "!uncounted:hs" to true, "!invited:hs" to true), unread)
        val query = queries.single()!!
        assertFalse(query.contains("since"))
        val filter = JSONObject(URLDecoder.decode(query.substringAfter("filter="), Charsets.UTF_8.name()))
        assertEquals("""["!read:hs"]""", filter.getJSONObject("room").getJSONArray("rooms").toString())
    }

    @Test
    fun eachUnreadRoomsReadDiffersSoNoCachedAnswerIsRepeated() {
        respond(200, "{}")

        repeat(2) { HttpMatrixApi().unreadRooms(account(), setOf("!r:hs"), Deadline.start()) }

        assertEquals(2, queries.toSet().size)
    }

    @Test
    fun unreadRoomsIsNullWhenTheReadFails() {
        respond(401, """{"errcode":"M_UNKNOWN_TOKEN"}""")

        assertNull(HttpMatrixApi().unreadRooms(account(), setOf("!r:hs"), Deadline.start()))
    }

    @Test
    fun pendingToDeviceReturnsTheEventsAndCountsAsText() {
        respond(
            200,
            """{"next_batch":"s1","to_device":{"events":[{"type":"m.room.encrypted","sender":"@a:hs"}]},""" +
                """"device_one_time_keys_count":{"signed_curve25519":50}}""",
        )

        val pending = HttpMatrixApi().pendingToDevice(account(), Deadline.start())!!

        // Parsed, because the JVM's org.json does not keep key order as Android's does.
        val events = JSONArray(pending.events)
        assertEquals(1, events.length())
        assertEquals("m.room.encrypted", events.getJSONObject(0).getString("type"))
        assertEquals("@a:hs", events.getJSONObject(0).getString("sender"))
        assertEquals("""{"signed_curve25519":50}""", pending.oneTimeKeyCounts)
        assertFalse(pending.toString().contains("encrypted"))
    }

    @Test
    fun pendingToDeviceIsEmptyWhenTheServerNamesNoEvents() {
        fun pendingOf(body: String): PendingToDevice? {
            respond(200, body)
            return HttpMatrixApi().pendingToDevice(account(), Deadline.start()).also { server.removeContext("/") }
        }

        assertEquals(PendingToDevice("[]", "{}"), pendingOf("""{"next_batch":"s1"}"""))
        assertEquals(PendingToDevice("[]", "{}"), pendingOf("""{"to_device":{}}"""))
        assertEquals(PendingToDevice("[]", "{}"), pendingOf("""{"to_device":{"events":{}},"device_one_time_keys_count":[]}"""))
        assertEquals(PendingToDevice("[]", "{}"), pendingOf("""{"to_device":[],"device_one_time_keys_count":3}"""))
    }

    @Test
    fun pendingToDeviceIsNullOnAnErrorAnOversizedBodyOrBadJson() {
        fun pendingOf(status: Int, body: String): PendingToDevice? {
            respond(status, body)
            return HttpMatrixApi().pendingToDevice(account(), Deadline.start()).also { server.removeContext("/") }
        }
        fun bodyOf(size: Int): String {
            val wrapper = """{"to_device":{"events":[""]}}"""
            return wrapper.replace("[\"\"]", "[\"${"x".repeat(size - wrapper.length)}\"]")
        }

        for (status in listOf(401, 403, 404, 429, 500)) assertNull(pendingOf(status, """{"to_device":{"events":[]}}"""))
        assertNull(pendingOf(200, "<html>captive portal</html>"))
        assertNull(pendingOf(200, """[{"type":"m.room.encrypted"}]"""))
        assertNotNull(pendingOf(200, bodyOf(HttpMatrixApi.MAX_SYNC_BODY_BYTES)))
        assertNull(pendingOf(200, bodyOf(HttpMatrixApi.MAX_SYNC_BODY_BYTES + 1)))
    }
}
