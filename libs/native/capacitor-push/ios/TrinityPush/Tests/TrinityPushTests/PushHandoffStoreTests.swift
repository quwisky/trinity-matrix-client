import Foundation
import XCTest
@testable import TrinityPush

/// The app-group file half of the store, and the rule that keychain faults never crash.
/// Keychain writes are not exercised here: the macOS test host would put real items in the
/// developer's login keychain.
final class PushHandoffStoreTests: XCTestCase {
    private var container: URL!
    private var store: PushHandoffStore!

    override func setUpWithError() throws {
        container = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: container, withIntermediateDirectories: true)
        store = PushHandoffStore(keychainGroup: "invalid.group.for.tests", containerURL: container)
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: container)
    }

    private var roomsFile: URL { container.appendingPathComponent("push-handoff/rooms.json") }
    private var settingsFile: URL { container.appendingPathComponent("push-handoff/settings.json") }

    func testNotificationTextIsShowUntilTheAppWritesIt() throws {
        XCTAssertEqual(store.notificationText(), .show)
        try store.setNotificationText(.alwaysHide)
        XCTAssertEqual(store.notificationText(), .alwaysHide)
        try store.setNotificationText(.hideOnLockScreen)
        XCTAssertEqual(store.notificationText(), .hideOnLockScreen)
        try store.setNotificationText(.show)
        XCTAssertEqual(store.notificationText(), .show)
    }

    func testAnUnreadableNotificationTextHidesEverything() throws {
        try FileManager.default.createDirectory(
            at: settingsFile.deletingLastPathComponent(),
            withIntermediateDirectories: true
        )
        try Data("{ not json".utf8).write(to: settingsFile)
        XCTAssertEqual(store.notificationText(), .alwaysHide)
        try Data(#"{"notificationText":"sideways"}"#.utf8).write(to: settingsFile)
        XCTAssertEqual(store.notificationText(), .alwaysHide)
        try Data("{}".utf8).write(to: settingsFile)
        XCTAssertEqual(store.notificationText(), .alwaysHide)
    }

    func testTheNotificationTextIsWrittenBesideTheRooms() throws {
        try store.mergeRooms(["!a:hs": HandoffRoom(name: "A", directUserId: nil)], for: "@u:hs")
        try store.setNotificationText(.hideOnLockScreen)
        let stored = try JSONSerialization.jsonObject(with: Data(contentsOf: settingsFile)) as? [String: String]
        XCTAssertEqual(stored, ["notificationText": "hide-on-lock-screen"])
        XCTAssertEqual(store.room("@u:hs", "!a:hs"), HandoffRoom(name: "A", directUserId: nil))
    }

    func testTheEncryptedFlagIsStoredAndAnEntryWithoutItCountsAsEncrypted() throws {
        try store.mergeRooms(["!a:hs": HandoffRoom(name: "A", directUserId: nil, encrypted: false)], for: "@u:hs")
        XCTAssertEqual(store.room("@u:hs", "!a:hs")?.encrypted, false)

        try Data(#"{"@u:hs":{"!b:hs":{"name":"B","directUserId":"@bob:hs"}}}"#.utf8).write(to: roomsFile)
        XCTAssertEqual(store.room("@u:hs", "!b:hs"), HandoffRoom(name: "B", directUserId: "@bob:hs", encrypted: true))
    }

    func testClearRemovesTheNotificationText() throws {
        try store.setNotificationText(.alwaysHide)
        try? store.clear()
        XCTAssertFalse(FileManager.default.fileExists(atPath: settingsFile.path))
        XCTAssertEqual(store.notificationText(), .show)
    }

    func testAMissingMirrorShowsTextAndADamagedOrUnknownOneHidesEverything() throws {
        XCTAssertEqual(store.notificationText(), .show)
        try FileManager.default.createDirectory(
            at: settingsFile.deletingLastPathComponent(),
            withIntermediateDirectories: true
        )
        for damaged in ["", "null", "[]", #"{"notificationText":null}"#, #"{"notificationText":"Show"}"#] {
            try Data(damaged.utf8).write(to: settingsFile)
            XCTAssertEqual(store.notificationText(), .alwaysHide, damaged)
        }
        try FileManager.default.removeItem(at: settingsFile)
        XCTAssertEqual(store.notificationText(), .show)
    }

    func testTheHandoffDirectoryIsLeftOutOfBackups() throws {
        try store.mergeRooms(["!a:hs": HandoffRoom(name: "A", directUserId: nil)], for: "@u:hs")
        let directory = roomsFile.deletingLastPathComponent()
        XCTAssertEqual(try directory.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup, true)
    }

    func testMergesRoomsPerAccountAndKeepsTheOnesNotListed() throws {
        try store.mergeRooms(["!a:hs": HandoffRoom(name: "A", directUserId: nil), "!b:hs": HandoffRoom(name: "B", directUserId: "@bob:hs")], for: "@u:hs")
        try store.mergeRooms(["!a:hs": HandoffRoom(name: "A2", directUserId: nil)], for: "@u:hs")
        try store.mergeRooms(["!a:hs": HandoffRoom(name: "Other", directUserId: nil)], for: "@v:hs")

        XCTAssertEqual(store.room("@u:hs", "!a:hs"), HandoffRoom(name: "A2", directUserId: nil))
        XCTAssertEqual(store.room("@u:hs", "!b:hs"), HandoffRoom(name: "B", directUserId: "@bob:hs"))
        XCTAssertEqual(store.room("@v:hs", "!a:hs"), HandoffRoom(name: "Other", directUserId: nil))
        XCTAssertNil(store.room("@u:hs", "!missing:hs"))
    }

    func testRemovingAnAccountDeletesItsRoomsAndOnlyItsRooms() throws {
        try store.mergeRooms(["!a:hs": HandoffRoom(name: "A", directUserId: nil)], for: "@u:hs")
        try store.mergeRooms(["!a:hs": HandoffRoom(name: "Other", directUserId: nil)], for: "@v:hs")

        _ = try? store.removeAccount("@u:hs")

        XCTAssertNil(store.room("@u:hs", "!a:hs"))
        XCTAssertEqual(store.room("@v:hs", "!a:hs"), HandoffRoom(name: "Other", directUserId: nil))
    }

    func testClearEmptiesTheRoomsFile() throws {
        try store.mergeRooms(["!a:hs": HandoffRoom(name: "A", directUserId: nil)], for: "@u:hs")

        _ = try? store.clear()

        XCTAssertFalse(FileManager.default.fileExists(atPath: roomsFile.path))
        XCTAssertNil(store.room("@u:hs", "!a:hs"))
    }

    func testAMissingOrCorruptRoomsFileReadsAsNoRoom() throws {
        XCTAssertNil(store.room("@u:hs", "!a:hs"))

        try FileManager.default.createDirectory(at: roomsFile.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data("not json".utf8).write(to: roomsFile)

        XCTAssertNil(store.room("@u:hs", "!a:hs"))
    }

    func testAPushAddsItsAccountsCountToTheLastCountOfTheOthers() throws {
        let accounts = ["@a:hs", "@b:hs", "@new:hs"]
        try store.setUnread(3, for: "@a:hs")
        try store.setUnread(2, for: "@b:hs")

        XCTAssertEqual(store.badge(after: 1, for: "@b:hs", among: accounts), 4)
        XCTAssertEqual(store.badge(after: 0, for: "@a:hs", among: accounts), 1)
        XCTAssertEqual(store.badge(after: 5, for: "@new:hs", among: accounts), 6)
        XCTAssertEqual(store.badge(after: 0, for: "@b:hs", among: ["@b:hs"]), 0)
    }

    func testAPushOfAnUnknownAccountOrWithoutACountLeavesTheBadgeAndTheCounts() throws {
        let accounts = ["@a:hs", "@b:hs"]
        try store.setUnread(3, for: "@a:hs")

        XCTAssertNil(store.badge(after: 9, for: nil, among: accounts))
        XCTAssertNil(store.badge(after: 9, for: "@gone:hs", among: accounts))
        XCTAssertNil(store.badge(after: nil, for: "@a:hs", among: accounts))

        XCTAssertEqual(store.badge(after: 1, for: "@b:hs", among: accounts), 4)
    }

    func testARemovedAccountsCountIsGone() throws {
        try store.setUnread(3, for: "@a:hs")
        try store.setUnread(2, for: "@b:hs")

        _ = try? store.removeAccount("@a:hs")
        XCTAssertEqual(store.badge(after: 2, for: "@b:hs", among: ["@a:hs", "@b:hs"]), 2)

        _ = try? store.clear()
        XCTAssertEqual(store.badge(after: 1, for: "@a:hs", among: ["@a:hs", "@b:hs"]), 1)
    }

    func testACountOutOfRangeOrADamagedOneCannotBreakTheSum() throws {
        let accounts = ["@a:hs", "@b:hs"]
        try store.setUnread(Int.max, for: "@a:hs")
        XCTAssertEqual(store.badge(after: Int.max, for: "@b:hs", among: accounts), 2 * Int(Int32.max))
        XCTAssertEqual(store.badge(after: -4, for: "@b:hs", among: accounts), Int(Int32.max))

        let file = container.appendingPathComponent("push-handoff/unread/\(accountHash("@a:hs"))")
        try Data("not a number".utf8).write(to: file)
        XCTAssertEqual(store.badge(after: 1, for: "@b:hs", among: accounts), 1)
    }

    func testAnAccountThatWasNeverStoredReadsAsNoAccount() {
        XCTAssertNil(store.account("@never-stored:hs"))
    }
}

/// The stored account record: items written before expiries existed must still decode.
final class HandoffAccountTests: XCTestCase {
    private let stored = HandoffAccount(
        homeserverUrl: "https://hs.example", accessToken: "token", sound: true,
        accessTokenExpiresAt: Date(timeIntervalSince1970: 5))
    private let record = TokenRecord(
        accessToken: "a0", refreshToken: "r0", expiresAt: Date(timeIntervalSince1970: 1_760_000_300),
        tokenEndpoint: "https://op.example/token", revocationEndpoint: "https://op.example/revoke",
        clientId: "c", deviceId: "D", lineage: "L", state: .active)

    func testARecordsTokenAndExpiryReplaceTheEntrys() {
        let overlaid = stored.overlaid(by: .record(record))

        XCTAssertEqual(overlaid, HandoffAccount(
            homeserverUrl: "https://hs.example", accessToken: "a0", sound: true,
            accessTokenExpiresAt: record.expiresAt))
    }

    func testAnEntryWithATokenAndNoRecordIsUnchanged() {
        XCTAssertEqual(stored.overlaid(by: .absent), stored)
        XCTAssertEqual(stored.overlaid(by: .unavailable), stored)
    }

    func testAnEmptyTokenWithNoRecordReadsAsExpired() {
        let overlaid = HandoffAccount(homeserverUrl: "https://hs.example", accessToken: "", sound: true)
            .overlaid(by: .absent)

        XCTAssertEqual(overlaid.accessToken, "")
        XCTAssertTrue(overlaid.tokenExpired(at: Date()))
    }

    func testAnEmptyTokenWithAnUnavailableVaultReadsAsExpired() {
        let overlaid = HandoffAccount(homeserverUrl: "https://hs.example", accessToken: "", sound: true)
            .overlaid(by: .unavailable)

        XCTAssertTrue(overlaid.tokenExpired(at: Date()))
    }

    func testAnAccountStoredBeforeExpiriesExistedDecodesWithoutOne() throws {
        let legacy = Data(#"{"homeserverUrl":"https://hs.example","accessToken":"token","sound":false}"#.utf8)

        let account = try JSONDecoder().decode(HandoffAccount.self, from: legacy)

        XCTAssertEqual(account, HandoffAccount(homeserverUrl: "https://hs.example", accessToken: "token", sound: false))
        XCTAssertNil(account.accessTokenExpiresAt)
        XCTAssertNil(account.cryptoDeviceId)
        XCTAssertFalse(account.tokenExpired(at: .distantFuture))
    }

    func testTheCryptoDeviceRoundTripsAndAnAccountWithoutOneStoresNoKey() throws {
        let native = HandoffAccount(
            homeserverUrl: "https://hs.example", accessToken: "token", sound: true, cryptoDeviceId: "DEVICE", pushTag: "tag")
        let plain = HandoffAccount(homeserverUrl: "https://hs.example", accessToken: "token", sound: true)

        XCTAssertEqual(try JSONDecoder().decode(HandoffAccount.self, from: JSONEncoder().encode(native)), native)
        let encoded = try XCTUnwrap(String(data: JSONEncoder().encode(plain), encoding: .utf8))
        XCTAssertFalse(encoded.contains("cryptoDeviceId"))
    }

    func testTheTokenVaultsOverlayKeepsTheCryptoDeviceAndThePushTag() {
        let native = HandoffAccount(
            homeserverUrl: "https://hs.example", accessToken: "", sound: true, cryptoDeviceId: "DEVICE", pushTag: "tag")

        XCTAssertEqual(native.overlaid(by: .record(record)).cryptoDeviceId, "DEVICE")
        XCTAssertEqual(native.overlaid(by: .absent).cryptoDeviceId, "DEVICE")
        XCTAssertEqual(native.overlaid(by: .record(record)).pushTag, "tag")
        XCTAssertEqual(native.overlaid(by: .absent).pushTag, "tag")
    }

    func testTheExpiryRoundTripsThroughTheStoredEncoding() throws {
        let account = HandoffAccount(
            homeserverUrl: "https://hs.example",
            accessToken: "token",
            sound: true,
            accessTokenExpiresAt: Date(timeIntervalSince1970: 1_760_000_000)
        )

        let decoded = try JSONDecoder().decode(HandoffAccount.self, from: JSONEncoder().encode(account))

        XCTAssertEqual(decoded, account)
    }

    func testTheExpiryParsesLikeAndroidDoes() {
        XCTAssertNil(HandoffAccount.expiry(fromEpochMilliseconds: nil))
        XCTAssertNil(HandoffAccount.expiry(fromEpochMilliseconds: "1760000000000"))
        XCTAssertNil(HandoffAccount.expiry(fromEpochMilliseconds: NSNumber(value: 0)))
        XCTAssertNil(HandoffAccount.expiry(fromEpochMilliseconds: NSNumber(value: -1)))
        XCTAssertNil(HandoffAccount.expiry(fromEpochMilliseconds: NSNumber(value: 0.4)))
        XCTAssertNil(HandoffAccount.expiry(fromEpochMilliseconds: NSNumber(value: true)))
        XCTAssertNil(HandoffAccount.expiry(fromEpochMilliseconds: NSNumber(value: false)))
        XCTAssertNil(HandoffAccount.expiry(fromEpochMilliseconds: NSNumber(value: Double.nan)))
        XCTAssertNil(HandoffAccount.expiry(fromEpochMilliseconds: NSNumber(value: Double.infinity)))
        XCTAssertEqual(
            HandoffAccount.expiry(fromEpochMilliseconds: NSNumber(value: 1_760_000_000_000.0)),
            Date(timeIntervalSince1970: 1_760_000_000)
        )
        // Fractions of a millisecond are dropped, as Android's toLong() drops them.
        XCTAssertEqual(
            HandoffAccount.expiry(fromEpochMilliseconds: NSNumber(value: 1_760_000_000_000.7)),
            Date(timeIntervalSince1970: 1_760_000_000)
        )
        XCTAssertEqual(
            HandoffAccount.expiry(fromEpochMilliseconds: NSNumber(value: 1.9)),
            Date(timeIntervalSince1970: 0.001)
        )
    }

    func testAnAbsurdlyLargeExpiryIsAFarFutureDateAndNeverExpired() throws {
        let expiry = try XCTUnwrap(HandoffAccount.expiry(fromEpochMilliseconds: NSNumber(value: 1e30)))
        let account = HandoffAccount(homeserverUrl: "https://hs.example", accessToken: "token", sound: true, accessTokenExpiresAt: expiry)

        XCTAssertFalse(account.tokenExpired(at: Date(timeIntervalSince1970: 4_000_000_000)))
    }

    func testATokenHasExpiredFromItsExpiryInstantOn() {
        let expiry = Date(timeIntervalSince1970: 1_000)
        let account = HandoffAccount(homeserverUrl: "https://hs.example", accessToken: "token", sound: true, accessTokenExpiresAt: expiry)

        XCTAssertFalse(account.tokenExpired(at: expiry.addingTimeInterval(-0.001)))
        XCTAssertTrue(account.tokenExpired(at: expiry))
        XCTAssertTrue(account.tokenExpired(at: expiry.addingTimeInterval(60)))
    }
}
