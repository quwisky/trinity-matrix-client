import Foundation

/// The user ID of the account a push belongs to, which the extension writes into the content's
/// userInfo for clearing the notifications of a room or a removed account. The gateway never forwards this key.
public let pushAccountKey = "trinity_account_id"

/// The gateway's data keys for a push about one event (top level of the APNs payload).
public struct PushPayload: Equatable {
    public let accountId: String
    public let roomId: String
    public let eventId: String

    /// Nil unless the push names an account of `store`, a room and an event.
    /// `trinity_user_id` holds the account's push tag, despite its name.
    public init?(userInfo: [AnyHashable: Any], store: HandoffReading?) {
        guard let tag = userInfo["trinity_user_id"] as? String,
              let accountId = store?.accountTagged(tag),
              let roomId = userInfo["room_id"] as? String,
              let eventId = userInfo["event_id"] as? String
        else { return nil }
        self.accountId = accountId
        self.roomId = roomId
        self.eventId = eventId
    }
}
