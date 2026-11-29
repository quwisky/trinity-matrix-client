import Foundation
import Security

/// The Keychain operations on the store keys, swappable in tests. An item is named by its
/// store: `<user hash>.<device hash>`.
public protocol StoreKeychain {
    /// The item's bytes, or nil only when the Keychain says there is no such item. Every
    /// other answer throws: it does not show the item gone.
    func read(_ account: String) throws -> [UInt8]?

    /// Saves the item, replacing any under `account`.
    func save(_ account: String, _ key: [UInt8]) throws

    /// Nothing there is success.
    func delete(_ account: String) throws

    /// Deletes every store key; none there is success.
    func deleteAll() throws

    func accounts() throws -> [String]
}

/// Generic-password items of one keychain access group: `group`, the one the notification
/// extension shares, or without it the app's own (the first the app is entitled to, where an
/// item lands when none is named). Readable after the first unlock, so a background sync can
/// open a store on a locked phone; never synchronised, and never restored onto another device.
public struct SystemKeychain: StoreKeychain {
    static let service = "trinity-crypto-store"

    private let group: String?

    public init(group: String? = nil) {
        self.group = group
    }

    /// Every call goes through this query, so none reads or deletes in another group than
    /// the one the items are saved in.
    static func query(_ account: String?, group: String? = nil) -> [String: Any] {
        var query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrSynchronizable as String: false,
        ]
        if let account { query[kSecAttrAccount as String] = account }
        if let group { query[kSecAttrAccessGroup as String] = group }
        return query
    }

    static func attributes(_ key: [UInt8]) -> [String: Any] {
        [
            kSecValueData as String: Data(key),
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
    }

    static func accountsQuery(group: String? = nil) -> [String: Any] {
        var query = Self.query(nil, group: group)
        query[kSecReturnAttributes as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitAll
        return query
    }

    public func read(_ account: String) throws -> [UInt8]? {
        var query = Self.query(account, group: group)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = result as? Data else { throw StoreError.keychainUnreachable }
        return [UInt8](data)
    }

    public func save(_ account: String, _ key: [UInt8]) throws {
        let query = Self.query(account, group: group)
        let attributes = Self.attributes(key)
        var status = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
        if status == errSecItemNotFound {
            status = SecItemAdd(query.merging(attributes) { $1 } as CFDictionary, nil)
        }
        guard status == errSecSuccess else { throw StoreError.keychainUnreachable }
    }

    public func delete(_ account: String) throws {
        try remove(Self.query(account, group: group))
    }

    public func deleteAll() throws {
        try remove(Self.query(nil, group: group))
    }

    public func accounts() throws -> [String] {
        var result: CFTypeRef?
        let status = SecItemCopyMatching(Self.accountsQuery(group: group) as CFDictionary, &result)
        if status == errSecItemNotFound { return [] }
        guard status == errSecSuccess, let items = result as? [[String: Any]] else {
            throw StoreError.keychainUnreachable
        }
        return items.compactMap { $0[kSecAttrAccount as String] as? String }
    }

    private func remove(_ query: [String: Any]) throws {
        let status = SecItemDelete(query as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw StoreError.keychainUnreachable
        }
    }
}

/// A store's raw 32-byte key, kept only as its own Keychain item. It is made when the store's
/// directory is, and never again: a store whose item is gone is lost, not given a new key. The
/// key never leaves native code; callers overwrite what they get with ``zero(_:)``.
public final class StoreKeys {
    public static let keyLength = 32

    public enum Status: String {
        case present, absent, lost, unavailable
    }

    /// Process-wide: held from saving a new store's key until its directory exists, and by the
    /// deletions, so an erase or sweep never runs between the two.
    private static let lock = NSLock()

    private let keychain: StoreKeychain
    private let disk: StoreDisk
    private let random: () throws -> [UInt8]

    public init(
        keychain: StoreKeychain = SystemKeychain(),
        disk: StoreDisk = SystemDisk(),
        random: @escaping () throws -> [UInt8] = StoreKeys.randomKey
    ) {
        self.keychain = keychain
        self.disk = disk
        self.random = random
    }

    public static func randomKey() throws -> [UInt8] {
        var key = [UInt8](repeating: 0, count: keyLength)
        guard SecRandomCopyBytes(kSecRandomDefault, keyLength, &key) == errSecSuccess else {
            throw StoreError.keychainUnreachable
        }
        return key
    }

    /// Overwrites a key the caller is done with.
    public static func zero(_ key: inout [UInt8]) {
        key.withUnsafeMutableBytes { bytes in
            guard let base = bytes.baseAddress else { return }
            _ = memset_s(base, rsize_t(bytes.count), 0, rsize_t(bytes.count))
        }
    }

    /// The store's Keychain item: `<user hash>.<device hash>`, from its directory.
    static func account(_ store: URL) -> String {
        store.deletingLastPathComponent().lastPathComponent + "." + store.lastPathComponent
    }

    /// The key of the store in `directory`. A store that does not exist gets a new key, saved
    /// in place of any left under its name (Keychain items outlive an uninstall), and then its
    /// directory below `root`. An existing store without its item is refused: a new key would
    /// not open it.
    public func getOrCreate(root: URL, directory: URL) throws -> [UInt8] {
        Self.lock.lock()
        defer { Self.lock.unlock() }
        let account = Self.account(directory)
        if try exists(directory) {
            guard let key = try read(account) else { throw StoreError.keyUnavailable }
            return key
        }
        var key = try random()
        do {
            try reaching { try keychain.save(account, key) }
            do {
                try CryptoStores.create(directory, root: root)
            } catch {
                throw StoreError.disk
            }
            return key
        } catch {
            Self.zero(&key)
            throw error
        }
    }

    /// The key of the store in `directory`, or nil when the store or its key is not there or
    /// cannot be read: never makes or changes anything.
    public func existing(_ directory: URL) -> [UInt8]? {
        guard (try? exists(directory)) == true else { return nil }
        return try? read(Self.account(directory))
    }

    /// Whether the store in `directory` can open: never makes or changes anything.
    public func status(_ directory: URL) -> Status {
        do {
            guard try exists(directory) else { return .absent }
            guard var key = try read(Self.account(directory)) else { return .lost }
            Self.zero(&key)
            return .present
        } catch StoreError.keyUnavailable {
            return .lost
        } catch {
            return .unavailable
        }
    }

    /// Deletes the store's directory, then its key; nothing there is success.
    public func delete(_ directory: URL, timeout: TimeInterval) throws {
        try locked(timeout) {
            try CryptoStores.delete(directory, disk)
            try keychain.delete(Self.account(directory))
        }
    }

    /// Deletes every store below `root` and every store key: each store's by name, then the
    /// directories, then any item left. All three are tried; the first failure is thrown.
    public func wipe(_ root: URL, timeout: TimeInterval) throws {
        try locked(timeout) {
            var failure: Error?
            let steps: [() throws -> Void] = [
                { for store in CryptoStores.stores(root) { try self.keychain.delete(Self.account(store)) } },
                { try CryptoStores.delete(root, self.disk) },
                { try self.keychain.deleteAll() },
            ]
            for step in steps {
                do {
                    try step()
                } catch {
                    failure = failure ?? error
                }
            }
            if let failure { throw failure }
        }
    }

    /// Deletes the keys of stores gone from below `root`: never one that `keep` names or
    /// `open` has open, nor one whose directory cannot be seen right now.
    public func deleteOrphanKeys(
        _ root: URL, keep: Set<String>, open: MachineExecutors, timeout: TimeInterval
    ) throws {
        try locked(timeout) {
            for account in try keychain.accounts() {
                let store = account.replacingOccurrences(of: ".", with: "/")
                if keep.contains(store) || open.isOpen(store) { continue }
                guard let there = try? disk.exists(root.appendingPathComponent(store)), !there else { continue }
                try keychain.delete(account)
            }
        }
    }

    private func exists(_ directory: URL) throws -> Bool {
        do {
            return try disk.exists(directory)
        } catch {
            throw StoreError.disk
        }
    }

    /// The item as a key; an item of another length is not one.
    private func read(_ account: String) throws -> [UInt8]? {
        guard var key = try reaching({ try keychain.read(account) }) else { return nil }
        if key.count != Self.keyLength {
            Self.zero(&key)
            throw StoreError.keyUnavailable
        }
        return key
    }

    private func reaching<T>(_ call: () throws -> T) throws -> T {
        do {
            return try call()
        } catch {
            throw StoreError.keychainUnreachable
        }
    }

    /// Runs `work` under the lock, taken within `timeout`: a Keychain call that never returns
    /// must not hold up an erase.
    private func locked(_ timeout: TimeInterval, _ work: () throws -> Void) throws {
        guard Self.lock.lock(before: Date().addingTimeInterval(timeout)) else { throw StoreError.disk }
        defer { Self.lock.unlock() }
        try work()
    }
}
