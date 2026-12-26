import Foundation

/// What one notification shows. An empty subtitle shows nothing.
public struct RenderedNotification: Equatable {
    public let title: String
    public let subtitle: String
    public let body: String

    public init(title: String, subtitle: String, body: String) {
        self.title = title
        self.subtitle = subtitle
        self.body = body
    }
}

/// A room as the app stored it in the push handoff. `directUserId` is the other person of a
/// direct chat of two, nil for any other room. `encrypted` is false only when the app wrote
/// that the room is not encrypted: an entry stored without the flag counts as encrypted.
public struct HandoffRoom: Codable, Equatable {
    public let name: String
    public let directUserId: String?
    public let encrypted: Bool

    public init(name: String, directUserId: String?, encrypted: Bool = true) {
        self.name = name
        self.directUserId = directUserId
        self.encrypted = encrypted
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        name = try container.decode(String.self, forKey: .name)
        directUserId = try container.decodeIfPresent(String.self, forKey: .directUserId)
        encrypted = try container.decodeIfPresent(Bool.self, forKey: .encrypted) ?? true
    }

    /// Whether the chat's name says who sent `event`; nil is an event that was not read.
    func namesSender(of event: [String: Any]?) -> Bool {
        guard let directUserId else { return false }
        return event == nil || event?["sender"] as? String == directUserId
    }
}

/// The text of a rendered push, mirrored in Kotlin by `PushText` (Android). `localized` reads
/// the running bundle's Localizable.strings (the app's or the extension's), so the text follows
/// the device's language. The package ships no resources: a bundle without the file or a key,
/// as under `swift test`, reads the English given here.
public struct PushText: Equatable {
    public let newMessage: String
    /// The body when the stored access token had expired, so nothing was read: only the
    /// running app can renew an OAuth token, and opening Trinity does.
    public let expiredToken: String
    public let encryptedMessage: String
    public let sentImage: String
    public let sentVideo: String
    public let sentAudio: String
    public let sentFile: String
    public let sharedLocation: String
    public let sentSticker: String
    /// Stands where a spoiler's text would. Equals spoiler.label in the app's `common` translations.
    public let spoiler: String
    /// `spoiler` with its reason at `%@`. Equals spoiler.labelReason.
    public let spoilerReason: String

    public static let localized = PushText(bundle: .main)

    init(bundle: Bundle) {
        func string(_ key: String, _ english: String) -> String {
            bundle.localizedString(forKey: key, value: english, table: nil)
        }
        newMessage = string("trinity_push_new_message", "New message")
        expiredToken = string("trinity_push_expired_token", "Open Trinity to read this message")
        encryptedMessage = string("trinity_push_encrypted_message", "Encrypted message")
        sentImage = string("trinity_push_sent_image", "sent an image")
        sentVideo = string("trinity_push_sent_video", "sent a video")
        sentAudio = string("trinity_push_sent_audio", "sent an audio message")
        sentFile = string("trinity_push_sent_file", "sent a file")
        sharedLocation = string("trinity_push_shared_location", "shared a location")
        sentSticker = string("trinity_push_sent_sticker", "sent a sticker")
        spoiler = string("trinity_push_spoiler", "Spoiler")
        spoilerReason = string("trinity_push_spoiler_reason", "Spoiler: %@")
    }

    func spoilerLabel(_ reason: String?) -> String {
        guard let reason, !reason.isEmpty else { return spoiler }
        return spoilerReason.replacingOccurrences(of: "%@", with: reason)
    }
}

/// Trinity's notification text rules, mirrored in Kotlin by `PushRenderRules` (Android).
/// Both run native/push-render/push-render-cases.json; change the fixture and both together.
public enum PushRenderRules {
    /// The product name, the same in every language.
    public static let fallbackTitle = "Trinity"
    /// Registered by the app at launch with the placeholder "New message".
    public static let privateCategory = "trinity.message.private"
    static let maxBodyCodePoints = 200

    /// `tokenExpired`: the account's stored token had expired, so nothing was read and `event`
    /// is nil. The body then says how to read the message instead of "New message".
    /// `decrypted`: this device decrypted `event`, so its text is shown as in an unencrypted room.
    public static func render(
        event: [String: Any]?,
        storedRoom: HandoffRoom?,
        stateRoomName: String?,
        senderName: String?,
        tokenExpired: Bool = false,
        mode: NotificationTextMode = .show,
        decrypted: Bool = false,
        text: PushText = .localized
    ) -> RenderedNotification {
        // Before anything reads the event. No title: the system shows the app's own name.
        if mode == .alwaysHide {
            return RenderedNotification(title: "", subtitle: "", body: text.newMessage)
        }
        let title = nonBlank(storedRoom?.name) ?? nonBlank(stateRoomName) ?? fallbackTitle
        // In a direct chat a sender who is not the contact is named by ID: the homeserver could
        // answer the contact's name for anyone.
        let namesSender = storedRoom?.namesSender(of: event) == true
        let trustedName = storedRoom?.directUserId == nil || namesSender ? nonBlank(senderName) : nil
        let sender = trustedName ?? (event?["sender"] as? String)
        let subtitle = namesSender ? "" : (sender ?? "")
        return RenderedNotification(
            title: title,
            subtitle: subtitle,
            body: body(
                event: event,
                sender: sender ?? "",
                tokenExpired: tokenExpired,
                showsText: decrypted || storedRoom?.encrypted == false,
                text: text
            )
        )
    }

    /// The value unless it is empty or only Unicode `White_Space` (the set Kotlin's
    /// `isUnicodeWhiteSpace` spells out).
    static func nonBlank(_ value: String?) -> String? {
        guard let value, !value.unicodeScalars.allSatisfy(\.properties.isWhitespace) else { return nil }
        return value
    }

    private static func body(
        event: [String: Any]?,
        sender: String,
        tokenExpired: Bool,
        showsText: Bool,
        text: PushText
    ) -> String {
        guard let event else { return tokenExpired ? text.expiredToken : text.newMessage }
        if (event["unsigned"] as? [String: Any])?["redacted_because"] != nil { return text.newMessage }
        let type = event["type"] as? String
        if type == "m.room.encrypted" { return text.encryptedMessage }
        // Anyone whose server takes part in the room can send it unencrypted text under a
        // member's name. Unless the app stored the room as unencrypted or this device decrypted
        // the event, show none of it.
        guard showsText else { return text.newMessage }
        switch type {
        case "m.sticker":
            return text.sentSticker
        case "m.room.message":
            return messageBody(content: event["content"] as? [String: Any], sender: sender, text: text)
        default:
            return text.newMessage
        }
    }

    private static func messageBody(content: [String: Any]?, sender: String, text: PushText) -> String {
        guard let msgtype = content?["msgtype"] as? String else { return text.newMessage }
        switch msgtype {
        case "m.image": return text.sentImage
        case "m.video": return text.sentVideo
        case "m.audio": return text.sentAudio
        case "m.file": return text.sentFile
        case "m.location": return text.sharedLocation
        case "m.text", "m.notice", "m.emote":
            guard let content, let raw = PushSpoilerText.of(content, text: text) else { return text.newMessage }
            let body = trimAndCap(raw)
            if body.isEmpty { return text.newMessage }
            return msgtype == "m.emote" ? "* \(sender) \(body)" : body
        default:
            return text.newMessage
        }
    }

    /// Trim Unicode whitespace; past 200 code points keep 199 and add an ellipsis. Counts
    /// Unicode scalars, never grapheme clusters or UTF-16 units, so no scalar is split.
    static func trimAndCap(_ body: String) -> String {
        let scalars = body.unicodeScalars
        guard let first = scalars.firstIndex(where: { !$0.properties.isWhitespace }),
              let last = scalars.lastIndex(where: { !$0.properties.isWhitespace })
        else { return "" }
        let trimmed = scalars[first...last]
        guard trimmed.count > maxBodyCodePoints else { return String(trimmed) }
        var kept = String.UnicodeScalarView()
        kept.append(contentsOf: trimmed.prefix(maxBodyCodePoints - 1))
        return String(kept) + "\u{2026}"
    }
}

/// The text fields of a notification's content, so the presentation step stays testable without
/// UserNotifications.
public protocol PushTextContent: AnyObject {
    var title: String { get set }
    var subtitle: String { get set }
    var body: String { get set }
    var categoryIdentifier: String { get set }
}

public extension PushRenderRules {
    /// The last change before the content goes to the system. Always hide drops everything about
    /// the message (no title: the system shows the app's own name); Hide on the lock screen keeps
    /// the text and lets iOS show the private category's placeholder while it hides previews.
    static func present(
        _ mode: NotificationTextMode,
        on content: PushTextContent,
        text: PushText = .localized
    ) {
        switch mode {
        case .show:
            break
        case .hideOnLockScreen:
            content.categoryIdentifier = privateCategory
        case .alwaysHide:
            content.title = ""
            content.subtitle = ""
            content.body = text.newMessage
            content.categoryIdentifier = ""
        }
    }
}

public extension PushRenderRules {
    /// Poll votes and live-location positions, which arrive about every 10 s while someone shares.
    /// A server push rule can't drop them: encrypted, they look like call rings (`m.reference`).
    /// Mirrors `PushRenderRules.SILENT_TYPES` on Android.
    static let silentTypes: Set<String> = [
        "org.matrix.msc3381.poll.response",
        "m.poll.response",
        "org.matrix.msc3672.beacon",
        "m.beacon",
    ]

    /// Whether `event`, read in the clear, shows no notification.
    static func isSilent(_ event: [String: Any]?) -> Bool {
        guard let type = event?["type"] as? String else { return false }
        return silentTypes.contains(type)
    }

    /// The thread a room's quiet notifications share, so each new one can replace the last.
    static func quietThread(_ roomId: String) -> String { "silent:" + roomId }

    /// The delivered notifications a new quiet one from `roomId` replaces.
    static func staleQuietIdentifiers(delivered: [(id: String, thread: String)], roomId: String) -> [String] {
        delivered.filter { $0.thread == quietThread(roomId) }.map(\.id)
    }

    /// Whether to render the message at all: not under Always hide (no fallback naming the room,
    /// no fetch), nor without a store.
    static func rendersMessage(store: HandoffReading?) -> Bool {
        NotificationTextMode.mirrored(by: store) != .alwaysHide
    }

    /// `handler`, reading the mirror again and applying it just before the content is handed
    /// over, on time or when time runs out, so a change made meanwhile still applies. When
    /// `accountId` has left the store by then (signed out), the content is the generic
    /// "Trinity" / "New message".
    static func presenting<Content: PushTextContent>(
        store: HandoffReading?,
        accountId: String? = nil,
        text: PushText = .localized,
        handler: @escaping (Content) -> Void
    ) -> (Content) -> Void {
        { content in
            if let accountId, store?.account(accountId) == nil {
                content.title = fallbackTitle
                content.subtitle = ""
                content.body = text.newMessage
            }
            present(NotificationTextMode.mirrored(by: store), on: content, text: text)
            handler(content)
        }
    }
}

public extension NotificationTextMode {
    /// What `store` holds; with no store (no app group), everything is hidden.
    static func mirrored(by store: HandoffReading?) -> NotificationTextMode {
        store?.notificationText() ?? .alwaysHide
    }
}
