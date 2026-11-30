import Foundation
import TrinityCryptoCore
#if TRINITY_NATIVE_CRYPTO
import TrinityCryptoFFI
#endif

/// The native crypto crate and where its stores are, for the two processes that open them: the
/// app (the TrinityCrypto plugin) and the notification extension. No Capacitor, which the
/// extension must not link. Nothing else calls the crate.
public enum NativeCrypto {
    #if TRINITY_NATIVE_CRYPTO
    public static let built = true
    #else
    /// A build made with TRINITY_NATIVE_CRYPTO=0: the crate is not in the app.
    public static let built = false
    #endif

    /// From the process's own Info.plist: the app and the extension name the same App Group
    /// and Keychain group there.
    public static let location = StoreLocation.choose(
        appGroupContainer: (Bundle.main.object(forInfoDictionaryKey: "TrinityAppGroup") as? String)
            .flatMap { FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: $0) },
        keychainGroup: Bundle.main.object(forInfoDictionaryKey: "TrinityKeychainGroup") as? String,
        applicationSupport: FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0])

    /// Runs one JSON request, or a JSON array of them, for one machine; blocks until done.
    /// `init` opens `path` with `key` (32 raw bytes) and is refused without it; `holder` names
    /// this process for a store another process opens too. The crate keeps nothing it is
    /// passed, and its answer is freed here, once. Empty in a build without the crate.
    public static func call(
        _ userId: String, _ deviceId: String, _ request: String, _ path: String,
        _ key: UnsafeBufferPointer<UInt8>?, sharedAs holder: String?
    ) -> String {
        #if TRINITY_NATIVE_CRYPTO
        let answer = trinity_crypto_call_for_machine(
            userId, deviceId, request, path, key?.baseAddress, key?.count ?? 0, holder)
        defer { trinity_crypto_free(answer) }
        return String(cString: answer)
        #else
        return ""
        #endif
    }
}
