import Foundation
import TrinityCryptoCore

/// Reads room events for the push renderer from the device's stores (`PushDecryption`), as the
/// process `holder` names: `nse` in the notification extension. Sends nothing, makes no store
/// and logs nothing.
public final class PushEventReader {
    private let decryption: PushDecryption
    // The extension can be suspended in the middle of a call too.
    private let activity = StoreActivity { reason, block in
        ProcessInfo.processInfo.performExpiringActivity(withReason: reason, using: block)
    }
    /// One read at a time, off the caller's thread: a call can wait 3 s for the store's lease.
    private let queue = DispatchQueue(label: "dev.trinityproject.trinity.crypto.push")

    public init(holder: String) {
        let location = NativeCrypto.location
        let sharedAs = location.shared ? holder : nil
        var nativeCall: PushDecryption.NativeCall?
        if NativeCrypto.built {
            nativeCall = { userId, deviceId, request, path, key in
                NativeCrypto.call(userId, deviceId, request, path, key, sharedAs: sharedAs)
            }
        }
        decryption = PushDecryption(
            storeKeys: StoreKeys(keychain: SystemKeychain(group: location.keychainGroup)),
            root: location.root,
            nativeCall: nativeCall)
    }

    /// The decrypted event as JSON, or nil for every failure; `missingKey` when the store has
    /// no key for it.
    public func read(
        userId: String, deviceId: String, roomId: String, eventJson: String
    ) async -> (event: String?, missingKey: Bool) {
        await withCheckedContinuation { continuation in
            queue.async {
                let reading = self.activity.run {
                    self.decryption.read(userId: userId, deviceId: deviceId, roomId: roomId, eventJson: eventJson)
                }
                continuation.resume(returning: (event: reading.event, missingKey: reading.missingKey))
            }
        }
    }
}
