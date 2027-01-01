import Foundation
import XCTest
@testable import TrinityPush

private struct FakeStore: HandoffReading {
    var accounts: [String: HandoffAccount]
    var rooms: [String: [String: HandoffRoom]] = [:]
    func accountTagged(_ tag: String) -> String? { accounts.keys.first { "tag-" + $0 == tag } }
    func account(_ userId: String) -> HandoffAccount? { accounts[userId] }
    func room(_ userId: String, _ roomId: String) -> HandoffRoom? { rooms[userId]?[roomId] }
    var text = NotificationTextMode.show
    func notificationText() -> NotificationTextMode { text }
}

private final class FakeAPI: MatrixPushAPI, @unchecked Sendable {
    private let lock = NSLock()
    private var recordedAccounts: [HandoffAccount] = []
    private var recordedRoomNameDeadlines: [Date] = []
    private var recordedMemberDeadlines: [Date] = []
    private var recordedEventDeadlines: [Date] = []
    private var eventReads: [PushEventRead]
    let memberName: String?
    let roomName: String?
    var eventDelay: UInt64 = 0
    var pending: PendingToDevice?
    private var recordedSyncs = 0
    var syncs: Int { lock.withLock { recordedSyncs } }

    var accounts: [HandoffAccount] { lock.withLock { recordedAccounts } }
    var roomNameDeadlines: [Date] { lock.withLock { recordedRoomNameDeadlines } }
    var memberDeadlines: [Date] { lock.withLock { recordedMemberDeadlines } }
    var eventDeadlines: [Date] { lock.withLock { recordedEventDeadlines } }
    var eventCalls: Int { eventDeadlines.count }

    init(event: [String: Any]? = nil, memberName: String? = nil, roomName: String? = nil) {
        eventReads = [event.map { .event($0) } ?? .failed]
        self.memberName = memberName
        self.roomName = roomName
    }

    /// Answers each read in turn, then fails, so a resolver that keeps retrying still ends.
    init(eventReads: [PushEventRead], memberName: String? = nil) {
        self.eventReads = eventReads + [.failed]
        self.memberName = memberName
        roomName = nil
    }

    func event(account: HandoffAccount, roomId: String, eventId: String, deadline: Date) async -> PushEventRead {
        let read = lock.withLock { () -> PushEventRead in
            recordedAccounts.append(account)
            recordedEventDeadlines.append(deadline)
            return eventReads.count > 1 ? eventReads.removeFirst() : eventReads.first ?? .failed
        }
        if eventDelay > 0 { try? await Task.sleep(nanoseconds: eventDelay) }
        return read
    }

    func memberDisplayName(account: HandoffAccount, roomId: String, userId: String, deadline: Date) async -> String? {
        lock.withLock {
            recordedAccounts.append(account)
            recordedMemberDeadlines.append(deadline)
        }
        return memberName
    }

    func roomName(account: HandoffAccount, roomId: String, deadline: Date) async -> String? {
        lock.withLock {
            recordedAccounts.append(account)
            recordedRoomNameDeadlines.append(deadline)
        }
        return roomName
    }

    func pendingToDevice(account: HandoffAccount, deadline: Date) async -> PendingToDevice? {
        lock.withLock { recordedSyncs += 1 }
        return pending
    }
}

private final class FakeTokens: PushTokenRefreshing, @unchecked Sendable {
    private let lock = NSLock()
    private var seen: [String] = []
    private var budgets: [TimeInterval] = []
    private let answer: TokenRefreshResult
    private let delay: Duration

    var tokensSeen: [String] { lock.withLock { seen } }
    var calls: Int { tokensSeen.count }
    var lastBudget: TimeInterval? { lock.withLock { budgets.last } }

    init(answer: TokenRefreshResult, delay: Duration = .zero) {
        self.answer = answer
        self.delay = delay
    }

    func refreshForPush(account: String, tokenSeen: String, budget: TimeInterval) async -> TokenRefreshResult {
        lock.withLock {
            seen.append(tokenSeen)
            budgets.append(budget)
        }
        try? await Task.sleep(for: delay)
        return answer
    }
}

private final class FakeDecryptor: PushDecryptor, @unchecked Sendable {
    private let lock = NSLock()
    private var recorded: [[String]] = []
    private var recordedPending: [PendingToDevice] = []
    private var readings: [PushReading]
    var takes = true

    var asked: [[String]] { lock.withLock { recorded } }
    var received: [PendingToDevice] { lock.withLock { recordedPending } }

    /// Answers each read in turn, then keeps giving the last.
    init(readings: [PushReading]) {
        self.readings = readings
    }

    convenience init(reading: PushReading) {
        self.init(readings: [reading])
    }

    convenience init(_ payload: [String: Any]) {
        let json = try! JSONSerialization.data(withJSONObject: payload)
        self.init(reading: PushReading(event: String(decoding: json, as: UTF8.self)))
    }

    func read(accountId: String, deviceId: String, roomId: String, eventJson: String) async -> PushReading {
        let event = (try? JSONSerialization.jsonObject(with: Data(eventJson.utf8))) as? [String: Any]
        let type = event?["type"] as? String ?? ""
        return lock.withLock {
            recorded.append([accountId, deviceId, roomId, type])
            return readings.count > 1 ? readings.removeFirst() : readings[0]
        }
    }

    func receive(accountId: String, deviceId: String, pending: PendingToDevice) async -> Bool {
        lock.withLock { recordedPending.append(pending) }
        return takes
    }
}

final class PushContentResolverTests: XCTestCase {
    private let alice = HandoffAccount(homeserverUrl: "https://a.example", accessToken: "token-a", sound: true)
    private let bob = HandoffAccount(homeserverUrl: "https://b.example", accessToken: "token-b", sound: false)

    private func payload(user: String = "@alice:hs") -> PushPayload {
        PushPayload(
            userInfo: ["trinity_user_id": "tag-" + user, "room_id": "!r:hs", "event_id": "$e"],
            store: FakeStore(accounts: [user: alice]))!
    }

    private func message(sender: String = "@carol:hs", body: String = "hello") -> [String: Any] {
        ["type": "m.room.message", "sender": sender, "content": ["msgtype": "m.text", "body": body]]
    }

    func testUnknownAccountLeavesTheGatewaysContentUnchanged() async {
        let api = FakeAPI(event: message())
        let resolver = PushContentResolver(store: FakeStore(accounts: [:]), api: api)

        let resolution = await resolver.resolve(payload())

        XCTAssertEqual(resolution, .unchanged)
        XCTAssertNil(resolver.fallback(for: payload()))
        XCTAssertTrue(api.accounts.isEmpty)
    }

    func testUnauthorizedFetchKeepsTheStoredRoomName() async {
        let store = FakeStore(accounts: ["@alice:hs": alice], rooms: ["@alice:hs": ["!r:hs": HandoffRoom(name: "Team", directUserId: nil)]])
        let resolution = await PushContentResolver(store: store, api: FakeAPI(event: nil)).resolve(payload())

        XCTAssertEqual(resolution, .rendered(RenderedNotification(title: "Team", subtitle: "", body: "New message"), sound: true))
    }

    func testExpiredTokenShowsTheOpenTrinityTextWithoutAnyRead() async {
        let expired = HandoffAccount(
            homeserverUrl: "https://a.example",
            accessToken: "token-a",
            sound: true,
            accessTokenExpiresAt: Date(timeIntervalSince1970: 1_000)
        )
        let store = FakeStore(accounts: ["@alice:hs": expired], rooms: ["@alice:hs": ["!r:hs": HandoffRoom(name: "Team", directUserId: nil)]])
        let api = FakeAPI(event: message(), memberName: "Carol", roomName: "Lobby")
        let resolver = PushContentResolver(store: store, api: api, now: { Date(timeIntervalSince1970: 1_000) })
        let expected = RenderedNotification(title: "Team", subtitle: "", body: "Open Trinity Chat to read this message")

        let resolution = await resolver.resolve(payload())

        XCTAssertEqual(resolution, .rendered(expected, sound: true))
        XCTAssertEqual(resolver.fallback(for: payload()), expected)
        XCTAssertTrue(api.accounts.isEmpty)
    }

    func testExpiredTokenForARoomNotStoredReadsNoRoomState() async {
        let expired = HandoffAccount(
            homeserverUrl: "https://a.example",
            accessToken: "token-a",
            sound: false,
            accessTokenExpiresAt: Date(timeIntervalSince1970: 1_000)
        )
        let api = FakeAPI(event: message(), roomName: "Lobby")
        let resolver = PushContentResolver(store: FakeStore(accounts: ["@alice:hs": expired]), api: api, now: { Date(timeIntervalSince1970: 5_000) })

        let resolution = await resolver.resolve(payload())

        XCTAssertEqual(resolution, .rendered(RenderedNotification(title: "Trinity Chat", subtitle: "", body: "Open Trinity Chat to read this message"), sound: false))
        XCTAssertTrue(api.accounts.isEmpty)
    }

    func testATokenBeforeItsExpiryIsStillUsed() async {
        let fresh = HandoffAccount(
            homeserverUrl: "https://a.example",
            accessToken: "token-a",
            sound: true,
            accessTokenExpiresAt: Date(timeIntervalSince1970: 1_001)
        )
        let store = FakeStore(accounts: ["@alice:hs": fresh], rooms: ["@alice:hs": ["!r:hs": HandoffRoom(name: "Team", directUserId: nil, encrypted: false)]])
        let api = FakeAPI(event: message(), memberName: "Carol")

        let resolution = await PushContentResolver(store: store, api: api, now: { Date(timeIntervalSince1970: 1_000) }).resolve(payload())

        XCTAssertEqual(resolution, .rendered(RenderedNotification(title: "Team", subtitle: "Carol", body: "hello"), sound: true))
        XCTAssertFalse(api.accounts.isEmpty)
    }

    func testFallbackUsesTheStoredRoomNameBeforeAnyFetch() {
        let store = FakeStore(accounts: ["@alice:hs": alice], rooms: ["@alice:hs": ["!r:hs": HandoffRoom(name: "Team", directUserId: nil)]])

        XCTAssertEqual(
            PushContentResolver(store: store, api: FakeAPI()).fallback(for: payload()),
            RenderedNotification(title: "Team", subtitle: "", body: "New message")
        )
    }

    func testTimeoutSpendsTheOneBudgetForLaterReads() async {
        let api = FakeAPI(event: nil)
        api.eventDelay = 200_000_000
        let resolver = PushContentResolver(store: FakeStore(accounts: ["@alice:hs": alice]), api: api, budget: 0.05)

        let resolution = await resolver.resolve(payload())

        XCTAssertEqual(resolution, .rendered(RenderedNotification(title: "Trinity Chat", subtitle: "", body: "New message"), sound: true))
        XCTAssertEqual(api.roomNameDeadlines.count, 1)
        XCTAssertLessThan(api.roomNameDeadlines[0].timeIntervalSinceNow, 0)
    }

    func testRoomMissingFromTheStoreTakesItsNameFromStateOrFallsBack() async {
        let store = FakeStore(accounts: ["@alice:hs": alice])

        let named = await PushContentResolver(store: store, api: FakeAPI(event: message(), roomName: "Lobby")).resolve(payload())
        let unnamed = await PushContentResolver(store: store, api: FakeAPI(event: message())).resolve(payload())

        XCTAssertEqual(named, .rendered(RenderedNotification(title: "Lobby", subtitle: "@carol:hs", body: "New message"), sound: true))
        XCTAssertEqual(unnamed, .rendered(RenderedNotification(title: "Trinity Chat", subtitle: "@carol:hs", body: "New message"), sound: true))
    }

    func testDirectMessageHasNoSubtitle() async {
        let store = FakeStore(accounts: ["@alice:hs": alice], rooms: ["@alice:hs": ["!r:hs": HandoffRoom(name: "Bob", directUserId: "@bob:hs", encrypted: false)]])
        let api = FakeAPI(event: message(sender: "@bob:hs", body: "hi"), memberName: "Bob")

        let resolution = await PushContentResolver(store: store, api: api).resolve(payload())

        XCTAssertEqual(resolution, .rendered(RenderedNotification(title: "Bob", subtitle: "", body: "hi"), sound: true))
    }

    func testAMessageInADirectChatFromSomeoneElseIsNotShownAsTheContacts() async {
        let store = FakeStore(accounts: ["@alice:hs": alice], rooms: ["@alice:hs": ["!r:hs": HandoffRoom(name: "Bob", directUserId: "@bob:hs", encrypted: false)]])
        let api = FakeAPI(event: message(sender: "@bob2:hs", body: "hi"), memberName: "Bob")

        let resolution = await PushContentResolver(store: store, api: api).resolve(payload())

        XCTAssertEqual(resolution, .rendered(RenderedNotification(title: "Bob", subtitle: "@bob2:hs", body: "hi"), sound: true))
    }

    func testEncryptedEventShowsRoomAndSender() async {
        let store = FakeStore(accounts: ["@alice:hs": alice], rooms: ["@alice:hs": ["!r:hs": HandoffRoom(name: "Secret", directUserId: nil)]])
        let encrypted: [String: Any] = ["type": "m.room.encrypted", "sender": "@carol:hs", "content": [String: Any]()]

        let resolution = await PushContentResolver(store: store, api: FakeAPI(event: encrypted, memberName: "Carol")).resolve(payload())

        XCTAssertEqual(resolution, .rendered(RenderedNotification(title: "Secret", subtitle: "Carol", body: "Encrypted message"), sound: true))
    }

    private func resolveEncrypted(
        _ decryptor: PushDecryptor?, onNative: Bool = true, mode: NotificationTextMode = .show,
        event: [String: Any]? = nil, memberName: String? = "Carol",
        pending: PendingToDevice? = nil, budget: TimeInterval = 5, api made: ((FakeAPI) -> Void)? = nil
    ) async -> RenderedNotification? {
        let account = HandoffAccount(
            homeserverUrl: "https://a.example", accessToken: "token-a", sound: true,
            cryptoDeviceId: onNative ? "DEVICE" : nil)
        let store = FakeStore(
            accounts: ["@alice:hs": account], rooms: ["@alice:hs": ["!r:hs": HandoffRoom(name: "Team", directUserId: nil)]],
            text: mode)
        let encrypted: [String: Any] = ["type": "m.room.encrypted", "sender": "@carol:hs", "content": [String: Any]()]
        let api = FakeAPI(event: event ?? encrypted, memberName: memberName)
        api.pending = pending
        made?(api)
        let resolver = PushContentResolver(store: store, api: api, decryptor: decryptor, budget: budget)
        guard case let .rendered(shown, _) = await resolver.resolve(payload()) else { return nil }
        return shown
    }

    private func resolveDecrypted(_ type: String) async -> PushResolution {
        let account = HandoffAccount(
            homeserverUrl: "https://a.example", accessToken: "token-a", sound: true, cryptoDeviceId: "DEVICE")
        let store = FakeStore(
            accounts: ["@alice:hs": account], rooms: ["@alice:hs": ["!r:hs": HandoffRoom(name: "Team", directUserId: nil)]])
        let encrypted: [String: Any] = ["type": "m.room.encrypted", "sender": "@carol:hs", "content": [String: Any]()]
        let api = FakeAPI(event: encrypted, memberName: "Carol")
        let decryptor = FakeDecryptor(["type": type, "sender": "@carol:hs", "content": ["m.relates_to": ["rel_type": "m.reference"]]])
        return await PushContentResolver(store: store, api: api, decryptor: decryptor).resolve(payload())
    }

    func testADecryptedPositionOrPollVoteIsSilent() async {
        for type in ["org.matrix.msc3672.beacon", "m.beacon", "org.matrix.msc3381.poll.response", "m.poll.response"] {
            let resolution = await resolveDecrypted(type)
            XCTAssertEqual(resolution, .silent, type)
        }
    }

    func testADecryptedCallRingStillNotifies() async {
        let resolution = await resolveDecrypted("org.matrix.msc4075.rtc.notification")
        guard case .rendered = resolution else { return XCTFail("a ring must notify, got \(resolution)") }
    }

    func testAnUnencryptedPositionIsSilent() async {
        let account = HandoffAccount(homeserverUrl: "https://a.example", accessToken: "token-a", sound: true)
        let api = FakeAPI(event: ["type": "m.beacon", "sender": "@carol:hs", "content": [String: Any]()])
        let resolution = await PushContentResolver(store: FakeStore(accounts: ["@alice:hs": account]), api: api)
            .resolve(payload())
        XCTAssertEqual(resolution, .silent)
    }

    func testAnEncryptedEventTheDeviceCanReadShowsItsText() async {
        let decryptor = FakeDecryptor(message(body: "see you at 8"))
        var api: FakeAPI?

        let shown = await resolveEncrypted(decryptor, pending: roomKey) { api = $0 }

        XCTAssertEqual(shown, RenderedNotification(title: "Team", subtitle: "Carol", body: "see you at 8"))
        XCTAssertEqual(api?.syncs, 0)
        XCTAssertEqual(decryptor.asked, [["@alice:hs", "DEVICE", "!r:hs", "m.room.encrypted"]])
    }

    func testTheSenderShownIsTheOuterEventsNotThePayloads() async {
        let decryptor = FakeDecryptor(message(sender: "@mallory:hs", body: "hi"))

        let shown = await resolveEncrypted(decryptor, memberName: nil)

        XCTAssertEqual(shown, RenderedNotification(title: "Team", subtitle: "@carol:hs", body: "hi"))
    }

    func testAnEventTheDeviceCannotReadStaysEncryptedMessage() async {
        let missing = await resolveEncrypted(FakeDecryptor(reading: PushReading(event: nil, missingKey: true)))
        let unreadable = await resolveEncrypted(FakeDecryptor(reading: PushReading(event: "not JSON")))
        let without = await resolveEncrypted(nil)

        XCTAssertEqual(missing?.body, "Encrypted message")
        XCTAssertEqual(unreadable?.body, "Encrypted message")
        XCTAssertEqual(without?.body, "Encrypted message")
    }

    private let roomKey = PendingToDevice(events: #"[{"type":"m.room.encrypted"}]"#, oneTimeKeyCounts: "{}")

    private func lackingTheKeyOnce() -> FakeDecryptor {
        let text = String(decoding: try! JSONSerialization.data(withJSONObject: message(body: "late key")), as: UTF8.self)
        return FakeDecryptor(readings: [PushReading(event: nil, missingKey: true), PushReading(event: text)])
    }

    func testAMissingKeyIsFetchedFromThePendingToDeviceMessagesOnce() async {
        let decryptor = lackingTheKeyOnce()
        var api: FakeAPI?

        let shown = await resolveEncrypted(decryptor, pending: roomKey) { api = $0 }

        XCTAssertEqual(shown?.body, "late key")
        XCTAssertEqual(api?.syncs, 1)
        XCTAssertEqual(decryptor.received, [roomKey])
        XCTAssertEqual(decryptor.asked.count, 2)
    }

    func testAKeyThatDidNotComeLeavesEncryptedMessageWithoutASecondRead() async {
        let nothingPending = PendingToDevice(events: "[]", oneTimeKeyCounts: "{}")
        let cases: [(PendingToDevice?, Bool)] = [(nil, true), (nothingPending, true), (roomKey, false)]
        for (pending, takes) in cases {
            let decryptor = lackingTheKeyOnce()
            decryptor.takes = takes

            let shown = await resolveEncrypted(decryptor, pending: pending)

            XCTAssertEqual(shown?.body, "Encrypted message")
            XCTAssertEqual(decryptor.asked.count, 1)
            XCTAssertEqual(decryptor.received, pending == roomKey ? [roomKey] : [])
        }
    }

    func testNoSyncForAnEventThatFailedForAnotherReasonOrWithTooLittleTimeLeft() async {
        var unreadable: FakeAPI?
        _ = await resolveEncrypted(FakeDecryptor(reading: PushReading(event: nil)), pending: roomKey) { unreadable = $0 }
        XCTAssertEqual(unreadable?.syncs, 0)

        var late: FakeAPI?
        let decryptor = lackingTheKeyOnce()
        let shown = await resolveEncrypted(
            decryptor, pending: roomKey, budget: PushContentResolver.catchUpFloor - 1
        ) { late = $0 }
        XCTAssertEqual(shown?.body, "Encrypted message")
        XCTAssertEqual(late?.syncs, 0)
        XCTAssertTrue(decryptor.received.isEmpty)
    }

    func testAnAccountWithoutACryptoDeviceIsNotDecrypted() async {
        let decryptor = FakeDecryptor(message())

        let shown = await resolveEncrypted(decryptor, onNative: false)

        XCTAssertEqual(shown?.body, "Encrypted message")
        XCTAssertTrue(decryptor.asked.isEmpty)
    }

    func testAlwaysHideDecryptsNothing() async {
        let decryptor = FakeDecryptor(message())

        var api: FakeAPI?

        _ = await resolveEncrypted(decryptor, mode: .alwaysHide, pending: roomKey) { api = $0 }

        XCTAssertTrue(decryptor.asked.isEmpty)
        XCTAssertEqual(api?.syncs, 0)
    }

    func testClearTextInAnEncryptedRoomIsStillHidden() async {
        let decryptor = FakeDecryptor(message())

        let shown = await resolveEncrypted(decryptor, event: message())

        XCTAssertEqual(shown?.body, "New message")
        XCTAssertTrue(decryptor.asked.isEmpty)
    }

    func testUsesTheTaggedAccountsCredentialsAndSound() async {
        let api = FakeAPI(event: message(), memberName: "Carol")
        let store = FakeStore(
            accounts: ["@alice:hs": alice, "@bob:hs": bob],
            rooms: [
                "@alice:hs": ["!r:hs": HandoffRoom(name: "Alice's room", directUserId: nil, encrypted: false)],
                "@bob:hs": ["!r:hs": HandoffRoom(name: "Bob's room", directUserId: nil, encrypted: false)],
            ]
        )

        let resolution = await PushContentResolver(store: store, api: api).resolve(payload(user: "@bob:hs"))

        XCTAssertFalse(api.accounts.isEmpty)
        XCTAssertTrue(api.accounts.allSatisfy { $0 == bob })
        XCTAssertEqual(resolution, .rendered(RenderedNotification(title: "Bob's room", subtitle: "Carol", body: "hello"), sound: false))
    }

    // MARK: Tokens

    private let team = ["@alice:hs": ["!r:hs": HandoffRoom(name: "Team", directUserId: nil, encrypted: false)]]
    private let longPast = Date(timeIntervalSince1970: 1_000)

    private func entry(token: String = "old", expired: Bool) -> HandoffAccount {
        HandoffAccount(
            homeserverUrl: "https://a.example", accessToken: token, sound: true,
            accessTokenExpiresAt: expired ? longPast : nil)
    }

    private func body(_ resolution: PushResolution) -> String? {
        if case .rendered(let rendered, _) = resolution { return rendered.body }
        return nil
    }

    private func refreshAnswer(_ name: String?) throws -> TokenRefreshResult {
        let renewed = tokenRecord(accessToken: "new")
        switch name {
        case nil: return .gone // A row with no refresh must never ask for one.
        case "rotated": return .rotated(renewed, unsaved: false)
        case "unsaved": return .rotated(renewed, unsaved: true)
        case "current": return .current(renewed)
        case "busy": return .busy
        case "transient": return .transient
        case "unavailable": return .unavailable
        case "refused": return .refused
        case "gone": return .gone
        default: throw CocoaError(.coderInvalidValue)
        }
    }

    private func eventRead(_ name: String) throws -> PushEventRead {
        switch name {
        case "ok": return .event(message(sender: "@alice:hs"))
        case "unauthorized": return .unauthorized
        case "failed": return .failed
        default: throw CocoaError(.coderInvalidValue)
        }
    }

    /// The `tokenFlows` of native/push-render/push-render-cases.json, which the Android suite runs too.
    func testEverySharedTokenFlow() async throws {
        let fixture = try XCTUnwrap(PushRenderRulesTests.sharedFixture())
        let document = try XCTUnwrap(
            JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        let flows = try XCTUnwrap(document["tokenFlows"] as? [[String: Any]])
        XCTAssertEqual(flows.count, 19)
        for row in flows {
            let name = try XCTUnwrap(row["name"] as? String)
            let refresh = row["refresh"] as? String
            let reads = try [row["firstFetch"], row["secondFetch"]].compactMap { $0 as? String }.map(eventRead)
            let answer = try refreshAnswer(refresh)
            let api = FakeAPI(eventReads: reads, memberName: "Alice")
            let tokens = FakeTokens(answer: answer)
            let store = FakeStore(
                accounts: ["@alice:hs": entry(expired: try XCTUnwrap(row["tokenExpired"] as? Bool))], rooms: team)

            let resolution = await PushContentResolver(store: store, api: api, tokens: tokens).resolve(payload())

            guard case .rendered(let rendered, let sound) = resolution else {
                XCTFail("\(name): \(resolution)")
                continue
            }
            XCTAssertEqual(rendered.body, row["body"] as? String, name)
            XCTAssertEqual(rendered.title, "Team", name)
            XCTAssertTrue(sound, name)
            XCTAssertEqual(api.eventCalls, row["fetches"] as? Int, name)
            XCTAssertEqual(tokens.calls, refresh == nil ? 0 : 1, name)
            XCTAssertEqual(tokens.tokensSeen, refresh == nil ? [] : ["old"], name)
            switch answer {
            case .current, .rotated:
                XCTAssertEqual(api.accounts.last?.accessToken, "new", name)
            default:
                XCTAssertTrue(api.accounts.allSatisfy { $0.accessToken == "old" }, name)
            }
        }
    }

    /// The third read would succeed: only the one-retry rule keeps it from being made.
    func testASecond401MakesNoSecondRefreshOrThirdFetch() async {
        let store = FakeStore(accounts: ["@alice:hs": entry(expired: false)], rooms: team)
        let api = FakeAPI(eventReads: [.unauthorized, .unauthorized, .event(message())], memberName: "Carol")
        let tokens = FakeTokens(answer: .rotated(tokenRecord(accessToken: "new"), unsaved: false))

        let resolution = await PushContentResolver(store: store, api: api, tokens: tokens).resolve(payload())

        XCTAssertEqual(body(resolution), "New message")
        XCTAssertEqual(tokens.calls, 1)
        XCTAssertEqual(api.eventCalls, 2)
    }

    func testASecond401ReadsNoRoomStateWithTheRejectedToken() async {
        let afterA401 = FakeAPI(eventReads: [.unauthorized, .unauthorized])
        let afterExpiry = FakeAPI(eventReads: [.unauthorized])
        let tokens = FakeTokens(answer: .rotated(tokenRecord(accessToken: "new"), unsaved: false))
        let valid = FakeStore(accounts: ["@alice:hs": entry(expired: false)])
        let expired = FakeStore(accounts: ["@alice:hs": entry(expired: true)])

        let first = await PushContentResolver(store: valid, api: afterA401, tokens: tokens).resolve(payload())
        let second = await PushContentResolver(store: expired, api: afterExpiry, tokens: tokens).resolve(payload())

        let shown = RenderedNotification(title: "Trinity Chat", subtitle: "", body: "New message")
        XCTAssertEqual(first, .rendered(shown, sound: true))
        XCTAssertEqual(second, .rendered(shown, sound: true))
        XCTAssertEqual(afterA401.accounts.map(\.accessToken), ["old", "new"])
        XCTAssertEqual(afterExpiry.accounts.map(\.accessToken), ["new"])
        XCTAssertTrue(afterA401.roomNameDeadlines.isEmpty)
        XCTAssertTrue(afterExpiry.roomNameDeadlines.isEmpty)
    }

    func testAlwaysHideSpendsNoRefreshToken() async {
        let expired = FakeStore(accounts: ["@alice:hs": entry(expired: true)], rooms: team, text: .alwaysHide)
        let valid = FakeStore(accounts: ["@alice:hs": entry(expired: false)], rooms: team, text: .alwaysHide)
        let tokens = FakeTokens(answer: .rotated(tokenRecord(accessToken: "new"), unsaved: false))
        let oneRead = FakeAPI(eventReads: [.unauthorized])

        _ = await PushContentResolver(store: expired, api: FakeAPI(), tokens: tokens).resolve(payload())
        _ = await PushContentResolver(store: valid, api: oneRead, tokens: tokens).resolve(payload())

        XCTAssertEqual(tokens.calls, 0)
        XCTAssertEqual(oneRead.eventCalls, 1)
    }

    func testATokenlessEntryShowsTheOpenTrinityTextWithoutAFetch() async {
        let tokenless = HandoffAccount(homeserverUrl: "https://a.example", accessToken: "", sound: true)
            .overlaid(by: .absent)
        let store = FakeStore(accounts: ["@alice:hs": tokenless], rooms: team)
        let api = FakeAPI(event: message())
        let client = FakeClient()
        let refresher = TokenRefresher(vault: FakeVault(nil), lease: FakeLease(), client: client)

        let resolver = PushContentResolver(store: store, api: api, tokens: refresher)
        let resolution = await resolver.resolve(payload())

        XCTAssertEqual(body(resolution), "Open Trinity Chat to read this message")
        XCTAssertEqual(resolver.fallback(for: payload())?.body, "Open Trinity Chat to read this message")
        XCTAssertEqual(api.eventCalls, 0)
        XCTAssertTrue(client.grants.isEmpty)
    }

    func testAVaultRecordWithNoHandoffEntryIsNotRefreshed() async {
        let vault = FakeVault(tokenRecord(expiresAt: longPast))
        let client = FakeClient()
        let api = FakeAPI(event: message())
        let refresher = TokenRefresher(vault: vault, lease: FakeLease(), client: client)
        let store = FakeStore(accounts: [:])

        let resolution = await PushContentResolver(store: store, api: api, tokens: refresher).resolve(payload())

        XCTAssertEqual(resolution, .unchanged)
        XCTAssertNil(PushRender(
            userInfo: ["trinity_user_id": "tag-@alice:hs", "room_id": "!r:hs", "event_id": "$e"],
            store: store, api: api, tokens: refresher))
        XCTAssertTrue(client.grants.isEmpty)
        XCTAssertEqual(vault.stored?.accessToken, "a0")
        XCTAssertTrue(api.accounts.isEmpty)
    }

    func testABurstSharesOneRotation() async throws {
        let container = FileManager.default.temporaryDirectory.appendingPathComponent("burst-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: container) }
        let client = FakeClient()
        client.onGrant = { try? await Task.sleep(for: .milliseconds(100)) }
        let refresher = TokenRefresher(
            vault: FakeVault(tokenRecord(expiresAt: longPast)), lease: AppGroupTokenLease(containerURL: container),
            client: client)
        let store = FakeStore(accounts: ["@alice:hs": entry(token: "a0", expired: true)], rooms: team)
        let api = FakeAPI(event: message(), memberName: "Carol")
        let resolver = PushContentResolver(store: store, api: api, tokens: refresher)

        async let first = resolver.resolve(payload())
        async let second = resolver.resolve(payload())
        let answers = await [first, second]

        XCTAssertEqual(client.grants.count, 1)
        XCTAssertEqual(answers.map(body), ["hello", "hello"])
        XCTAssertEqual(api.eventCalls, 2)
        XCTAssertTrue(api.accounts.allSatisfy { $0.accessToken == "a1" })
    }

    func testAnExpiredEntryShowsTheFallbackWhenRefreshIsGone() async {
        let store = FakeStore(accounts: ["@alice:hs": entry(expired: true)], rooms: team)
        let api = FakeAPI(event: message())
        let tokens = FakeTokens(answer: .gone)

        let resolution = await PushContentResolver(store: store, api: api, tokens: tokens).resolve(payload())

        XCTAssertEqual(
            resolution,
            .rendered(RenderedNotification(title: "Team", subtitle: "", body: "Open Trinity Chat to read this message"), sound: true))
        XCTAssertTrue(api.accounts.isEmpty)
    }

    func testTheRefreshGetsEightSeconds() async {
        let store = FakeStore(accounts: ["@alice:hs": entry(expired: true)], rooms: team)
        let tokens = FakeTokens(answer: .gone)

        _ = await PushContentResolver(store: store, api: FakeAPI(), tokens: tokens).resolve(payload())

        XCTAssertEqual(tokens.lastBudget, 8)
    }

    /// A refresh's budget ends 13 s after the push arrived, so its grant, grace and retake are over
    /// by 17 s and the read after it by 22 s, whatever ran before it.
    func testALateRefreshGetsOnlyWhatIsLeftOfThePush() async {
        let store = FakeStore(accounts: ["@alice:hs": entry(expired: false)], rooms: team)
        let arrived = Date(timeIntervalSince1970: 1_700_000_000)
        for (elapsed, budget) in [(5.0, 8.0), (7.0, 6.0), (11.0, 2.0), (20.0, 0.0)] {
            let clock = MovableClock(arrived)
            let tokens = FakeTokens(answer: .gone)
            let resolver = PushContentResolver(
                store: store, api: FakeAPI(eventReads: [.unauthorized]), tokens: tokens, now: { clock.now })
            clock.now = arrived + elapsed

            _ = await resolver.resolve(payload())

            XCTAssertEqual(tokens.lastBudget, budget, "after \(elapsed) s")
        }
    }

    func testNoRefreshWithNoTokensDependency() async {
        let expired = FakeStore(accounts: ["@alice:hs": entry(expired: true)], rooms: team)
        let rejected = FakeStore(accounts: ["@alice:hs": entry(expired: false)], rooms: team)
        let unusedAPI = FakeAPI(event: message())
        let oneRead = FakeAPI(eventReads: [.unauthorized])

        let shown = await PushContentResolver(store: expired, api: unusedAPI).resolve(payload())
        let afterA401 = await PushContentResolver(store: rejected, api: oneRead).resolve(payload())

        XCTAssertEqual(body(shown), "Open Trinity Chat to read this message")
        XCTAssertEqual(unusedAPI.eventCalls, 0)
        XCTAssertEqual(body(afterA401), "New message")
        XCTAssertEqual(oneRead.eventCalls, 1)
    }

    func testTheFetchAfterARefreshGetsItsOwnDeadline() async throws {
        let store = FakeStore(accounts: ["@alice:hs": entry(expired: false)], rooms: [:])
        let api = FakeAPI(eventReads: [.unauthorized, .event(message())], memberName: "Carol")
        let tokens = FakeTokens(answer: .current(tokenRecord(accessToken: "new")), delay: .milliseconds(200))

        _ = await PushContentResolver(store: store, api: api, tokens: tokens, budget: 0.1).resolve(payload())

        XCTAssertEqual(api.eventDeadlines.count, 2)
        XCTAssertGreaterThan(api.eventDeadlines[1].timeIntervalSince(api.eventDeadlines[0]), 0.15)
        XCTAssertEqual(api.roomNameDeadlines, [api.eventDeadlines[1]])
        XCTAssertEqual(api.memberDeadlines, [api.eventDeadlines[1]])
    }

    func testEveryReadAfterARefreshUsesTheNewToken() async throws {
        let store = FakeStore(accounts: ["@alice:hs": entry(expired: false)], rooms: [:])
        let api = FakeAPI(eventReads: [.unauthorized, .event(message())], memberName: "Carol")
        let tokens = FakeTokens(answer: .rotated(tokenRecord(accessToken: "new"), unsaved: false))

        _ = await PushContentResolver(store: store, api: api, tokens: tokens).resolve(payload())

        XCTAssertEqual(api.accounts.map(\.accessToken), ["old", "new", "new", "new"])
    }

    func testPayloadNeedsAccountRoomAndEvent() {
        let store = FakeStore(accounts: ["@a:hs": alice])
        let complete = ["trinity_user_id": "tag-@a:hs", "room_id": "!r:hs", "event_id": "$e"]
        XCTAssertEqual(PushPayload(userInfo: complete, store: store)?.accountId, "@a:hs")
        XCTAssertNil(PushPayload(userInfo: complete, store: nil))
        XCTAssertNil(PushPayload(userInfo: ["room_id": "!r:hs", "event_id": "$e"], store: store))
        XCTAssertNil(PushPayload(
            userInfo: ["trinity_user_id": "tag-@a:hs", "room_id": "!r:hs", "unread": "0"], store: store))
    }

    func testAPushThatNamesAnAccountByItsUserIdBelongsToNoAccount() {
        let store = FakeStore(accounts: ["@a:hs": alice])
        XCTAssertNil(PushPayload(
            userInfo: ["trinity_user_id": "@a:hs", "room_id": "!r:hs", "event_id": "$e"], store: store))
    }
}

final class PushRenderTests: XCTestCase {
    private let bob = HandoffAccount(homeserverUrl: "https://b.example", accessToken: "token-b", sound: false)

    private func userInfo(user: String = "@bob:hs") -> [AnyHashable: Any] {
        [
            "aps": ["alert": ["title": "Trinity", "body": "New message"], "mutable-content": 1],
            "trinity_user_id": "tag-" + user,
            "room_id": "!r:hs",
            "event_id": "$e",
        ]
    }

    func testStartsFromTheRoomFallbackAndResolvesToTheMessage() async throws {
        let store = FakeStore(accounts: ["@bob:hs": bob], rooms: ["@bob:hs": ["!r:hs": HandoffRoom(name: "Team", directUserId: nil, encrypted: false)]])
        let api = FakeAPI(event: ["type": "m.room.message", "sender": "@carol:hs", "content": ["msgtype": "m.text", "body": "hello"]], memberName: "Carol")

        let render = try XCTUnwrap(PushRender(userInfo: userInfo(), store: store, api: api))
        let resolved = await render.resolve()

        XCTAssertEqual(
            render.fallback,
            PushNotificationContent(title: "Team", subtitle: "", body: "New message", threadIdentifier: "!r:hs", sound: false)
        )
        XCTAssertEqual(
            resolved,
            PushNotificationContent(title: "Team", subtitle: "Carol", body: "hello", threadIdentifier: "!r:hs", sound: false)
        )
    }

    func testStartsAndEndsWithTheOpenTrinityTextWhenTheStoredTokenHasExpired() async throws {
        let expired = HandoffAccount(
            homeserverUrl: "https://b.example",
            accessToken: "token-b",
            sound: false,
            accessTokenExpiresAt: Date(timeIntervalSince1970: 0)
        )
        let store = FakeStore(accounts: ["@bob:hs": expired], rooms: ["@bob:hs": ["!r:hs": HandoffRoom(name: "Team", directUserId: nil)]])
        let api = FakeAPI(event: ["type": "m.room.message", "sender": "@carol:hs", "content": ["msgtype": "m.text", "body": "hello"]], memberName: "Carol")
        let expected = PushNotificationContent(
            title: "Team",
            subtitle: "",
            body: "Open Trinity Chat to read this message",
            threadIdentifier: "!r:hs",
            sound: false
        )

        let render = try XCTUnwrap(PushRender(userInfo: userInfo(), store: store, api: api))
        let resolved = await render.resolve()

        XCTAssertEqual(render.fallback, expected)
        XCTAssertEqual(resolved, expected)
        XCTAssertTrue(api.accounts.isEmpty)
    }

    func testResolvesThroughItsTokensAndStartsFromTheOpenTrinityText() async throws {
        let expired = HandoffAccount(
            homeserverUrl: "https://b.example", accessToken: "old", sound: false,
            accessTokenExpiresAt: Date(timeIntervalSince1970: 0))
        let store = FakeStore(accounts: ["@bob:hs": expired], rooms: ["@bob:hs": ["!r:hs": HandoffRoom(name: "Team", directUserId: nil, encrypted: false)]])
        let api = FakeAPI(event: ["type": "m.room.message", "sender": "@carol:hs", "content": ["msgtype": "m.text", "body": "hello"]], memberName: "Carol")
        let tokens = FakeTokens(answer: .rotated(tokenRecord(accessToken: "new"), unsaved: false))

        let render = try XCTUnwrap(PushRender(userInfo: userInfo(), store: store, api: api, tokens: tokens))
        let resolved = await render.resolve()

        XCTAssertEqual(render.fallback.body, "Open Trinity Chat to read this message")
        XCTAssertEqual(resolved.body, "hello")
        XCTAssertEqual(tokens.calls, 1)
    }

    func testResolvesAnEncryptedEventThroughItsDecryptor() async throws {
        let onNative = HandoffAccount(
            homeserverUrl: "https://b.example", accessToken: "token-b", sound: false, cryptoDeviceId: "DEVICE")
        let store = FakeStore(accounts: ["@bob:hs": onNative], rooms: ["@bob:hs": ["!r:hs": HandoffRoom(name: "Team", directUserId: nil)]])
        let api = FakeAPI(event: ["type": "m.room.encrypted", "sender": "@carol:hs", "content": [String: Any]()], memberName: "Carol")
        let decryptor = FakeDecryptor(["type": "m.room.message", "content": ["msgtype": "m.text", "body": "hello"]])

        let render = try XCTUnwrap(PushRender(userInfo: userInfo(), store: store, api: api, decryptor: decryptor))
        let resolved = await render.resolve()

        XCTAssertEqual(render.fallback.body, "New message")
        XCTAssertEqual(resolved.body, "hello")
    }

    func testLeavesOtherPushesAndUnknownAccountsToTheGatewaysAlert() {
        let store = FakeStore(accounts: ["@bob:hs": bob])
        var badgeOnly = userInfo()
        badgeOnly["event_id"] = nil

        XCTAssertNil(PushRender(userInfo: userInfo(user: "@alice:hs"), store: store, api: FakeAPI()))
        XCTAssertNil(PushRender(userInfo: badgeOnly, store: store, api: FakeAPI()))
        XCTAssertNil(PushRender(userInfo: userInfo(), store: nil, api: FakeAPI()))
    }
}
