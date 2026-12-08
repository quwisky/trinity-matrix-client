import Foundation
@testable import TrinityPush

let startOfTest = Date(timeIntervalSince1970: 1_000_000)

/// The contract's `R0`, with any field replaced.
func tokenRecord(
    accessToken: String = "a0", refreshToken: String? = "r0", expiresAt: Date? = startOfTest.addingTimeInterval(300),
    tokenEndpoint: String? = "https://op.example/token", revocationEndpoint: String? = "https://op.example/revoke",
    clientId: String? = "c", deviceId: String? = "D", lineage: String = "L", state: TokenState = .active
) -> TokenRecord {
    TokenRecord(
        accessToken: accessToken, refreshToken: refreshToken, expiresAt: expiresAt, tokenEndpoint: tokenEndpoint,
        revocationEndpoint: revocationEndpoint, clientId: clientId, deviceId: deviceId, lineage: lineage, state: state)
}

final class FakeVault: TokenVault, @unchecked Sendable {
    private struct State {
        var stored: TokenRecord?
        var unavailable = false
        var failedUpdates = 0
        var writes = 0
        var removeBeforeUpdate = false
        var writesFail = false
        var listed: [String]? = []
        var removalsFailing: Set<String> = []
        var removed: [String] = []
    }

    private let state: LockedState<State>

    init(_ stored: TokenRecord? = tokenRecord()) {
        state = LockedState(State(stored: stored))
    }

    var stored: TokenRecord? {
        get { state.withLock { $0.stored } }
        set { state.withLock { $0.stored = newValue } }
    }
    var unavailable: Bool {
        get { state.withLock { $0.unavailable } }
        set { state.withLock { $0.unavailable = newValue } }
    }
    var failedUpdates: Int {
        get { state.withLock { $0.failedUpdates } }
        set { state.withLock { $0.failedUpdates = newValue } }
    }
    var removeBeforeUpdate: Bool {
        get { state.withLock { $0.removeBeforeUpdate } }
        set { state.withLock { $0.removeBeforeUpdate = newValue } }
    }
    var writesFail: Bool {
        get { state.withLock { $0.writesFail } }
        set { state.withLock { $0.writesFail = newValue } }
    }
    var writes: Int { state.withLock { $0.writes } }
    var listed: [String]? {
        get { state.withLock { $0.listed } }
        set { state.withLock { $0.listed = newValue } }
    }
    var removalsFailing: Set<String> {
        get { state.withLock { $0.removalsFailing } }
        set { state.withLock { $0.removalsFailing = newValue } }
    }
    var removed: [String] { state.withLock { $0.removed } }

    func accounts() -> [String]? { listed }

    func read(_ userId: String) -> TokenVaultRead {
        state.withLock { state in
            if state.unavailable { return .unavailable }
            return state.stored.map { .record($0) } ?? .absent
        }
    }

    func write(_ record: TokenRecord, for userId: String) -> Bool {
        state.withLock { state in
            if state.writesFail { return false }
            state.stored = record
            state.writes += 1
            return true
        }
    }

    func update(_ record: TokenRecord, for userId: String) -> TokenVaultWrite {
        state.withLock { state in
            if state.failedUpdates > 0 {
                state.failedUpdates -= 1
                return .failed
            }
            if state.removeBeforeUpdate { state.stored = nil }
            guard state.stored != nil else { return .absent }
            state.stored = record
            return .written
        }
    }

    func remove(_ userId: String) -> Bool {
        state.withLock { state in
            if state.removalsFailing.contains(userId) { return false }
            state.removed.append(userId)
            state.stored = nil
            return true
        }
    }

    func removeAll() -> Bool { remove("") }
}

final class FakeLease: TokenLease, @unchecked Sendable {
    private struct State {
        var answer: LeaseAnswer = .taken
        var lapsed = false
        var onTake: @Sendable () -> Void = {}
        var waits: [TimeInterval] = []
        var lifetimes: [TimeInterval] = []
        var released: [String] = []
        var discarded: [String] = []
        var discardedAll = 0
    }

    enum LeaseAnswer {
        case taken, busy, unavailable
    }

    private let state = LockedState(State())

    var answer: LeaseAnswer {
        get { state.withLock { $0.answer } }
        set { state.withLock { $0.answer = newValue } }
    }
    var lapsed: Bool {
        get { state.withLock { $0.lapsed } }
        set { state.withLock { $0.lapsed = newValue } }
    }
    var onTake: @Sendable () -> Void {
        get { state.withLock { $0.onTake } }
        set { state.withLock { $0.onTake = newValue } }
    }
    var waits: [TimeInterval] { state.withLock { $0.waits } }
    var lifetimes: [TimeInterval] { state.withLock { $0.lifetimes } }
    var released: [String] { state.withLock { $0.released } }
    var discarded: [String] { state.withLock { $0.discarded } }
    var discardedAll: Int { state.withLock { $0.discardedAll } }

    func take(_ account: String, lifetime: TimeInterval, wait: TimeInterval) async -> LeaseTake {
        let hook = state.withLock { state -> @Sendable () -> Void in
            state.waits.append(wait)
            state.lifetimes.append(lifetime)
            return state.onTake
        }
        hook()
        return state.withLock { state in
            switch state.answer {
            case .taken: .taken(LeaseTicket(account: account, owner: "ticket\(state.waits.count)"))
            case .busy: .busy
            case .unavailable: .unavailable
            }
        }
    }

    func holds(_ ticket: LeaseTicket) -> Bool { !lapsed }

    func release(_ ticket: LeaseTicket) {
        state.withLock { $0.released.append(ticket.owner) }
    }

    func discard(_ ticket: LeaseTicket) {
        state.withLock { $0.discarded.append(ticket.owner) }
    }

    func discardAll() {
        state.withLock { $0.discardedAll += 1 }
    }
}

final class FakeClient: TokenGrantClient, @unchecked Sendable {
    private struct State {
        var answer = TokenGrantAnswer.tokens(accessToken: "a1", refreshToken: "r1", expiresIn: 300)
        var revokeAnswer = true
        var onGrant: @Sendable () async -> Void = {}
        var onRevoke: @Sendable () -> Void = {}
        var grants: [TokenRecord] = []
        var grantDeadlines: [Date] = []
        var revokes: [TokenRecord] = []
        var revokeDeadlines: [Date] = []
    }

    private let state = LockedState(State())

    var answer: TokenGrantAnswer {
        get { state.withLock { $0.answer } }
        set { state.withLock { $0.answer = newValue } }
    }
    var revokeAnswer: Bool {
        get { state.withLock { $0.revokeAnswer } }
        set { state.withLock { $0.revokeAnswer = newValue } }
    }
    var onGrant: @Sendable () async -> Void {
        get { state.withLock { $0.onGrant } }
        set { state.withLock { $0.onGrant = newValue } }
    }
    var onRevoke: @Sendable () -> Void {
        get { state.withLock { $0.onRevoke } }
        set { state.withLock { $0.onRevoke = newValue } }
    }
    var grants: [TokenRecord] { state.withLock { $0.grants } }
    var grantDeadlines: [Date] { state.withLock { $0.grantDeadlines } }
    var revokes: [TokenRecord] { state.withLock { $0.revokes } }
    var revokeDeadlines: [Date] { state.withLock { $0.revokeDeadlines } }

    func grant(_ record: TokenRecord, deadline: Date) async -> TokenGrantAnswer {
        let hook = state.withLock { state -> @Sendable () async -> Void in
            state.grants.append(record)
            state.grantDeadlines.append(deadline)
            return state.onGrant
        }
        await hook()
        return answer
    }

    func revoke(_ record: TokenRecord, deadline: Date) async -> Bool {
        let (hook, answer) = state.withLock { state -> (@Sendable () -> Void, Bool) in
            state.revokes.append(record)
            state.revokeDeadlines.append(deadline)
            return (state.onRevoke, state.revokeAnswer)
        }
        hook()
        return answer
    }
}
