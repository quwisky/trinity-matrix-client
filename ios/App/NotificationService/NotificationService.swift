import Foundation
import TrinityCryptoHost
import TrinityPush
import UserNotifications

/// Rewrites Trinity's device-render pushes (`mutable-content: 1`) with the room name, the
/// sender and the message text, read through the push handoff store the app keeps, refreshing an
/// OAuth account's token when it has expired or is rejected. An encrypted message shows its text
/// when the account's native crypto store holds its key, or gets it from the to-device messages
/// one sync returns. It edits a copy of the delivered content: the badge, which the gateway sends
/// as one account's count, becomes the total of all accounts, and the account is added under
/// `pushAccountKey`, which `PushHandoff` reads to clear notifications. Each request has its own
/// delivery, since iOS may hand one instance overlapping requests. Logs nothing.
final class NotificationService: UNNotificationServiceExtension {
    private let deliveries = PushDeliveries<UNMutableNotificationContent>()

    override func didReceive(
        _ request: UNNotificationRequest,
        withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void
    ) {
        guard let content = request.content.mutableCopy() as? UNMutableNotificationContent else {
            contentHandler(request.content)
            return
        }
        let store = PushHandoffStore.fromMainBundle()
        let payload = PushPayload(userInfo: request.content.userInfo, store: store)
        content.userInfo[pushAccountKey] = payload?.accountId
        if let store {
            content.badge = store.badge(after: content.badge?.intValue, for: payload?.accountId)
                .map { NSNumber(value: $0) }
        }
        let present: (UNMutableNotificationContent) -> Void =
            PushRenderRules.presenting(store: store, handler: contentHandler)
        guard PushRenderRules.rendersMessage(store: store),
              let render = PushRender(
                  userInfo: request.content.userInfo, store: store, api: URLSessionMatrixPushAPI(),
                  tokens: TokenRefresher.fromMainBundle(), decryptor: StoredKeys())
        else {
            // Always hide (no fallback naming the room, no fetch), or an unknown account or
            // another kind of push: the gateway's alert, which carries no message text.
            if let payload, let account = store?.account(payload.accountId) {
                content.sound = account.sound ? .default : nil
            }
            present(content)
            return
        }
        Self.apply(render.fallback, to: content)
        let presented: (UNMutableNotificationContent) -> Void =
            PushRenderRules.presenting(store: store, accountId: render.accountId, handler: contentHandler)
        let delivery = deliveries.begin(content) { content in
            // A quiet one is dropped only where Apple's filtering entitlement allows it.
            if Self.filtering, content.threadIdentifier.hasPrefix(PushRenderRules.quietThread("")) {
                contentHandler(UNNotificationContent())
            } else {
                presented(content)
            }
        }
        delivery.track(Task {
            let rendered = await render.resolve()
            if rendered.silent { await Self.removeQuiet(replacedBy: rendered.threadIdentifier) }
            delivery.update { Self.apply(rendered, to: $0) }
            delivery.finish()
        })
    }

    /// Delivers whatever each pending request has ready: its rendered text, or its room-name
    /// fallback; under Always hide, "New message".
    override func serviceExtensionTimeWillExpire() {
        deliveries.finishAll()
    }

    private static func apply(_ rendered: PushNotificationContent, to content: UNMutableNotificationContent) {
        content.title = rendered.title
        content.subtitle = rendered.subtitle
        content.body = rendered.body
        content.threadIdentifier = rendered.threadIdentifier
        content.sound = rendered.sound ? .default : nil
        if rendered.silent { content.interruptionLevel = .passive }
    }

    /// Set with `com.apple.developer.usernotifications.filtering` once Apple grants it.
    private static let filtering = Bundle.main.object(forInfoDictionaryKey: "TrinityPushFiltering") as? Bool == true

    /// Keeps at most one quiet notification per room: the new one replaces those already shown.
    private static func removeQuiet(replacedBy thread: String) async {
        let center = UNUserNotificationCenter.current()
        let delivered = await center.deliveredNotifications()
        let roomId = String(thread.dropFirst(PushRenderRules.quietThread("").count))
        let stale = PushRenderRules.staleQuietIdentifiers(
            delivered: delivered.map { (id: $0.request.identifier, thread: $0.request.content.threadIdentifier) },
            roomId: roomId)
        if !stale.isEmpty { center.removeDeliveredNotifications(withIdentifiers: stale) }
    }
}

extension UNMutableNotificationContent: @retroactive PushTextContent {}

/// The account's native crypto store, opened as the holder `nse` beside the app's `app`.
private struct StoredKeys: PushDecryptor {
    private static let reader = PushEventReader(holder: "nse", yieldingToApp: true)

    func read(accountId: String, deviceId: String, roomId: String, eventJson: String) async -> PushReading {
        let reading = await Self.reader.read(
            userId: accountId, deviceId: deviceId, roomId: roomId, eventJson: eventJson)
        return PushReading(event: reading.event, missingKey: reading.missingKey)
    }

    func receive(accountId: String, deviceId: String, pending: PendingToDevice) async -> Bool {
        await Self.reader.receive(
            userId: accountId, deviceId: deviceId, toDeviceEvents: pending.events,
            oneTimeKeyCounts: pending.oneTimeKeyCounts)
    }
}
