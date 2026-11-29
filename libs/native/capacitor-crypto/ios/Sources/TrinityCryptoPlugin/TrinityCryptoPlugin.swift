import Capacitor
import Foundation
import TrinityCryptoCore
#if TRINITY_NATIVE_CRYPTO
import TrinityCryptoFFI
#endif

/**
 * The native crypto crate for the app's JavaScript shim, with the interface of the Android
 * plugin (android/app/src/main/java/.../crypto/TrinityCryptoPlugin.java). `call` and `callBatch`
 * take one machine's JSON request or batch and resolve `{ response }`, the crate's JSON; the
 * plugin opens that machine's store itself (path and Keychain key, never from or to JavaScript).
 * Errors carry a fixed message and a code, never request or answer text, and nothing is logged.
 *
 * The stores are in the App Group container (see `StoreLocation`), where the notification
 * extension can reach them, so each crate call keeps the process from being suspended
 * until it returns (see `native`).
 *
 * `cap sync` registers this class from the @trinity/capacitor-crypto package, so it is a public
 * CAPPlugin: Capacitor's automatic registration skips CAPInstancePlugin subclasses.
 */
@objc(TrinityCryptoPlugin)
public class TrinityCryptoPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "TrinityCryptoPlugin"
    public let jsName = "TrinityCrypto"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "available", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "call", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "callBatch", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "deleteStore", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "keyStatus", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "sweep", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "wipeAll", returnType: CAPPluginReturnPromise),
    ]

    #if TRINITY_NATIVE_CRYPTO
    private static let built = true
    #else
    /// A build made with TRINITY_NATIVE_CRYPTO=0: the crate is not in the app.
    private static let built = false
    #endif

    /// How long a deletion waits for the machine's earlier calls before it reports failure.
    private static let closeWait: TimeInterval = 5

    // Process-wide, not per plugin instance: a second web view must not get a second queue
    // for the same store.
    private static let executors = MachineExecutors()
    private static let location = StoreLocation.choose(
        appGroupContainer: (Bundle.main.object(forInfoDictionaryKey: "TrinityAppGroup") as? String)
            .flatMap { FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: $0) },
        keychainGroup: Bundle.main.object(forInfoDictionaryKey: "TrinityKeychainGroup") as? String,
        applicationSupport: FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0])
    private static let root = location.root
    private static let storeKeys = StoreKeys(keychain: SystemKeychain(group: location.keychainGroup))

    /// Deletions wait for a machine's queue here, never on the machine's own.
    private static let maintenance = DispatchQueue(label: "dev.trinityproject.trinity.crypto.maintenance")
    /// Key checks wait on the Keychain here, so one that hangs holds up no deletion or erase.
    private static let status = DispatchQueue(label: "dev.trinityproject.trinity.crypto.status")

    @objc func available(_ call: CAPPluginCall) {
        call.resolve(["available": Self.built])
    }

    @objc func call(_ call: CAPPluginCall) {
        run(call, "request")
    }

    @objc func callBatch(_ call: CAPPluginCall) {
        run(call, "requests")
    }

    /// Closes the machine after its earlier calls, then deletes its store and its Keychain
    /// key; nothing there is success. Fails when a call of that machine does not return in time.
    @objc func deleteStore(_ call: CAPPluginCall) {
        guard let userId = call.getString("userId"), let deviceId = call.getString("deviceId") else {
            call.reject("userId and deviceId are required", "InvalidArguments")
            return
        }
        let directory = CryptoStores.directory(Self.root, userId, deviceId)
        Self.maintenance.async {
            let deleted = Self.executors.retire(userId, deviceId, timeout: Self.closeWait) {
                Self.close(userId, deviceId)
                try Self.storeKeys.delete(directory, timeout: Self.closeWait)
            }
            if deleted {
                call.resolve()
            } else {
                call.reject("the store could not be deleted", "StoreUnavailable")
            }
        }
    }

    /// Whether the device's store can open, without making or changing anything: `present`,
    /// `absent` (no store), `lost` (its key is gone for good, so only a new device can sign
    /// back in) or `unavailable` (the Keychain cannot answer right now).
    @objc func keyStatus(_ call: CAPPluginCall) {
        guard let userId = call.getString("userId"), let deviceId = call.getString("deviceId") else {
            call.reject("userId and deviceId are required", "InvalidArguments")
            return
        }
        let directory = CryptoStores.directory(Self.root, userId, deviceId)
        Self.status.async {
            call.resolve(["status": Self.storeKeys.status(directory).rawValue])
        }
    }

    /// Deletes every store below `crypto/` that no `[userId, deviceId]` of `keep` (a JSON
    /// array) names, sparing any whose machine is open; then the user directories left empty,
    /// and the Keychain keys of stores that are gone. An empty `keep` deletes stores only with
    /// `noSessions` (the caller read a saved, empty session list); otherwise it rejects.
    @objc func sweep(_ call: CAPPluginCall) {
        guard let machines = Self.machines(call.getString("keep")) else {
            call.reject("keep must be a JSON array of [userId, deviceId]", "InvalidArguments")
            return
        }
        let keep = Set(machines.map { CryptoStores.key($0[0], $0[1]) })
        let noSessions = call.getBool("noSessions", false)
        Self.maintenance.async {
            var swept = CryptoStores.sweep(
                Self.root, keep: keep, noSessions: noSessions, idle: Self.executors, disk: SystemDisk())
            if swept {
                do {
                    try Self.storeKeys.deleteOrphanKeys(
                        Self.root, keep: keep, open: Self.executors, timeout: Self.closeWait)
                } catch {
                    swept = false
                }
            }
            if swept {
                call.resolve()
            } else {
                call.reject("a store could not be deleted", "StoreUnavailable")
            }
        }
    }

    /// Closes every machine, then deletes every store and every store's Keychain key: an erase
    /// of all data. Everything is deleted even when a machine did not close in time, but that
    /// is then reported as a failure; so is a Keychain that stays busy.
    @objc func wipeAll(_ call: CAPPluginCall) {
        Self.maintenance.async {
            let closed = Self.executors.retireAll(timeout: Self.closeWait) { userId, deviceId in
                Self.close(userId, deviceId)
            }
            var deleted = true
            do {
                try Self.storeKeys.wipe(Self.root, timeout: Self.closeWait)
            } catch {
                deleted = false
            }
            if closed && deleted {
                call.resolve()
            } else {
                call.reject("native crypto could not be erased completely", "StoreUnavailable")
            }
        }
    }

    private func run(_ call: CAPPluginCall, _ argument: String) {
        guard let userId = call.getString("userId"), let deviceId = call.getString("deviceId"),
              let request = call.getString(argument)
        else {
            call.reject("userId, deviceId and \(argument) are required", "InvalidArguments")
            return
        }
        guard Self.built else {
            call.reject("native crypto is not in this build", "NotBuilt")
            return
        }
        let directory = CryptoStores.directory(Self.root, userId, deviceId)
        // Requests that may hold an `init`, which needs the store key. Only a hint to skip the
        // Keychain for every other batch: an `init` it misses gets no key and the crate
        // refuses it.
        let opens = request.range(of: #""method"\s*:\s*"init""#, options: .regularExpression) != nil
        let submitted = Self.executors.submit(userId, deviceId, opens: opens, task: {
            var key: [UInt8] = []
            defer { StoreKeys.zero(&key) }
            do {
                if opens { key = try Self.storeKeys.getOrCreate(root: Self.root, directory: directory) }
                let response = key.withUnsafeBufferPointer {
                    Self.native(userId, deviceId, request, directory.path, opens ? $0 : nil)
                }
                call.resolve(["response": response])
            } catch StoreError.keyUnavailable {
                call.reject("the store key is unavailable", "KeyUnavailable")
            } catch StoreError.keychainUnreachable {
                call.reject("the keychain cannot be reached", "StoreUnavailable")
            } catch {
                call.reject("the store could not be opened", "StoreUnavailable")
            }
        }, retired: {
            // Queued behind a deletion: the machine it was for is closed and its store gone.
            if opens {
                call.reject("the store was deleted; open it again", "StoreUnavailable")
            } else {
                call.reject("the machine is not open", "UnknownMachine")
            }
        })
        switch submitted {
        case .ok: break
        case .queueFull: call.reject("too many calls are waiting for this machine", "QueueFull")
        case .tooManyMachines: call.reject("too many machines are open", "TooManyMachines")
        case .notOpen: call.reject("the machine is not open", "UnknownMachine")
        case .deleting: call.reject("the store is being deleted", "StoreUnavailable")
        }
    }

    /// `keep` as pairs of strings, or nil when it is not a JSON array of them.
    private static func machines(_ keep: String?) -> [[String]]? {
        guard let keep, let parsed = try? JSONSerialization.jsonObject(with: Data(keep.utf8)),
              let machines = parsed as? [[String]], machines.allSatisfy({ $0.count >= 2 })
        else { return nil }
        return machines
    }

    /// Closes the machine in the crate; the files go anyway, and a machine left open fails its
    /// next call.
    private static func close(_ userId: String, _ deviceId: String) {
        guard built,
              let request = try? JSONSerialization.data(
                  withJSONObject: ["method": "close", "userId": userId, "deviceId": deviceId]),
              let json = String(data: request, encoding: .utf8)
        else { return }
        _ = native(userId, deviceId, json, CryptoStores.directory(root, userId, deviceId).path, nil)
    }

    /// Runs one JSON request, or a JSON array of them, for one machine; blocks until done.
    /// `init` opens `path` with `key` (32 raw bytes) and is refused without it; in the shared
    /// location it opens the store as the holder `app`. The crate keeps nothing it is passed,
    /// and its answer is freed here, once.
    private static func native(
        _ userId: String, _ deviceId: String, _ request: String, _ path: String,
        _ key: UnsafeBufferPointer<UInt8>?
    ) -> String {
        #if TRINITY_NATIVE_CRYPTO
        let holder: String? = location.shared ? "app" : nil
        // iOS kills a process suspended while it holds a file lock in the shared container
        // (0xdead10cc), and SQLite takes one for every transaction: the activity keeps the
        // process running until this call has returned.
        let returned = DispatchSemaphore(value: 0)
        if location.shared {
            ProcessInfo.processInfo.performExpiringActivity(withReason: "Trinity crypto call") { expired in
                if !expired { returned.wait() }
            }
        }
        defer { returned.signal() }
        let answer = trinity_crypto_call_for_machine(
            userId, deviceId, request, path, key?.baseAddress, key?.count ?? 0, holder)
        defer { trinity_crypto_free(answer) }
        return String(cString: answer)
        #else
        return ""
        #endif
    }
}
