package dev.trinityproject.trinity.push

import org.json.JSONObject

/**
 * One account's credentials as the app stored them; never a refresh token.
 * [accessTokenExpiresAt] is when the token stops working (epoch ms), for an OAuth account
 * whose server gave it a lifetime; null when it does not expire on a schedule.
 * [cryptoDeviceId] names the account's native crypto store; null for an account without one.
 * [pushTag] is what the account's pushes carry instead of its user ID; without one it gets none.
 */
data class HandoffAccount(
    val homeserverUrl: String,
    val accessToken: String,
    val sound: Boolean,
    val accessTokenExpiresAt: Long? = null,
    val cryptoDeviceId: String? = null,
    val pushTag: String? = null,
) {
    /** Whether the token had expired at [nowMillis]. A token without an expiry never has. */
    fun tokenExpired(nowMillis: Long): Boolean = accessTokenExpiresAt != null && nowMillis >= accessTokenExpiresAt

    fun with(record: TokenRecord): HandoffAccount =
        copy(accessToken = record.accessToken, accessTokenExpiresAt = record.expiresAtMillis)

    /**
     * The account as the vault says it is. A record replaces the stored token and expiry. With none,
     * a stored token stays (password and unmigrated accounts); an entry with no token reads as expired.
     */
    fun overlaidBy(read: TokenVaultRead): HandoffAccount = when {
        read is TokenVaultRead.Record -> with(read.record)
        accessToken.isEmpty() -> copy(accessTokenExpiresAt = 1L)
        else -> this
    }
}

/** Read side of the push handoff store. */
interface HandoffReader {
    /** The user ID of the account whose pushes carry [tag]; null when no account has it. */
    fun accountTagged(tag: String): String?
    fun account(userId: String): HandoffAccount?
    fun room(userId: String, roomId: String): HandoffRoom?

    /**
     * What a rendered push may show ([NotificationTextMode]). No default: every reader, a
     * wrapper included, must answer, so none can fall open to Show by forgetting to.
     */
    fun notificationText(): String
}

/** What reading an event answered. Only a 401 says the token itself was rejected. */
sealed interface PushEventRead {
    data class Event(val json: JSONObject) : PushEventRead {
        override fun toString(): String = "Event"
    }

    data object Unauthorized : PushEventRead

    data object Failed : PushEventRead
}

/** The client-server reads the renderer makes. Every failed name read is null. */
interface MatrixApi {
    fun event(account: HandoffAccount, roomId: String, eventId: String, deadline: Deadline): PushEventRead
    fun memberDisplayName(account: HandoffAccount, roomId: String, userId: String, deadline: Deadline): String?
    fun roomName(account: HandoffAccount, roomId: String, deadline: Deadline): String?

    /**
     * Whether each of [roomIds] still has something unread, an invitation included; a room the
     * account is not in is left out. Null when the read failed, or for a client that never asks.
     */
    fun unreadRooms(account: HandoffAccount, roomIds: Set<String>, deadline: Deadline): Map<String, Boolean>? = null

    /** The device's pending to-device messages; null when the read failed. Acknowledges nothing. */
    fun pendingToDevice(account: HandoffAccount, deadline: Deadline): PendingToDevice?
}

/** What a sync without `since` says is waiting for this device. Both are JSON text, passed on unread. */
data class PendingToDevice(val events: String, val oneTimeKeyCounts: String) {
    // Never the content: a log line or an assertion message must not carry key material.
    override fun toString(): String = "PendingToDevice"
}

fun monotonicMillis(): Long = System.nanoTime() / 1_000_000

/**
 * Wall-clock epoch milliseconds, compared with the stored token expiry. A type of its own, so
 * it cannot be passed where the monotonic read-budget clock (`() -> Long`) goes, or the other
 * way round; a lambda still converts to it.
 */
fun interface WallClock {
    fun nowMillis(): Long

    companion object {
        val SYSTEM = WallClock { System.currentTimeMillis() }
    }
}

/** One budget shared by every read for a push. */
class Deadline(private val endsAtMillis: Long, private val clock: () -> Long) {
    fun remainingMillis(): Long = endsAtMillis - clock()

    /** This budget, cut to [millis] from now when more is left. */
    fun atMost(millis: Long): Deadline = Deadline(minOf(endsAtMillis, clock() + millis), clock)

    companion object {
        const val BUDGET_MILLIS = 8_000L

        fun start(clock: () -> Long = ::monotonicMillis): Deadline =
            Deadline(clock() + BUDGET_MILLIS, clock)
    }
}

/** What to do with one push. */
sealed interface PushOutcome {
    data class Post(
        val accountId: String?,
        val roomId: String?,
        val eventId: String,
        val notification: RenderedNotification,
        val direct: Boolean,
        val sound: Boolean,
    ) : PushOutcome

    /** These rooms were read: drop their notifications. */
    data class CancelRooms(val accountId: String, val roomIds: Set<String>) : PushOutcome

    data object Ignore : PushOutcome
}

/** A to-device catch-up starts only with this much of the budget left. */
const val CATCH_UP_FLOOR_MILLIS = 2_000L

/**
 * What asking for the unread rooms may take. The homeserver works through every joined room for it,
 * and pushes are handled one after another, so a slow answer must not hold up the next message.
 */
const val UNREAD_READ_MILLIS = 3_000L

/**
 * Turns a gateway push (`event_id`, `room_id`, and the account's push tag in `trinity_user_id`)
 * into what to post. A token the store marks expired is not sent: it is refreshed first, and a 401 refreshes
 * once too. The push shows the room name with the expired-token text when an expired token could
 * not be refreshed. Any other failed read shows the room-name fallback.
 *
 * Only an account with a handoff entry can refresh: a vault record may outlive sign-out while its
 * revocation is pending.
 */
class PushResolver(
    private val store: HandoffReader,
    private val api: MatrixApi,
    private val wallClock: WallClock = WallClock.SYSTEM,
    private val tokens: PushTokenRefreshing? = null,
    private val decryptor: PushDecryptor? = null,
    private val text: PushText = PushText.ENGLISH,
    /** The rooms whose notifications show for an account. */
    private val shownRooms: (accountId: String) -> Set<String> = { emptySet() },
    /** False while a call may run: a catch-up would take its media keys from the app's client. */
    private val mayCatchUp: () -> Boolean = { true },
    /** Monotonic milliseconds for the read budget. Last, so a trailing lambda still sets it. */
    private val clock: () -> Long = ::monotonicMillis,
) {
    /** [deadline] covers every read and the refresh. */
    fun resolve(data: Map<String, String>, deadline: Deadline = Deadline.start(clock)): PushOutcome {
        // Holds the account's push tag, despite its name.
        val accountId = data["trinity_user_id"]?.let(store::accountTagged)
        val roomId = data["room_id"]
        val eventId = data["event_id"] ?: return roomsRead(accountId, deadline)
        var account = accountId?.let(store::account)
        if (accountId == null || account == null || roomId == null) {
            return PushOutcome.Post(
                accountId,
                roomId,
                eventId,
                RenderedNotification(PushRenderRules.FALLBACK_TITLE, "", text.newMessage),
                direct = false,
                sound = true,
            )
        }
        val expired = account.tokenExpired(wallClock.nowMillis())
        if (expired) {
            account = refreshed(account, accountId, deadline)
                ?: return fallback(account, accountId, roomId, eventId, tokenExpired = true)
        }
        var read = api.event(account, roomId, eventId, deadline)
        if (read == PushEventRead.Unauthorized && !expired) {
            account = refreshed(account, accountId, deadline)
                ?: return fallback(account, accountId, roomId, eventId, tokenExpired = false)
            read = api.event(account, roomId, eventId, deadline)
        }
        // A state read would carry the token the homeserver just rejected.
        if (read == PushEventRead.Unauthorized) {
            return fallback(account, accountId, roomId, eventId, tokenExpired = false)
        }
        val event = (read as? PushEventRead.Event)?.json
        val readable = event?.let { decrypted(it, account, accountId, roomId, deadline) }
        if (PushRenderRules.isSilent(readable ?: event)) return PushOutcome.Ignore
        val storedRoom = store.room(accountId, roomId)
        val stateRoomName = if (storedRoom == null) api.roomName(account, roomId, deadline) else null
        val senderName = event
            ?.let { PushRenderRules.stringOrNull(it, "sender") }
            ?.let { api.memberDisplayName(account, roomId, it, deadline) }
        return PushOutcome.Post(
            accountId,
            roomId,
            eventId,
            PushRenderRules.render(
                readable ?: event,
                storedRoom,
                stateRoomName,
                senderName,
                decrypted = readable != null,
                text = text,
            ),
            direct = storedRoom?.namesSenderOf(event) == true,
            sound = account.sound,
        )
    }

    /**
     * Something was read somewhere. The push names no room, so Trinity asks the account's homeserver
     * which rooms are read. Only a room it calls read loses its notification: without an answer, or
     * for a room the answer leaves out (one the account has left), it stays until it is tapped,
     * swiped away or the account signs out.
     */
    private fun roomsRead(accountId: String?, deadline: Deadline): PushOutcome {
        var account = accountId?.let(store::account)
        if (accountId == null || account == null) return PushOutcome.Ignore
        val shown = shownRooms(accountId)
        if (shown.isEmpty()) return PushOutcome.Ignore
        if (account.tokenExpired(wallClock.nowMillis())) {
            account = refreshed(account, accountId, deadline) ?: return PushOutcome.Ignore
        }
        val unread = api.unreadRooms(account, shown, deadline.atMost(UNREAD_READ_MILLIS)) ?: return PushOutcome.Ignore
        val read = shown.filter { unread[it] == false }.toSet()
        return if (read.isEmpty()) PushOutcome.Ignore else PushOutcome.CancelRooms(accountId, read)
    }

    /**
     * The account with a usable token; null for every other answer, which shows the fallback. Always
     * hide shows no text, so it spends no refresh token.
     */
    private fun refreshed(account: HandoffAccount, accountId: String, deadline: Deadline): HandoffAccount? {
        if (tokens == null || store.notificationText() == NotificationTextMode.ALWAYS_HIDE) return null
        return when (val answer = tokens.refreshForPush(accountId, account.accessToken, deadline)) {
            is TokenRefreshResult.Current -> account.with(answer.record)
            is TokenRefreshResult.Rotated -> account.with(answer.record)
            else -> null
        }
    }

    /**
     * [event] with the type and content its sender encrypted, when the account's crypto device
     * can read it; null otherwise, and under Always hide, which shows no text.
     */
    private fun decrypted(
        event: JSONObject,
        account: HandoffAccount,
        accountId: String,
        roomId: String,
        deadline: Deadline,
    ): JSONObject? {
        if (decryptor == null || PushRenderRules.stringOrNull(event, "type") != "m.room.encrypted") return null
        val deviceId = account.cryptoDeviceId ?: return null
        if (store.notificationText() == NotificationTextMode.ALWAYS_HIDE) return null
        val payload = try {
            var reading = decryptor.read(accountId, deviceId, roomId, event, deadline)
            if (reading.missingKey && caughtUp(decryptor, account, accountId, deviceId, deadline)) {
                reading = decryptor.read(accountId, deviceId, roomId, event, deadline)
            }
            reading.event
        } catch (error: Exception) {
            null
        } ?: return null
        // Who sent it stays the homeserver's word: the payload's own sender is not checked here.
        return JSONObject(event.toString()).put("type", payload.opt("type")).put("content", payload.opt("content"))
    }

    /**
     * Whether the machine took the device's pending to-device messages, where the room key of a
     * message sent after the app closed is waiting. Once per push, and not with too little time
     * left to read the event again. The read acknowledges nothing: the app's sync gets them too.
     * Not while a call may run ([mayCatchUp]): its media keys are for the app's client alone.
     */
    private fun caughtUp(
        decryptor: PushDecryptor,
        account: HandoffAccount,
        accountId: String,
        deviceId: String,
        deadline: Deadline,
    ): Boolean {
        if (!mayCatchUp() || deadline.remainingMillis() < CATCH_UP_FLOOR_MILLIS) return false
        val pending = api.pendingToDevice(account, deadline) ?: return false
        return pending.events != "[]" && decryptor.receive(accountId, deviceId, pending, deadline)
    }

    /** The notification from what the store holds alone, without reading anything. */
    private fun fallback(
        account: HandoffAccount,
        accountId: String,
        roomId: String,
        eventId: String,
        tokenExpired: Boolean,
    ): PushOutcome.Post {
        val storedRoom = store.room(accountId, roomId)
        return PushOutcome.Post(
            accountId,
            roomId,
            eventId,
            PushRenderRules.render(null, storedRoom, null, null, tokenExpired = tokenExpired, text = text),
            direct = storedRoom?.namesSenderOf(null) == true,
            sound = account.sound,
        )
    }
}
