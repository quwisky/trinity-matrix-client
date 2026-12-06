import Foundation
import Security

public enum SecretStoreError: Error {
    case unreadable
    case writeFailed
    case deleteFailed
}

/// Named secrets in the app's Keychain, one item per key: readable only while the device is
/// unlocked, never synchronised, never restored onto another device. Only `errSecItemNotFound`
/// reads as absent; any other failure throws.
public final class KeychainSecretStore {
    static let service = "dev.trinityproject.trinity.secure-storage"

    public init() {}

    private var serviceQuery: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: Self.service,
            kSecAttrSynchronizable as String: false,
        ]
    }

    private func query(_ key: String) -> [String: Any] {
        serviceQuery.merging([kSecAttrAccount as String: key]) { $1 }
    }

    public func read(_ key: String) throws -> String? {
        var request = query(key)
        request[kSecReturnData as String] = true
        request[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(request as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = result as? Data,
              let value = String(data: data, encoding: .utf8) else { throw SecretStoreError.unreadable }
        return value
    }

    public func write(_ key: String, _ value: String) throws {
        let attributes: [String: Any] = [
            kSecValueData as String: Data(value.utf8),
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
        ]
        var status = SecItemUpdate(query(key) as CFDictionary, attributes as CFDictionary)
        if status == errSecItemNotFound {
            status = SecItemAdd(query(key).merging(attributes) { $1 } as CFDictionary, nil)
        }
        guard status == errSecSuccess else { throw SecretStoreError.writeFailed }
    }

    public func remove(_ key: String) throws {
        try delete(query(key))
    }

    public func removeAll() throws {
        try delete(serviceQuery)
    }

    private func delete(_ query: [String: Any]) throws {
        let status = SecItemDelete(query as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw SecretStoreError.deleteFailed
        }
    }
}
