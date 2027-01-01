import Foundation

/// What a push shows: its text, the thread it groups under and whether it plays a sound.
public struct PushNotificationContent: Equatable {
    public let title: String
    public let subtitle: String
    public let body: String
    public let threadIdentifier: String
    public let sound: Bool
    /// A poll vote or live-location position: delivered quietly, or dropped where iOS allows it.
    public let silent: Bool

    public init(
        title: String, subtitle: String, body: String, threadIdentifier: String, sound: Bool, silent: Bool = false
    ) {
        self.title = title
        self.subtitle = subtitle
        self.body = body
        self.threadIdentifier = threadIdentifier
        self.sound = sound
        self.silent = silent
    }

    init(_ rendered: RenderedNotification, threadIdentifier: String, sound: Bool) {
        self.init(
            title: rendered.title,
            subtitle: rendered.subtitle,
            body: rendered.body,
            threadIdentifier: threadIdentifier,
            sound: sound
        )
    }
}

/// The NotificationService extension's rendering of one push, kept free of UserNotifications
/// so the app's debug render probe runs the same path. The extension shows `fallback` at once
/// and replaces it with `resolve()` when that finishes in time.
public struct PushRender {
    /// What to show if time runs out: the stored room name (else "Trinity Chat") and "New message",
    /// or the expired-token text when the stored token has expired.
    public let fallback: PushNotificationContent
    public var accountId: String { payload.accountId }
    private let payload: PushPayload
    private let resolver: PushContentResolver

    /// Nil when the push does not name an account, a room and an event, when there is no
    /// store, or when the store does not know the account: the gateway's alert then shows as
    /// delivered.
    public init?(
        userInfo: [AnyHashable: Any], store: HandoffReading?, api: MatrixPushAPI,
        tokens: PushTokenRefreshing? = nil, decryptor: PushDecryptor? = nil
    ) {
        guard let payload = PushPayload(userInfo: userInfo, store: store),
              let store,
              let account = store.account(payload.accountId)
        else { return nil }
        let resolver = PushContentResolver(store: store, api: api, tokens: tokens, decryptor: decryptor)
        guard let fallback = resolver.fallback(for: payload) else { return nil }
        self.fallback = PushNotificationContent(fallback, threadIdentifier: payload.roomId, sound: account.sound)
        self.payload = payload
        self.resolver = resolver
    }

    /// The rendered notification, within the resolver's budgets; the fallback if the account left
    /// the store meanwhile.
    public func resolve() async -> PushNotificationContent {
        switch await resolver.resolve(payload) {
        case let .rendered(rendered, sound):
            return PushNotificationContent(rendered, threadIdentifier: payload.roomId, sound: sound)
        case .silent:
            return PushNotificationContent(
                title: fallback.title, subtitle: "", body: fallback.body,
                threadIdentifier: PushRenderRules.quietThread(payload.roomId), sound: false, silent: true)
        case .unchanged:
            return fallback
        }
    }
}
