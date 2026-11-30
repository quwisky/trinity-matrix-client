import Foundation

/// The app's mark, beside the stores, that it is using them now: the time of its last crate
/// call. The notification extension leaves the stores alone while the mark is fresh: a read of
/// its own would make the app's next call rebuild its machine, which drops a verification in
/// progress.
public final class AppPresence {
    /// How long after the mark was written the extension stays away: a syncing client calls at
    /// least every 30 seconds, the sync's own timeout, and the mark can be ten seconds older
    /// than the last call.
    public static let window: TimeInterval = 60
    static let writeEvery: TimeInterval = 10

    let file: URL
    private let now: () -> Date
    private let lock = NSLock()
    private var written: Date?
    private var inBackground = false

    /// Beside `root`, not inside: every entry there is a user's stores.
    public init(root: URL, now: @escaping () -> Date = { Date() }) {
        file = root.deletingLastPathComponent().appendingPathComponent("crypto-app-present")
        self.now = now
    }

    /// The app made a crate call in the foreground. Writes every ten seconds at most.
    public func mark() {
        let time = now()
        lock.lock()
        defer { lock.unlock() }
        if inBackground { return }
        if let written, time >= written, time.timeIntervalSince(written) < Self.writeEvery { return }
        written = time
        try? Data(String(time.timeIntervalSince1970).utf8).write(to: file, options: .atomic)
    }

    /// The app left the foreground: no mark until `resume`. A call it still makes there costs a
    /// rebuild after a read by the extension, but the message that arrives a moment after the
    /// user left is read.
    public func clear() {
        lock.lock()
        defer { lock.unlock() }
        inBackground = true
        written = nil
        try? FileManager.default.removeItem(at: file)
    }

    /// The app is back in the foreground.
    public func resume() {
        lock.lock()
        defer { lock.unlock() }
        inBackground = false
    }

    /// Whether the app made a crate call within the window.
    public var isPresent: Bool {
        guard let text = try? String(contentsOf: file, encoding: .utf8),
              let seconds = TimeInterval(text)
        else { return false }
        let age = now().timeIntervalSince1970 - seconds
        return age >= 0 && age < Self.window
    }
}
