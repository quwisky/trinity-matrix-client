import Foundation
import XCTest
@testable import TrinityCryptoCore

final class CryptoStoresTests: StoreTestCase {
    func testTheStoreLivesUnderApplicationSupportByHashedUserAndDevice() {
        let directory = CryptoStores.directory(
            CryptoStores.root(URL(fileURLWithPath: "/data/Library/Application Support")), "@alice:example.org", "ABCDEF")
        XCTAssertEqual(
            directory.path,
            "/data/Library/Application Support/crypto/"
                + CryptoStores.sha256("@alice:example.org") + "/" + CryptoStores.sha256("ABCDEF"))
        XCTAssertEqual(
            CryptoStores.key("@alice:example.org", "ABCDEF"),
            CryptoStores.sha256("@alice:example.org") + "/" + CryptoStores.sha256("ABCDEF"))
        // SHA-256 of "abc", the FIPS 180-2 test vector.
        XCTAssertEqual(
            CryptoStores.sha256("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
    }

    func testTheStoresAreSharedOnlyWhenTheBuildHasTheAppGroupAndTheSharedKeychainGroup() {
        let container = URL(fileURLWithPath: "/shared/AppGroup")
        let applicationSupport = URL(fileURLWithPath: "/data/Library/Application Support")
        let sandbox = StoreLocation(root: CryptoStores.root(applicationSupport), keychainGroup: nil)

        let shared = StoreLocation.choose(
            appGroupContainer: container, keychainGroup: "TEAM.shared", applicationSupport: applicationSupport)
        XCTAssertEqual(shared.root.path, "/shared/AppGroup/crypto")
        XCTAssertEqual(shared.keychainGroup, "TEAM.shared")
        XCTAssertTrue(shared.shared)

        // Half of it is none of it: a store the extension reaches with a key it cannot read,
        // or the reverse, would only fail there.
        let incomplete: [(URL?, String?)] = [(nil, "TEAM.shared"), (container, nil), (container, ""), (nil, nil)]
        for (appGroup, group) in incomplete {
            let location = StoreLocation.choose(
                appGroupContainer: appGroup, keychainGroup: group, applicationSupport: applicationSupport)
            XCTAssertEqual(location, sandbox)
            XCTAssertFalse(location.shared)
        }
    }

    func testDevicesAndUsersNeverShareAStore() {
        XCTAssertNotEqual(path("@a:x", "D1"), path("@a:x", "D2"))
        XCTAssertNotEqual(path("@a:x", "D1"), path("@b:x", "D1"))
    }

    func testANewStoreIsExcludedFromBackupAndReadableAfterTheFirstUnlock() throws {
        let directory = path("@a:x", "D")
        try CryptoStores.create(directory, root: root)

        XCTAssertTrue(exists(directory))
        let crypto = URL(fileURLWithPath: root.path, isDirectory: true)
        XCTAssertEqual(try crypto.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup, true)
        XCTAssertEqual(
            CryptoStores.directoryAttributes[.protectionKey] as? FileProtectionType,
            .completeUntilFirstUserAuthentication)
    }

    func testTheSweepDeletesOnlyStoresNoAccountNamesAndNoMachineHasOpen() throws {
        let kept = try store("@kept:x", "D")
        let open = try store("@open:x", "D")
        let orphan = try store("@gone:x", "D")
        let executors = MachineExecutors(capacity: 8, maxMachines: 8)
        XCTAssertEqual(executors.submit("@open:x", "D", opens: true, task: {}), .ok)

        XCTAssertTrue(
            CryptoStores.sweep(
                root, keep: [CryptoStores.key("@kept:x", "D")], noSessions: false, idle: executors, disk: TestDisk()))

        XCTAssertTrue(exists(kept))
        XCTAssertTrue(exists(open), "a sign-in in progress keeps its store")
        XCTAssertFalse(exists(orphan))
        XCTAssertFalse(exists(orphan.deletingLastPathComponent()), "its empty user directory goes too")
    }

    func testAnEmptyKeepListDeletesNothingUnlessTheCallerReadThatNoSessionExists() throws {
        let only = try store("@a:x", "D")
        let executors = MachineExecutors(capacity: 8, maxMachines: 8)
        // An unreadable session registry reads as empty: that must not erase every store.
        XCTAssertFalse(CryptoStores.sweep(root, keep: [], noSessions: false, idle: executors, disk: TestDisk()))
        XCTAssertTrue(exists(only))
        XCTAssertTrue(CryptoStores.sweep(root, keep: [], noSessions: true, idle: executors, disk: TestDisk()))
        XCTAssertFalse(exists(only))
        // Refused before looking at the disk: a listing that fails would show no stores.
        XCTAssertFalse(
            CryptoStores.sweep(
                support.appendingPathComponent("missing"), keep: [], noSessions: false, idle: executors,
                disk: TestDisk()))
    }

    func testADeletionThatLeavesAnythingBehindFails() throws {
        let directory = try store("@a:x", "D")
        let files = FileManager.default
        // A file that cannot be deleted (its directory is read-only) is reported, not ignored.
        try files.setAttributes([.posixPermissions: 0o555], ofItemAtPath: directory.path)
        XCTAssertThrowsError(try CryptoStores.delete(directory, TestDisk()))
        XCTAssertFalse(
            CryptoStores.sweep(root, keep: [], noSessions: true, idle: MachineExecutors(), disk: TestDisk()),
            "and fails the sweep")
        // So is a directory whose presence cannot be checked after a failed delete.
        let disk = TestDisk()
        disk.failing = [directory.path]
        XCTAssertThrowsError(try CryptoStores.delete(directory, disk))
        try files.setAttributes([.posixPermissions: 0o755], ofItemAtPath: directory.path)

        try CryptoStores.delete(directory, TestDisk())
        XCTAssertFalse(exists(directory))
        // Nothing there is success.
        try CryptoStores.delete(directory, TestDisk())
    }
}
