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

/// The device's pending to-device messages and its one-time key counts, as JSON text: the
/// array and the object a sync answered.
public struct PendingToDevice: Equatable {
    public let events: String
    public let oneTimeKeyCounts: String

    public init(events: String, oneTimeKeyCounts: String) {
        self.events = events
        self.oneTimeKeyCounts = oneTimeKeyCounts
    }
}

/// The account's crypto machine, as the push uses it. This package links no crypto: the
/// extension and the app's render probe hand theirs in.
public protocol PushDecryptor {
    /// Reads `eventJson`, an `m.room.encrypted` event. Every failure is a reading without an
    /// event.
    func read(accountId: String, deviceId: String, roomId: String, eventJson: String) async -> PushReading

    /// Gives the machine pending to-device messages; false when it did not take them.
    func receive(accountId: String, deviceId: String, pending: PendingToDevice) async -> Bool
}
