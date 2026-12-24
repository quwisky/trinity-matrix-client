import Foundation

/// What reading an event answered. Only a 401 says the token itself was rejected.
public enum PushEventRead {
    case event([String: Any])
    case unauthorized
    case failed
}

/// The client-server reads the renderer makes. Every failed name read is nil.
public protocol MatrixPushAPI {
    func event(account: HandoffAccount, roomId: String, eventId: String, deadline: Date) async -> PushEventRead
    func memberDisplayName(account: HandoffAccount, roomId: String, userId: String, deadline: Date) async -> String?
    func roomName(account: HandoffAccount, roomId: String, deadline: Date) async -> String?
    /// The to-device messages waiting for the account's device, where the room key of a message
    /// sent after the app last ran is. Acknowledges nothing: the app's sync gets them too.
    func pendingToDevice(account: HandoffAccount, deadline: Date) async -> PendingToDevice?
}

/// Refuses every redirect, so the access token never follows one to another host. The 3xx
/// then reads as a failed fetch.
class RefusingRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest
    ) async -> URLRequest? {
        nil
    }
}

/// `MatrixPushAPI` over URLSession. Every read of a push shares one deadline: each request's
/// timeouts are what is left of it, nothing is sent once it is spent, and nothing is retried.
/// Redirects are refused. Logs nothing.
public struct URLSessionMatrixPushAPI: MatrixPushAPI {
    private static let unreserved = CharacterSet(
        charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~"
    )
    /// No event or state read is larger.
    private static let maxBodyBytes = 256 * 1024
    /// A page of to-device messages is larger than any event, and the extension parses it
    /// inside its memory limit.
    private static let maxSyncBodyBytes = 1024 * 1024
    /// The one sync a push makes. A constant, so no caller can add a `since`, which would
    /// acknowledge the messages. `set_presence`: a sync without it marks the user online,
    /// whatever they chose. The filter drops rooms, presence and account data:
    /// `{"room":{"rooms":[]},"presence":{"types":[]},"account_data":{"types":[]}}`.
    private static let syncPath =
        "/_matrix/client/v3/sync?timeout=0&set_presence=offline&filter=%7B%22room%22%3A%7B%22rooms%22%3A%5B%5D%7D%2C%22presence%22%3A%7B%22types%22%3A%5B%5D%7D%2C%22account_data%22%3A%7B%22types%22%3A%5B%5D%7D%7D"
    private let configuration: URLSessionConfiguration

    public init(configuration: URLSessionConfiguration = .ephemeral) {
        self.configuration = configuration
    }

    /// One percent-encoded path segment: `/`, `+`, `$`, `!`, `:` and `@` never reach a path raw.
    public static func segment(_ value: String) -> String {
        value.addingPercentEncoding(withAllowedCharacters: unreserved) ?? value
    }

    public func event(account: HandoffAccount, roomId: String, eventId: String, deadline: Date) async -> PushEventRead {
        await get(account, path: "\(room(roomId))/event/\(Self.segment(eventId))", deadline: deadline)
    }

    public func memberDisplayName(account: HandoffAccount, roomId: String, userId: String, deadline: Date) async -> String? {
        let path = "\(room(roomId))/state/m.room.member/\(Self.segment(userId))"
        guard case .event(let member) = await get(account, path: path, deadline: deadline) else { return nil }
        return PushRenderRules.nonBlank(member["displayname"] as? String)
    }

    public func roomName(account: HandoffAccount, roomId: String, deadline: Date) async -> String? {
        let path = "\(room(roomId))/state/m.room.name"
        guard case .event(let state) = await get(account, path: path, deadline: deadline) else { return nil }
        return PushRenderRules.nonBlank(state["name"] as? String)
    }

    public func pendingToDevice(account: HandoffAccount, deadline: Date) async -> PendingToDevice? {
        let read = await get(account, path: Self.syncPath, deadline: deadline, maxBodyBytes: Self.maxSyncBodyBytes)
        guard case .event(let sync) = read else { return nil }
        let events = (sync["to_device"] as? [String: Any])?["events"] as? [Any] ?? []
        let counts = sync["device_one_time_keys_count"] as? [String: Any] ?? [:]
        guard let eventsJson = try? JSONSerialization.data(withJSONObject: events),
              let countsJson = try? JSONSerialization.data(withJSONObject: counts)
        else { return nil }
        return PendingToDevice(
            events: String(decoding: eventsJson, as: UTF8.self),
            oneTimeKeyCounts: String(decoding: countsJson, as: UTF8.self))
    }

    private func room(_ roomId: String) -> String {
        "/_matrix/client/v3/rooms/\(Self.segment(roomId))"
    }

    private func get(
        _ account: HandoffAccount, path: String, deadline: Date, maxBodyBytes: Int = Self.maxBodyBytes
    ) async -> PushEventRead {
        let remaining = deadline.timeIntervalSinceNow
        var base = account.homeserverUrl
        while base.hasSuffix("/") { base.removeLast() }
        guard remaining > 0,
              let url = URL(string: base + path),
              let session = session(timeout: remaining)
        else { return .failed }
        // Cancel: a body dropped at its cap, or behind a status nobody reads, must not go on loading.
        defer { session.invalidateAndCancel() }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: remaining)
        request.setValue("Bearer \(account.accessToken)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        guard let (bytes, response) = try? await session.bytes(for: request, delegate: RefusingRedirects()),
              let status = (response as? HTTPURLResponse)?.statusCode
        else { return .failed }
        if status == 401 {
            // A locked account's token is still good: a refresh would spend the refresh token
            // for another refusal. A body that cannot be read says nothing.
            let errcode = await jsonObject(bytes, response, maxBodyBytes)?["errcode"] as? String
            return errcode == "M_USER_LOCKED" ? .failed : .unauthorized
        }
        guard status == 200, let event = await jsonObject(bytes, response, maxBodyBytes) else { return .failed }
        return .event(event)
    }

    /// The body as a JSON object; nil past the cap, when the load fails, or when it is not one.
    private func jsonObject(
        _ bytes: URLSession.AsyncBytes, _ response: URLResponse, _ maxBodyBytes: Int
    ) async -> [String: Any]? {
        guard response.expectedContentLength <= Int64(maxBodyBytes) else { return nil }
        // Read as a stream, so a body past the cap is dropped before it is held in memory.
        var data = Data()
        do {
            for try await byte in bytes {
                if data.count == maxBodyBytes { return nil }
                data.append(byte)
            }
        } catch {
            return nil
        }
        // Event JSON comes from any room member: see `isSafeToParse`.
        guard isSafeToParse(data) else { return nil }
        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    }

    private func session(timeout: TimeInterval) -> URLSession? {
        guard let copy = configuration.copy() as? URLSessionConfiguration else { return nil }
        copy.timeoutIntervalForRequest = timeout
        copy.timeoutIntervalForResource = timeout
        return URLSession(configuration: copy)
    }
}
