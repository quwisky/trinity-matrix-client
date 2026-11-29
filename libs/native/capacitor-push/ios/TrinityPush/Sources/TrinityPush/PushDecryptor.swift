/// What the machine made of an event: `event`, the decrypted event as JSON, when it read it;
/// `missingKey` when it lacks the key.
public struct PushReading: Equatable {
    public let event: String?
    public let missingKey: Bool

    public init(event: String?, missingKey: Bool = false) {
        self.event = event
        self.missingKey = missingKey
    }
}

/// The account's crypto machine, as the push uses it. This package links no crypto: the
/// extension and the app's render probe hand theirs in.
public protocol PushDecryptor {
    /// Reads `eventJson`, an `m.room.encrypted` event. Every failure is a reading without an
    /// event.
    func read(accountId: String, deviceId: String, roomId: String, eventJson: String) async -> PushReading
}
