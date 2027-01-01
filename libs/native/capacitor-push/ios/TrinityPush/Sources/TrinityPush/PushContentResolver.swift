import Foundation

public enum PushResolution: Equatable {
    /// The account is not in the store: show the gateway's alert as delivered.
    case unchanged
    case rendered(RenderedNotification, sound: Bool)
    /// A poll vote or live-location position: nothing to show.
    case silent
}

/// Turns a gateway push into the notification to show. A token the store marks expired is not
/// sent: it is refreshed first, and a 401 refreshes once too. The push shows the room name with
/// the expired-token text when an expired token could not be refreshed. Any other failed read
/// shows "New message". Worst case 5 s + 8 s + 3 s grace + 1 s retake + 5 s = 22 s, and a refresh
/// that starts late gets only what is left before ``TokenBudgets/serviceRefreshEnd``. Reading an
/// encrypted event on the account's crypto device comes on top and has no budget here (up to three
/// calls with a missing key, each of which can wait 3 s for the app to give up the store); the
/// sync for a missing key runs inside the reads' 5 s. The extension's fallback still covers running
/// out of its roughly 30 s.
public struct PushContentResolver {
    /// A to-device catch-up starts only with this much of the reads' budget left.
    static let catchUpFloor: TimeInterval = 2

    private let store: HandoffReading
    private let api: MatrixPushAPI
    private let tokens: PushTokenRefreshing?
    private let decryptor: PushDecryptor?
    private let budget: TimeInterval
    private let refreshBudget: TimeInterval
    private let now: () -> Date
    private let arrived: Date

    public init(
        store: HandoffReading,
        api: MatrixPushAPI,
        tokens: PushTokenRefreshing? = nil,
        decryptor: PushDecryptor? = nil,
        budget: TimeInterval = 5,
        refreshBudget: TimeInterval = TokenBudgets.serviceRefresh,
        now: @escaping () -> Date = Date.init
    ) {
        self.store = store
        self.api = api
        self.tokens = tokens
        self.decryptor = decryptor
        self.budget = budget
        self.refreshBudget = refreshBudget
        self.now = now
        arrived = now()
    }

    /// What to show if time runs out: the stored room name (else "Trinity Chat") with "New
    /// message", or with the expired-token text when the stored token has expired. Nil for an
    /// account the store does not know.
    public func fallback(for payload: PushPayload) -> RenderedNotification? {
        guard let account = store.account(payload.accountId) else { return nil }
        return fallback(for: payload, tokenExpired: account.tokenExpired(at: now()))
    }

    /// Only an account with a handoff entry can refresh: a vault record may outlive sign-out while
    /// its revocation is pending. One deadline covers every read made with the same token.
    public func resolve(_ payload: PushPayload) async -> PushResolution {
        guard var account = store.account(payload.accountId) else { return .unchanged }
        let expired = account.tokenExpired(at: now())
        if expired {
            guard let renewed = await refreshed(account, payload) else {
                return .rendered(fallback(for: payload, tokenExpired: true), sound: account.sound)
            }
            account = renewed
        }
        var deadline = Date().addingTimeInterval(budget)
        var read = await api.event(account: account, roomId: payload.roomId, eventId: payload.eventId, deadline: deadline)
        if case .unauthorized = read, !expired {
            guard let renewed = await refreshed(account, payload) else {
                return .rendered(fallback(for: payload, tokenExpired: false), sound: account.sound)
            }
            account = renewed
            deadline = Date().addingTimeInterval(budget)
            read = await api.event(account: account, roomId: payload.roomId, eventId: payload.eventId, deadline: deadline)
        }
        // A state read would carry the token the homeserver just rejected.
        if case .unauthorized = read {
            return .rendered(fallback(for: payload, tokenExpired: false), sound: account.sound)
        }
        var event: [String: Any]?
        if case .event(let object) = read { event = object }
        let readable = await decrypted(event, account, payload, deadline)
        if PushRenderRules.isSilent(readable ?? event) { return .silent }
        let storedRoom = store.room(payload.accountId, payload.roomId)
        var stateRoomName: String?
        if storedRoom == nil {
            stateRoomName = await api.roomName(account: account, roomId: payload.roomId, deadline: deadline)
        }
        var senderName: String?
        if let sender = event?["sender"] as? String {
            senderName = await api.memberDisplayName(account: account, roomId: payload.roomId, userId: sender, deadline: deadline)
        }
        let rendered = PushRenderRules.render(
            event: readable ?? event,
            storedRoom: storedRoom,
            stateRoomName: stateRoomName,
            senderName: senderName,
            decrypted: readable != nil
        )
        return .rendered(rendered, sound: account.sound)
    }

    /// `event` with the type and content its sender encrypted, when the account's crypto
    /// device can read it; nil otherwise, and under Always hide, which shows no text.
    private func decrypted(
        _ event: [String: Any]?, _ account: HandoffAccount, _ payload: PushPayload, _ deadline: Date
    ) async -> [String: Any]? {
        guard let decryptor, let event, (event["type"] as? String) == "m.room.encrypted",
              let deviceId = account.cryptoDeviceId,
              store.notificationText() != .alwaysHide,
              JSONSerialization.isValidJSONObject(event),
              let json = try? JSONSerialization.data(withJSONObject: event)
        else { return nil }
        let eventJson = String(decoding: json, as: UTF8.self)
        func read() async -> PushReading {
            await decryptor.read(
                accountId: payload.accountId, deviceId: deviceId, roomId: payload.roomId, eventJson: eventJson)
        }
        var reading = await read()
        // Once per push, and not with too little time left to fetch the messages.
        if reading.missingKey, deadline.timeIntervalSince(Date()) >= Self.catchUpFloor,
           let pending = await api.pendingToDevice(account: account, deadline: deadline),
           pending.events != "[]",
           await decryptor.receive(accountId: payload.accountId, deviceId: deviceId, pending: pending) {
            reading = await read()
        }
        guard let text = reading.event,
              let clear = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any]
        else { return nil }
        // Who sent it stays the homeserver's word: the payload's own sender is not checked here.
        var readable = event
        readable["type"] = clear["type"]
        readable["content"] = clear["content"]
        return readable
    }

    /// The account with a usable token; nil for every other answer, which shows the fallback. Always
    /// hide shows no text, so it spends no refresh token.
    private func refreshed(_ account: HandoffAccount, _ payload: PushPayload) async -> HandoffAccount? {
        guard store.notificationText() != .alwaysHide else { return nil }
        let answer = await tokens?.refreshForPush(
            account: payload.accountId, tokenSeen: account.accessToken,
            budget: max(0, min(refreshBudget, arrived.addingTimeInterval(TokenBudgets.serviceRefreshEnd).timeIntervalSince(now()))))
        switch answer {
        case .current(let record), .rotated(let record, _): return account.with(record: record)
        default: return nil
        }
    }

    /// The notification from what the store holds alone, without reading anything.
    private func fallback(for payload: PushPayload, tokenExpired: Bool) -> RenderedNotification {
        PushRenderRules.render(
            event: nil,
            storedRoom: store.room(payload.accountId, payload.roomId),
            stateRoomName: nil,
            senderName: nil,
            tokenExpired: tokenExpired
        )
    }
}
