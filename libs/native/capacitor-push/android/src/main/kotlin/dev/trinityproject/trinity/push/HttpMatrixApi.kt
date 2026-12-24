package dev.trinityproject.trinity.push

import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URI
import java.net.URLEncoder
import org.json.JSONException
import org.json.JSONObject

/** One percent-encoded path segment: `/`, `+`, `$`, `!`, `:` and `@` never reach a path raw. */
fun encodePathSegment(value: String): String =
    URLEncoder.encode(value, Charsets.UTF_8.name()).replace("+", "%20")

/**
 * [MatrixApi] over HttpURLConnection. Each request gets what is left of the push's [Deadline]
 * as its connect and read timeout, its body must arrive within that deadline and a size cap, and
 * it is never retried. Logs nothing: URLs carry room and event IDs and headers carry the token.
 */
class HttpMatrixApi : MatrixApi {
    override fun event(account: HandoffAccount, roomId: String, eventId: String, deadline: Deadline): PushEventRead =
        get(account, "${room(roomId)}/event/${encodePathSegment(eventId)}", deadline)

    override fun memberDisplayName(account: HandoffAccount, roomId: String, userId: String, deadline: Deadline): String? =
        name(get(account, "${room(roomId)}/state/m.room.member/${encodePathSegment(userId)}", deadline), "displayname")

    override fun roomName(account: HandoffAccount, roomId: String, deadline: Deadline): String? =
        name(get(account, "${room(roomId)}/state/m.room.name", deadline), "name")

    // The query is a constant, so no caller can add a `since`, which would acknowledge the messages.
    override fun pendingToDevice(account: HandoffAccount, deadline: Deadline): PendingToDevice? =
        (get(account, SYNC_PATH, deadline, MAX_SYNC_BODY_BYTES) as? PushEventRead.Event)?.json?.let {
            PendingToDevice(
                it.optJSONObject("to_device")?.optJSONArray("events")?.toString() ?: "[]",
                it.optJSONObject("device_one_time_keys_count")?.toString() ?: "{}",
            )
        }

    private fun name(read: PushEventRead, key: String): String? =
        (read as? PushEventRead.Event)?.json
            ?.let { PushRenderRules.stringOrNull(it, key) }
            ?.takeIf(PushRenderRules::hasText)

    private fun room(roomId: String) = "/_matrix/client/v3/rooms/${encodePathSegment(roomId)}"

    private fun get(
        account: HandoffAccount,
        path: String,
        deadline: Deadline,
        maxBodyBytes: Int = MAX_BODY_BYTES,
    ): PushEventRead {
        val remaining = deadline.remainingMillis()
        if (remaining <= 0) return PushEventRead.Failed
        val connection = try {
            URI.create(account.homeserverUrl.trimEnd('/') + path).toURL().openConnection() as HttpURLConnection
        } catch (error: IllegalArgumentException) {
            return PushEventRead.Failed
        } catch (error: IOException) {
            return PushEventRead.Failed
        }
        return try {
            // The token is a header: never let a redirect carry it to another host.
            connection.instanceFollowRedirects = false
            connection.connectTimeout = remaining.toInt()
            connection.readTimeout = remaining.toInt()
            connection.setRequestProperty("Authorization", "Bearer ${account.accessToken}")
            connection.setRequestProperty("Accept", "application/json")
            when (connection.responseCode) {
                HttpURLConnection.HTTP_UNAUTHORIZED ->
                    if (accountLocked(connection, deadline)) PushEventRead.Failed else PushEventRead.Unauthorized
                HttpURLConnection.HTTP_OK ->
                    connection.inputStream.use { readCapped(it, deadline, maxBodyBytes) }
                        ?.let { PushEventRead.Event(JSONObject(it)) }
                        ?: PushEventRead.Failed
                else -> PushEventRead.Failed
            }
        } catch (error: IOException) {
            PushEventRead.Failed
        } catch (error: JSONException) {
            PushEventRead.Failed
        } finally {
            connection.disconnect()
        }
    }

    /**
     * Whether a 401 says the account is locked. Its token is still good, and a refresh would spend
     * the refresh token for another refusal. A body that cannot be read says nothing.
     */
    private fun accountLocked(connection: HttpURLConnection, deadline: Deadline): Boolean =
        try {
            connection.errorStream?.use { readCapped(it, deadline, MAX_BODY_BYTES) }
                ?.let { JSONObject(it).optString("errcode") } == M_USER_LOCKED
        } catch (error: IOException) {
            false
        } catch (error: JSONException) {
            false
        }

    /**
     * Null past the cap or the deadline. `readTimeout` bounds one socket read only, so a homeserver
     * dripping bytes would otherwise hold this thread and a growing buffer after the push moved on.
     */
    private fun readCapped(stream: InputStream, deadline: Deadline, maxBytes: Int): String? {
        val bytes = ByteArrayOutputStream()
        val chunk = ByteArray(READ_CHUNK_BYTES)
        while (true) {
            val read = stream.read(chunk)
            if (read < 0) return bytes.toString(Charsets.UTF_8.name())
            if (bytes.size() + read > maxBytes) return null
            bytes.write(chunk, 0, read)
            if (deadline.remainingMillis() <= 0) return null
        }
    }

    internal companion object {
        const val MAX_BODY_BYTES = 256 * 1024

        /** A page of to-device messages is larger than any event or state read. */
        const val MAX_SYNC_BODY_BYTES = 2 * 1024 * 1024

        /** Drops rooms, presence and account data: what is left is to-device and the key counts. */
        const val FILTER = """{"room":{"rooms":[]},"presence":{"types":[]},"account_data":{"types":[]}}"""
        private val SYNC_PATH =
            // set_presence: a sync without it marks the user online, whatever they chose.
            "/_matrix/client/v3/sync?timeout=0&set_presence=offline&filter=" +
                URLEncoder.encode(FILTER, Charsets.UTF_8.name())
        private const val M_USER_LOCKED = "M_USER_LOCKED"
        private const val READ_CHUNK_BYTES = 8 * 1024
    }
}
