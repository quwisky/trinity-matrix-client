import Capacitor
import TrinityAppLockCore

/**
 * Named secrets for the web layer (SecureStorageService in @trinity/platform-native), kept in
 * the Keychain by KeychainSecretStore. Values are never logged; every storage failure is
 * `storage-unavailable` with fixed text. Calls run off the main thread, in order.
 *
 * `cap sync` registers this class from the @trinity/capacitor-app-lock package, so it is a
 * public CAPPlugin: Capacitor's automatic registration skips CAPInstancePlugin subclasses.
 */
@objc(SecureStoragePlugin)
public class SecureStoragePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "SecureStoragePlugin"
    public let jsName = "TrinitySecureStorage"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "get", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "set", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "remove", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clear", returnType: CAPPluginReturnPromise),
    ]
    private let store = KeychainSecretStore()
    private let work = DispatchQueue(label: "dev.trinityproject.trinity.secure-storage.plugin", qos: .userInitiated)

    @objc func get(_ call: CAPPluginCall) {
        guard let key = call.getString("key") else {
            call.reject("Must provide key", "invalid-argument")
            return
        }
        run(call) { call.resolve(["value": try self.store.read(key) ?? NSNull()]) }
    }

    @objc func set(_ call: CAPPluginCall) {
        guard let key = call.getString("key"), let value = call.getString("value") else {
            call.reject("Must provide key and value", "invalid-argument")
            return
        }
        run(call) {
            try self.store.write(key, value)
            call.resolve()
        }
    }

    @objc func remove(_ call: CAPPluginCall) {
        guard let key = call.getString("key") else {
            call.reject("Must provide key", "invalid-argument")
            return
        }
        run(call) {
            try self.store.remove(key)
            call.resolve()
        }
    }

    @objc func clear(_ call: CAPPluginCall) {
        run(call) {
            try self.store.removeAll()
            call.resolve()
        }
    }

    private func run(_ call: CAPPluginCall, _ task: @escaping () throws -> Void) {
        work.async {
            do {
                try task()
            } catch {
                call.reject("Secure storage is unavailable", "storage-unavailable")
            }
        }
    }
}
