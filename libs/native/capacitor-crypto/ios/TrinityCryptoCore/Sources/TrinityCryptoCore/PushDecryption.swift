import Foundation

/// Reads one room event for the push renderer on the account's machine, by the rules of
/// Android's `PushDecryption` (android/.../crypto/PushDecryption.java). It opens only a store
/// that exists and whose key the Keychain holds, never makes either, and answers no event for
/// every failure, without a reason.
public struct PushDecryption {
    /// The crate's host call for one machine, with the store's path and raw key; swappable in
    /// tests.
    public typealias NativeCall = (
        _ userId: String, _ deviceId: String, _ request: String, _ storePath: String,
        _ storeKey: UnsafeBufferPointer<UInt8>
    ) -> String

    /// What a push learned about one event.
    public struct Reading: Equatable {
        static let nothing = Reading(event: nil, missingKey: false)

        /// The decrypted event JSON, or nil.
        public let event: String?
        /// True when the machine has no key for the event's session or message index, or only an
        /// imported one.
        public let missingKey: Bool
    }

    /// WASM `ShieldColor.Red`.
    private static let red = 0
    /// WASM `ShieldColor.Grey`: the room key was imported, so nothing ties it to a sender.
    private static let grey = 1
    /// WASM `ShieldStateCode.UnsignedDevice`: the device is not signed by its owner.
    private static let unsignedDevice = 2

    private let storeKeys: StoreKeys
    private let root: URL
    private let nativeCall: NativeCall

    public init(storeKeys: StoreKeys, root: URL, nativeCall: @escaping NativeCall) {
        self.storeKeys = storeKeys
        self.root = root
        self.nativeCall = nativeCall
    }

    /// The decrypted event (JSON with `type` and `content`), or none when it cannot be read:
    /// no store for this device, no key for the store or for the event.
    /// Blocks the calling thread.
    public func read(userId: String, deviceId: String, roomId: String, eventJson: String) -> Reading {
        guard let request = Self.request(userId, deviceId, roomId, eventJson),
              let response = answers(userId, deviceId, request)
        else { return .nothing }
        return Self.reading(response)
    }

    /// Gives the machine to-device events a sync returned (`toDeviceEvents`: the JSON array as
    /// text; `oneTimeKeyCounts`: the sync's `device_one_time_keys_count` object as text). True
    /// when it took them. Sends nothing. Same rules as `read`: only an existing store.
    public func receiveToDevice(
        userId: String, deviceId: String, toDeviceEvents: String, oneTimeKeyCounts: String
    ) -> Bool {
        guard let counts = (try? JSONSerialization.jsonObject(with: Data(oneTimeKeyCounts.utf8))) as? [String: Any]
        else { return false }
        // The events stay text, as the crate takes them: nothing here reads a to-device message.
        let params: [String: Any] = [
            "toDeviceEvents": toDeviceEvents,
            "changedDevices": ["changed": [String](), "left": [String]()],
            "oneTimeKeysCounts": counts,
        ]
        let batch = Self.opening(userId, deviceId)
            + [Self.call("receiveSyncChanges", userId, deviceId, params)]
        guard let request = Self.text(batch), let response = answers(userId, deviceId, request),
              let taken = (try? JSONSerialization.jsonObject(with: Data(response.utf8))) as? [[String: Any]],
              taken.count >= 3
        else { return false }
        return !taken.prefix(3).contains { $0["error"] != nil }
    }

    /// The crate's answers to the batch `request`, or nil: the rules both entry points share.
    private func answers(_ userId: String, _ deviceId: String, _ request: String) -> String? {
        let directory = CryptoStores.directory(root, userId, deviceId)
        guard var key = storeKeys.existing(directory) else { return nil }
        defer { StoreKeys.zero(&key) }
        return key.withUnsafeBufferPointer {
            nativeCall(userId, deviceId, request, directory.path, $0)
        }
    }

    private static func call(
        _ method: String, _ userId: String, _ deviceId: String, _ params: [String: Any]
    ) -> [String: Any] {
        ["method": method, "userId": userId, "deviceId": deviceId, "params": params]
    }

    private static func text(_ batch: [[String: Any]]) -> String? {
        guard let data = try? JSONSerialization.data(withJSONObject: batch) else { return nil }
        return String(data: data, encoding: .utf8)
    }

    /// `init` first: the machine may not be open. Then no room key requests, which
    /// matrix-js-sdk switches off after its own `init`: a key this device lacks must not be
    /// asked of the others.
    private static func opening(_ userId: String, _ deviceId: String) -> [[String: Any]] {
        [
            ["method": "init", "userId": userId, "deviceId": deviceId],
            call("roomKeyRequestsEnabled", userId, deviceId, ["enabled": false]),
        ]
    }

    /// After ``opening(_:_:)``: the event, then its sender's identity, which decides what an
    /// unsigned device means (``reading(_:)``). Nil for an event without a sender.
    private static func request(
        _ userId: String, _ deviceId: String, _ roomId: String, _ eventJson: String
    ) -> String? {
        guard let event = (try? JSONSerialization.jsonObject(with: Data(eventJson.utf8))) as? [String: Any],
              let sender = event["sender"] as? String
        else { return nil }
        let decrypt: [String: Any] = [
            "event": eventJson,
            "roomId": roomId,
            "decryptionSettings": ["sender_device_trust_requirement": 0],
        ]
        return text(opening(userId, deviceId) + [
            call("decryptRoomEvent", userId, deviceId, decrypt),
            call("getIdentity", userId, deviceId, ["userId": sender]),
        ])
    }

    /// The decrypted event, when no answer of the batch is an error and its shield allows it.
    /// Untrusted decryption reads any event it has the key for and reports what is wrong with
    /// its sender only in the shield: the app shows a warning there, a notification has none.
    /// A red shield therefore shows no text (a sender the session does not belong to, a
    /// changed identity, a device its cross-signing owner did not sign, which a server may
    /// have added). The exception is a device of an owner with no cross-signing identity:
    /// there is nothing it could be signed with, and no stronger claim to protect. A grey shield
    /// shows no text either, and counts as a missing key: the sender's own copy may be waiting
    /// among the to-device messages.
    private static func reading(_ response: String) -> Reading {
        guard let answers = (try? JSONSerialization.jsonObject(with: Data(response.utf8))) as? [[String: Any]],
              answers.count >= 4,
              ![0, 1, 3].contains(where: { answers[$0]["error"] != nil })
        else { return .nothing }
        let decrypt = answers[2]
        if let error = decrypt["error"] {
            return Reading(event: nil, missingKey: missingKey(error))
        }
        guard let result = decrypt["result"] as? [String: Any],
              let event = result["event"] as? String,
              let shield = (result["shieldState"] as? [String: Any])?["lax"] as? [String: Any],
              let color = shield["color"] as? Int
        else { return .nothing }
        let ownerCannotSign = (shield["code"] as? Int) == unsignedDevice && answers[3]["result"] is NSNull
        if color == red && !ownerCannotSign { return .nothing }
        if color == grey { return Reading(event: nil, missingKey: true) }
        return Reading(event: event, missingKey: false)
    }

    /// WASM `DecryptionErrorCode` 0 (`MissingRoomKey`) or 1 (`UnknownMessageIndex`): a key
    /// that may still be on its way.
    private static func missingKey(_ error: Any) -> Bool {
        guard let error = error as? [String: Any],
              (error["code"] as? String) == "MegolmDecryptionError",
              let code = (error["details"] as? [String: Any])?["code"] as? Int
        else { return false }
        return code == 0 || code == 1
    }
}
