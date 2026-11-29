import Foundation
import Security
import XCTest
@testable import TrinityCryptoCore

final class StoreKeysTests: StoreTestCase {
    private let keychain = FakeKeychain()
    private let disk = TestDisk()
    private lazy var keys = StoreKeys(keychain: keychain, disk: disk)
    private let idle = MachineExecutors(capacity: 8, maxMachines: 8)

    private func account(_ userId: String, _ deviceId: String) -> String {
        CryptoStores.sha256(userId) + "." + CryptoStores.sha256(deviceId)
    }

    private func open(_ userId: String, _ deviceId: String) throws -> [UInt8] {
        try keys.getOrCreate(root: root, directory: path(userId, deviceId))
    }

    private func assertThrows(_ expected: StoreError, _ work: () throws -> Void, line: UInt = #line) {
        XCTAssertThrowsError(try work(), line: line) { XCTAssertEqual($0 as? StoreError, expected, line: line) }
    }

    func testANewStoreGetsARandomKeyKeptOnlyInTheKeychainUnderItsDirectorysName() throws {
        let key = try open("@a:x", "D")

        XCTAssertEqual(key.count, 32)
        XCTAssertNotEqual(key, [UInt8](repeating: 0, count: 32))
        XCTAssertEqual(keychain.items, [account("@a:x", "D"): key])
        XCTAssertEqual(StoreKeys.account(path("@a:x", "D")), account("@a:x", "D"))
        // The directory is made with the key, and holds no copy of it.
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: path("@a:x", "D").path), [])
        // The same key opens the store again.
        XCTAssertEqual(try open("@a:x", "D"), key)
        XCTAssertNotEqual(try StoreKeys.randomKey(), try StoreKeys.randomKey())
    }

    func testTheItemIsAGenericPasswordReadableAfterFirstUnlockOnThisDeviceOnlyAndNeverSynchronised() {
        let add = SystemKeychain.query("a.b").merging(SystemKeychain.attributes([1, 2])) { $1 }

        XCTAssertEqual(add[kSecClass as String] as? String, kSecClassGenericPassword as String)
        XCTAssertEqual(add[kSecAttrService as String] as? String, "trinity-crypto-store")
        XCTAssertEqual(add[kSecAttrAccount as String] as? String, "a.b")
        XCTAssertEqual(add[kSecAttrSynchronizable as String] as? Bool, false)
        XCTAssertEqual(
            add[kSecAttrAccessible as String] as? String,
            kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly as String)
        XCTAssertEqual(add[kSecValueData as String] as? Data, Data([1, 2]))
        // No group is named: the item lands in the app's own, the first it is entitled to.
        XCTAssertNil(add[kSecAttrAccessGroup as String])

        let all = SystemKeychain.accountsQuery()
        XCTAssertNil(all[kSecAttrAccount as String], "the listing and the erase take every store's item")
        XCTAssertNil(SystemKeychain.query(nil)[kSecAttrAccount as String])
        XCTAssertEqual(all[kSecAttrService as String] as? String, "trinity-crypto-store")
        XCTAssertEqual(all[kSecReturnAttributes as String] as? Bool, true)
        XCTAssertNil(all[kSecReturnData as String], "and no secret")
        XCTAssertNil(all[kSecAttrAccessGroup as String])
    }

    func testEveryQueryOfASharedStoreNamesTheSharedGroupAndTheItemIsOtherwiseTheSame() {
        let own = SystemKeychain.query("a.b").merging(SystemKeychain.attributes([1, 2])) { $1 }
        let shared = SystemKeychain.query("a.b", group: "TEAM.shared").merging(SystemKeychain.attributes([1, 2])) { $1 }

        XCTAssertEqual(shared[kSecAttrAccessGroup as String] as? String, "TEAM.shared")
        XCTAssertEqual(
            shared[kSecAttrAccessible as String] as? String,
            kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly as String)
        XCTAssertEqual(shared[kSecAttrSynchronizable as String] as? Bool, false)
        XCTAssertEqual(Set(shared.keys), Set(own.keys).union([kSecAttrAccessGroup as String]))
        // The erase and the listing take every store's item of that group, and of no other.
        XCTAssertEqual(SystemKeychain.query(nil, group: "TEAM.shared")[kSecAttrAccessGroup as String] as? String, "TEAM.shared")
        XCTAssertEqual(
            SystemKeychain.accountsQuery(group: "TEAM.shared")[kSecAttrAccessGroup as String] as? String, "TEAM.shared")
    }

    func testOverwritingAKeyLeavesOnlyZeros() {
        var key: [UInt8] = [1, 2, 3]
        StoreKeys.zero(&key)
        XCTAssertEqual(key, [0, 0, 0])
        var none: [UInt8] = []
        StoreKeys.zero(&none)
    }

    func testStoresHaveTheirOwnKeysAndLosingOneLeavesTheOthersWorking() throws {
        let first = try open("@a:x", "D")
        let second = try open("@b:x", "D")
        XCTAssertNotEqual(first, second)

        keychain.items[account("@a:x", "D")] = nil

        assertThrows(.keyUnavailable) { _ = try open("@a:x", "D") }
        XCTAssertEqual(try open("@b:x", "D"), second)
    }

    func testAnExistingStoreWithoutItsKeyIsRefusedNotGivenANewKey() throws {
        // SQLite's files, or only the directory an interrupted first open left: both are a store.
        try store("@a:x", "D")
        try FileManager.default.createDirectory(at: path("@b:x", "D"), withIntermediateDirectories: true)

        assertThrows(.keyUnavailable) { _ = try open("@a:x", "D") }
        assertThrows(.keyUnavailable) { _ = try open("@b:x", "D") }
        XCTAssertEqual(keychain.items, [:], "no key was made")
        XCTAssertEqual(keys.status(path("@a:x", "D")), .lost)
    }

    func testOnlyAnItemTheKeychainSaysIsNotThereIsKeyUnavailable() throws {
        let key = try open("@a:x", "D")

        // Before the first unlock, or any other status: retryable, and never a new key.
        keychain.failing = true
        assertThrows(.keychainUnreachable) { _ = try open("@a:x", "D") }
        XCTAssertEqual(keys.status(path("@a:x", "D")), .unavailable)
        keychain.failing = false
        XCTAssertEqual(try open("@a:x", "D"), key)

        // An item that is not a store key is no key.
        keychain.items[account("@a:x", "D")] = [1, 2, 3]
        assertThrows(.keyUnavailable) { _ = try open("@a:x", "D") }
        XCTAssertEqual(keys.status(path("@a:x", "D")), .lost)
        XCTAssertEqual(keychain.items[account("@a:x", "D")], [1, 2, 3], "and is never replaced")
    }

    func testANewStoreWhoseKeyCannotBeSavedIsRetryableAndLeavesNoStore() throws {
        keychain.failing = true
        assertThrows(.keychainUnreachable) { _ = try open("@a:x", "D") }
        XCTAssertFalse(exists(path("@a:x", "D")), "a directory without its key would be a lost store")

        keychain.failing = false
        XCTAssertEqual(try open("@a:x", "D").count, 32)
    }

    func testTheStatusTellsALostKeyFromAMissingStoreAndAnUnreachableKeychain() throws {
        let directory = path("@a:x", "D")
        XCTAssertEqual(keys.status(directory), .absent)
        // A key left without its store (after an uninstall) is no store.
        keychain.items[account("@a:x", "D")] = [UInt8](repeating: 7, count: 32)
        XCTAssertEqual(keys.status(directory), .absent)

        _ = try open("@a:x", "D")
        XCTAssertEqual(keys.status(directory), .present)

        keychain.failing = true
        XCTAssertEqual(keys.status(directory), .unavailable)
        keychain.failing = false
        keychain.items = [:]
        XCTAssertEqual(keys.status(directory), .lost)
        XCTAssertEqual(keychain.items, [:], "asking never makes a key")
    }

    func testAStoreThatCannotBeStattedIsNeverGivenAKeyAndNeverLost() throws {
        let key = try open("@a:x", "D")
        disk.failing = [path("@a:x", "D").path, path("@b:x", "D").path]

        assertThrows(.disk) { _ = try open("@a:x", "D") }
        assertThrows(.disk) { _ = try open("@b:x", "D") }
        XCTAssertEqual(keys.status(path("@a:x", "D")), .unavailable)
        XCTAssertEqual(keychain.items, [account("@a:x", "D"): key])
    }

    func testAKeyLostAccountSignsInAsANewDeviceWhileItsOldStoreIsStillThere() throws {
        _ = try open("@a:x", "OLD")
        keychain.items = [:]
        XCTAssertEqual(keys.status(path("@a:x", "OLD")), .lost)

        let key = try open("@a:x", "NEW")

        XCTAssertEqual(try open("@a:x", "NEW"), key)
        assertThrows(.keyUnavailable) { _ = try open("@a:x", "OLD") }
    }

    func testAStaleItemWithoutAStoreIsReplaced() throws {
        let stale = [UInt8](repeating: 7, count: 32)
        keychain.items[account("@a:x", "D")] = stale

        let key = try open("@a:x", "D")

        XCTAssertNotEqual(key, stale)
        XCTAssertEqual(keychain.items[account("@a:x", "D")], key)
    }

    func testDeletingAStoreRemovesTheKeyAndIsIdempotent() throws {
        _ = try open("@a:x", "D")
        let other = try open("@b:x", "D")

        try keys.delete(path("@a:x", "D"), timeout: 5)
        try keys.delete(path("@a:x", "D"), timeout: 5)

        XCTAssertFalse(exists(path("@a:x", "D")))
        XCTAssertEqual(keychain.items, [account("@b:x", "D"): other])
        // A fresh store under the same name gets a fresh key.
        XCTAssertEqual(keys.status(path("@a:x", "D")), .absent)
        XCTAssertEqual(try open("@a:x", "D").count, 32)
    }

    func testWipeRemovesEveryStoreAndEveryStoreKey() throws {
        _ = try open("@a:x", "D")
        _ = try open("@b:x", "E")
        keychain.items["left.behind"] = [1]

        try keys.wipe(root, timeout: 5)

        XCTAssertFalse(exists(root))
        XCTAssertEqual(keychain.items, [:])
        // Nothing there is success.
        try keys.wipe(root, timeout: 5)
    }

    func testAWipeWhoseBulkDeleteFailsReportsFailureButStillDeletesEveryStoreAndItsKey() throws {
        _ = try open("@a:x", "D")
        _ = try open("@b:x", "E")
        keychain.failingDeleteAll = true

        XCTAssertThrowsError(try keys.wipe(root, timeout: 5))

        XCTAssertFalse(exists(root))
        XCTAssertEqual(keychain.items, [:])
    }

    func testTheSweepDeletesTheKeysOfStoresThatAreGone() throws {
        let kept = try open("@a:x", "D")
        _ = try open("@gone:x", "D")
        try FileManager.default.removeItem(at: path("@gone:x", "D"))

        try keys.deleteOrphanKeys(root, keep: [], open: idle, timeout: 5)

        XCTAssertEqual(keychain.items, [account("@a:x", "D"): kept], "a store on disk keeps its key")
    }

    func testTheSweepNeverDeletesTheKeyOfAKeptOpenOrUnseenStore() throws {
        // Three keys without a directory: one a saved account names, one whose machine is
        // open (its first open is between the key and the directory), one that cannot be seen.
        for user in ["@kept:x", "@open:x", "@unseen:x"] {
            keychain.items[account(user, "D")] = [UInt8](repeating: 1, count: 32)
        }
        XCTAssertEqual(idle.submit("@open:x", "D", opens: true, task: {}), .ok)
        disk.failing = [path("@unseen:x", "D").path]

        try keys.deleteOrphanKeys(root, keep: [CryptoStores.key("@kept:x", "D")], open: idle, timeout: 5)

        XCTAssertEqual(keychain.items.count, 3)
        // A listing that fails deletes nothing and is reported.
        keychain.failing = true
        XCTAssertThrowsError(try keys.deleteOrphanKeys(root, keep: [], open: idle, timeout: 5))
    }

    func testAnEraseWaitsForAStoreBeingMadeAndLeavesNoStoreWithoutItsKey() throws {
        let saving = DispatchSemaphore(value: 0)
        let release = DispatchSemaphore(value: 0)
        keychain.saving = {
            saving.signal()
            _ = release.arrives()
        }
        let made = DispatchSemaphore(value: 0)
        DispatchQueue.global().async {
            _ = try? self.open("@a:x", "D")
            made.signal()
        }
        XCTAssertTrue(saving.arrives())

        // The key is being saved and its directory does not exist yet: an erase that cannot
        // wait reports failure instead of waiting forever, and deletes nothing halfway.
        XCTAssertThrowsError(try keys.wipe(root, timeout: 0.1))

        let wiped = DispatchSemaphore(value: 0)
        let failed = Shared(false)
        DispatchQueue.global().async {
            do {
                try self.keys.wipe(self.root, timeout: 5)
            } catch {
                failed.value = true
            }
            wiped.signal()
        }
        release.signal()
        XCTAssertTrue(made.arrives())
        XCTAssertTrue(wiped.arrives())

        XCTAssertFalse(failed.value)
        XCTAssertFalse(exists(path("@a:x", "D")))
        XCTAssertEqual(keychain.items, [:])
    }
}
