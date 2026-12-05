import CryptoKit
import Foundation

public enum StoreError: Error {
    /// The key is gone for good: the store exists and the Keychain says its item does not, or
    /// the item is not a store key. Only a new device (a new store) can sign back in.
    case keyUnavailable
    /// The Keychain cannot answer right now (before the first unlock after a restart, for
    /// one); retryable.
    case keychainUnreachable
    /// A file call failed, or the Keychain stayed busy.
    case disk
}

/// The file system call that decides a store's fate, swappable in tests.
public protocol StoreDisk {
    /// Whether `url` is there. Only "no such file" is false: a stat that fails any other way
    /// throws, as a store taken for absent gets a new key and one taken for present without
    /// its key gets its account a new device.
    func exists(_ url: URL) throws -> Bool
}

public struct SystemDisk: StoreDisk {
    public init() {}

    public func exists(_ url: URL) throws -> Bool {
        var info = stat()
        if lstat(url.path, &info) == 0 { return true }
        if errno == ENOENT { return false }
        throw StoreError.disk
    }
}

/// Where every store lives, and whether the notification extension can reach it.
public struct StoreLocation: Equatable {
    public let root: URL
    /// The Keychain access group of the store keys; nil for the app's own.
    public let keychainGroup: String?

    /// Whether the stores are in the App Group container with their keys in the shared
    /// Keychain group, so a second process may open them (`init` with `sharedAs`).
    public var shared: Bool { keychainGroup != nil }

    /// The App Group container with the shared Keychain group when the build has both;
    /// otherwise (a build without the entitlement) the app's own Application Support and
    /// Keychain group, which no other process opens.
    public static func choose(
        appGroupContainer: URL?, keychainGroup: String?, applicationSupport: URL
    ) -> StoreLocation {
        guard let appGroupContainer, let keychainGroup, !keychainGroup.isEmpty else {
            return StoreLocation(root: CryptoStores.root(applicationSupport), keychainGroup: nil)
        }
        return StoreLocation(root: CryptoStores.root(appGroupContainer), keychainGroup: keychainGroup)
    }
}

/// Where a machine's store lives: `<container>/crypto/<sha256(userId)>/<sha256(deviceId)>`, the
/// layout the Rust engine expects; ``StoreLocation`` picks the container. `crypto` is excluded
/// from backup and its files are readable after the first unlock, so a background sync can open
/// a store on a locked phone. The store key is not here: see ``StoreKeys``.
public enum CryptoStores {
    static let directoryAttributes: [FileAttributeKey: Any] = [
        .protectionKey: FileProtectionType.completeUntilFirstUserAuthentication
    ]

    public static func sha256(_ value: String) -> String {
        SHA256.hash(data: Data(value.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    /// The machine's store directory relative to `crypto/`, which also names its queue.
    public static func key(_ userId: String, _ deviceId: String) -> String {
        sha256(userId) + "/" + sha256(deviceId)
    }

    /// Every store lives below this directory.
    public static func root(_ container: URL) -> URL {
        container.appendingPathComponent("crypto", isDirectory: true)
    }

    public static func directory(_ root: URL, _ userId: String, _ deviceId: String) -> URL {
        root.appendingPathComponent(sha256(userId), isDirectory: true)
            .appendingPathComponent(sha256(deviceId), isDirectory: true)
    }

    /// Makes a new store's directory. `root` is excluded from backup before the store's own
    /// directory exists, so a failure there leaves no store behind.
    static func create(_ directory: URL, root: URL) throws {
        let files = FileManager.default
        try files.createDirectory(at: root, withIntermediateDirectories: true, attributes: directoryAttributes)
        var excluded = URLResourceValues()
        excluded.isExcludedFromBackup = true
        var crypto = root
        try crypto.setResourceValues(excluded)
        try files.createDirectory(at: directory, withIntermediateDirectories: true, attributes: directoryAttributes)
    }

    /// Deletes each store below `root` whose key (`<user hash>/<device hash>`) `keep` lacks and
    /// `idle` lets go, then the user directories left empty. False when a deletion failed, and
    /// when `keep` is empty without `noSessions`: an unreadable session registry reads as
    /// empty, and must not delete every store.
    public static func sweep(
        _ root: URL, keep: Set<String>, noSessions: Bool, idle: MachineExecutors, disk: StoreDisk
    ) -> Bool {
        if keep.isEmpty && !noSessions { return false }
        var swept = true
        for user in directories(root) {
            for device in directories(user) {
                let key = user.lastPathComponent + "/" + device.lastPathComponent
                if keep.contains(key) { continue }
                _ = idle.ifIdle(key) {
                    do {
                        try delete(device, disk)
                    } catch {
                        swept = false
                    }
                }
            }
            // rmdir, not removeItem: it refuses a directory an `init` has just filled.
            _ = rmdir(user.path)
        }
        return swept
    }

    /// Every store directory below `root`.
    static func stores(_ root: URL) -> [URL] {
        directories(root).flatMap(directories)
    }

    /// Deletes a store directory and everything in it; nothing there is not an error. Anything
    /// left, or that cannot be checked, is.
    static func delete(_ directory: URL, _ disk: StoreDisk) throws {
        do {
            try FileManager.default.removeItem(at: directory)
        } catch {
            if try disk.exists(directory) { throw StoreError.disk }
        }
    }

    private static func directories(_ url: URL) -> [URL] {
        let children = try? FileManager.default.contentsOfDirectory(
            at: url, includingPropertiesForKeys: [.isDirectoryKey])
        return (children ?? []).filter {
            (try? $0.resourceValues(forKeys: [.isDirectoryKey]))?.isDirectory == true
        }
    }
}
