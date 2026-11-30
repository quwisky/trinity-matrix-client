import Foundation

/// The app's marks, beside the stores, that it is using them now: the time of its last crate
/// call. The notification extension leaves the stores alone while the foreground mark is
/// fresh: a read of its own would make the app's next call rebuild its machine, which drops a
/// verification in progress. And it fetches no to-device messages while the running mark is
/// fresh: the machine that decrypts one first keeps it, and a call's media keys are for the
/// app's client alone.
public final class AppPresence {
    /// How long after a mark was written the extension stays away: a syncing client calls at
    /// least every 30 seconds, the sync's own timeout, and a mark can be ten seconds older
    /// than the last call.
    public static let window: TimeInterval = 60
    static let writeEvery: TimeInterval = 10

    let file: URL
    let runningFile: URL
    private let now: () -> Date
    private let lock = NSLock()
    private var written: Date?
    private var runningWritten: Date?
    private var inBackground = false

    /// Beside `root`, not inside: every entry there is a user's stores.
    public init(root: URL, now: @escaping () -> Date = { Date() }) {
        let directory = root.deletingLastPathComponent()
        file = directory.appendingPathComponent("crypto-app-present")
        runningFile = directory.appendingPathComponent("crypto-app-running")
        self.now = now
    }

    /// The app made a crate call. Writes each mark every ten seconds at most, and the
    /// foreground one only in the foreground.
    public func mark() {
        let time = now()
        lock.lock()
        defer { lock.unlock() }
        write(time, to: runningFile, last: &runningWritten)
        if !inBackground { write(time, to: file, last: &written) }
    }

    private func write(_ time: Date, to file: URL, last: inout Date?) {
        if let last, time >= last, time.timeIntervalSince(last) < Self.writeEvery { return }
        last = time
        try? Data(String(time.timeIntervalSince1970).utf8).write(to: file, options: .atomic)
    }

    /// The app left the foreground: no foreground mark until `resume`. A call it still makes
    /// there costs a rebuild after a read by the extension, but the message that arrives a
    /// moment after the user left is read. The running mark stays and is written on.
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

    /// Whether the app made a crate call in the foreground within the window.
    public var isPresent: Bool { fresh(file) }

    /// Whether the app made a crate call within the window, in the foreground or not: a call
    /// that goes on in the background, a sync that is finishing.
    public var isRunning: Bool { fresh(runningFile) }

    private func fresh(_ file: URL) -> Bool {
        guard let text = try? String(contentsOf: file, encoding: .utf8),
              let seconds = TimeInterval(text)
        else { return false }
        let age = now().timeIntervalSince1970 - seconds
        return age >= 0 && age < Self.window
    }
}
