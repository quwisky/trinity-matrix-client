package dev.trinityproject.trinity.push

import org.json.JSONObject

/** What one notification shows. An empty subtitle shows nothing. */
data class RenderedNotification(val title: String, val subtitle: String, val body: String)

/**
 * A room as the app stored it in the push handoff. [directUserId] is the other person of a direct
 * chat of two, null for any other room. [encrypted] is false only when the app wrote that the
 * room is not encrypted: an entry stored without the flag counts as encrypted.
 */
data class HandoffRoom(val name: String, val directUserId: String?, val encrypted: Boolean = true) {
    /** Whether the chat's name says who sent [event]; null is an event that was not read. */
    fun namesSenderOf(event: JSONObject?): Boolean =
        directUserId != null && (event == null || PushRenderRules.stringOrNull(event, "sender") == directUserId)
}

/**
 * The text of a device-rendered push. The service reads it from the module's string resources
 * (`pushText` in DevicePushHandler.kt), so it follows the device's language. A JVM test has no
 * resources and uses [ENGLISH], which PushRenderRulesTest holds to res/values/strings.xml.
 */
data class PushText(
    val newMessage: String,
    /** The body when the stored token had expired, so nothing was read; opening Trinity renews it. */
    val expiredToken: String,
    val encryptedMessage: String,
    val sentImage: String,
    val sentVideo: String,
    val sentAudio: String,
    val sentFile: String,
    val sharedLocation: String,
    val sentSticker: String,
    /** Stands where a spoiler's text would. Equals spoiler.label in the app's `common` translations. */
    val spoiler: String,
    /** [spoiler] with its reason at `%1$s`. Equals spoiler.labelReason. */
    val spoilerReason: String,
) {
    fun spoilerLabel(reason: String?): String =
        if (reason.isNullOrEmpty()) spoiler else spoilerReason.replace("%1\$s", reason)

    companion object {
        val ENGLISH = PushText(
            newMessage = "New message",
            expiredToken = "Open Trinity to read this message",
            encryptedMessage = "Encrypted message",
            sentImage = "sent an image",
            sentVideo = "sent a video",
            sentAudio = "sent an audio message",
            sentFile = "sent a file",
            sharedLocation = "shared a location",
            sentSticker = "sent a sticker",
            spoiler = "Spoiler",
            spoilerReason = "Spoiler: %1\$s",
        )
    }
}

/**
 * Trinity's notification text rules, mirrored in Swift by `PushRenderRules` in the
 * TrinityPush package. Both run native/push-render/push-render-cases.json; change the
 * fixture and both implementations together.
 */
object PushRenderRules {
    /** The product name, the same in every language. */
    const val FALLBACK_TITLE = "Trinity"
    private const val MAX_BODY_CODE_POINTS = 200
    private const val ELLIPSIS = "…"

    /**
     * [tokenExpired]: the account's stored token had expired, so nothing was read and [event]
     * is null. The body then says how to read the message instead of "New message".
     * [decrypted]: this device decrypted [event], so its text is shown as in an unencrypted room.
     */
    fun render(
        event: JSONObject?,
        storedRoom: HandoffRoom?,
        stateRoomName: String?,
        senderName: String?,
        tokenExpired: Boolean = false,
        mode: String = NotificationTextMode.SHOW,
        decrypted: Boolean = false,
        text: PushText,
    ): RenderedNotification {
        // Before anything reads the event. No title: the system shows the app's own name.
        if (mode == NotificationTextMode.ALWAYS_HIDE) return RenderedNotification("", "", text.newMessage)
        val title = storedRoom?.name?.takeIf(::hasText)
            ?: stateRoomName?.takeIf(::hasText)
            ?: FALLBACK_TITLE
        // In a direct chat a sender who is not the contact is named by ID: the homeserver could
        // answer the contact's name for anyone.
        val namesSender = storedRoom?.namesSenderOf(event) == true
        val trustedName = if (storedRoom?.directUserId == null || namesSender) senderName?.takeIf(::hasText) else null
        val sender = trustedName ?: event?.let { stringOrNull(it, "sender") }
        val subtitle = if (namesSender || sender == null) "" else sender
        return RenderedNotification(
            title,
            subtitle,
            body(event, sender.orEmpty(), tokenExpired, showsText = decrypted || storedRoom?.encrypted == false, text),
        )
    }

    /**
     * Poll votes and live-location positions, which arrive about every 10 s while someone shares.
     * A server push rule can't drop them: encrypted, they look like call rings (`m.reference`).
     */
    val SILENT_TYPES = setOf(
        "org.matrix.msc3381.poll.response",
        "m.poll.response",
        "org.matrix.msc3672.beacon",
        "m.beacon",
    )

    /** Whether [event], read in the clear, shows no notification. */
    fun isSilent(event: JSONObject?): Boolean = event?.let { stringOrNull(it, "type") } in SILENT_TYPES

    fun stringOrNull(json: JSONObject, key: String): String? = json.opt(key) as? String

    private fun body(
        event: JSONObject?,
        sender: String,
        tokenExpired: Boolean,
        showsText: Boolean,
        text: PushText,
    ): String {
        if (event == null) return if (tokenExpired) text.expiredToken else text.newMessage
        if (event.optJSONObject("unsigned")?.has("redacted_because") == true) return text.newMessage
        val type = stringOrNull(event, "type")
        if (type == "m.room.encrypted") return text.encryptedMessage
        // Anyone whose server takes part in the room can send it unencrypted text under a
        // member's name. Unless the app stored the room as unencrypted or this device decrypted
        // the event, show none of it.
        if (!showsText) return text.newMessage
        return when (type) {
            "m.sticker" -> text.sentSticker
            "m.room.message" -> messageBody(event.optJSONObject("content"), sender, text)
            else -> text.newMessage
        }
    }

    private fun messageBody(content: JSONObject?, sender: String, text: PushText): String {
        val msgtype = content?.let { stringOrNull(it, "msgtype") } ?: return text.newMessage
        return when (msgtype) {
            "m.image" -> text.sentImage
            "m.video" -> text.sentVideo
            "m.audio" -> text.sentAudio
            "m.file" -> text.sentFile
            "m.location" -> text.sharedLocation
            "m.text", "m.notice", "m.emote" -> {
                val body = PushSpoilerText.of(content, text)?.let(::trimAndCap)
                when {
                    body.isNullOrEmpty() -> text.newMessage
                    msgtype == "m.emote" -> "* $sender $body"
                    else -> body
                }
            }
            else -> text.newMessage
        }
    }

    /** Trim Unicode whitespace; past 200 code points keep 199 and add an ellipsis. */
    private fun trimAndCap(body: String): String {
        val trimmed = body.trim(::isUnicodeWhiteSpace)
        if (trimmed.codePointCount(0, trimmed.length) <= MAX_BODY_CODE_POINTS) return trimmed
        val end = trimmed.offsetByCodePoints(0, MAX_BODY_CODE_POINTS - 1)
        return trimmed.substring(0, end) + ELLIPSIS
    }

    internal fun hasText(value: String): Boolean = !value.all(::isUnicodeWhiteSpace)

    /**
     * The Unicode `White_Space` property, which Swift's `Unicode.Scalar.Properties.isWhitespace`
     * reads too. Java's `Character.isWhitespace` differs: it includes U+001C-U+001F and leaves
     * out U+0085 and the no-break spaces.
     */
    internal fun isUnicodeWhiteSpace(char: Char): Boolean = when (char.code) {
        in 0x0009..0x000D, 0x0020, 0x0085, 0x00A0, 0x1680,
        in 0x2000..0x200A, 0x2028, 0x2029, 0x202F, 0x205F, 0x3000 -> true
        else -> false
    }
}
