import Foundation
import TrinityCryptoCore

/// Reads room events for the push renderer from the device's stores (`PushDecryption`), as the
/// process `holder` names: `nse` in the notification extension, which reads nothing while the
/// app is using the stores in the foreground and takes no to-device messages while it runs at
/// all (`AppPresence`). Sends nothing, makes no store and logs nothing.
public final class PushEventReader {
    private let decryption: PushDecryption
    // The extension can be suspended in the middle of a call too.
    private let activity = StoreActivity { reason, block in
        ProcessInfo.processInfo.performExpiringActivity(withReason: reason, using: block)
    }
    /// One read at a time, off the caller's thread: a call can wait 3 s for the store's lease.
    private let queue = DispatchQueue(label: "dev.trinityproject.trinity.crypto.push")

    private let appPresence: AppPresence?

    public init(holder: String, yieldingToApp: Bool) {
        let location = NativeCrypto.location
        appPresence = yieldingToApp && location.shared ? AppPresence(root: location.root) : nil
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
    /// no key for it and the app is not running.
    public func read(
        userId: String, deviceId: String, roomId: String, eventJson: String
    ) async -> (event: String?, missingKey: Bool) {
        await withCheckedContinuation { continuation in
            queue.async {
                if self.appPresence?.isPresent == true {
                    continuation.resume(returning: (event: nil, missingKey: false))
                    return
                }
                let reading = self.activity.run {
                    self.decryption.read(userId: userId, deviceId: deviceId, roomId: roomId, eventJson: eventJson)
                }
                // A key missing while the app runs is the app's to fetch: no sync is made for it.
                let fetchable = reading.missingKey && self.appPresence?.isRunning != true
                continuation.resume(returning: (event: reading.event, missingKey: fetchable))
            }
        }
    }

    /// Gives the machine to-device events a sync returned, as JSON text; true when it took
    /// them.
    public func receive(
        userId: String, deviceId: String, toDeviceEvents: String, oneTimeKeyCounts: String
    ) async -> Bool {
        await withCheckedContinuation { continuation in
            queue.async {
                if self.appPresence?.isRunning == true {
                    continuation.resume(returning: false)
                    return
                }
                continuation.resume(returning: self.activity.run {
                    self.decryption.receiveToDevice(
                        userId: userId, deviceId: deviceId, toDeviceEvents: toDeviceEvents,
                        oneTimeKeyCounts: oneTimeKeyCounts)
                })
            }
        }
    }
}
