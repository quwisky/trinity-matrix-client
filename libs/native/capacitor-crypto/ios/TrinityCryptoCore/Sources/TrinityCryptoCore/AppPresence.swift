import Foundation

/// The app's marks, beside the stores, that its process is running now: a time it writes every
/// five seconds, which stops when iOS suspends it. The notification extension leaves the
/// stores alone while the foreground mark is fresh: a read of its own would make the app's
/// next call rebuild its machine, which drops a verification in progress. And it fetches no
/// to-device messages while the running mark is fresh: the machine that decrypts one first
/// keeps it, and a call's media keys are for the app's client alone.
public final class AppPresence {
    /// How long after a mark was written the extension stays away: two beats may be late.
    public static let window: TimeInterval = 15
    static let beatEvery: TimeInterval = 5

    let file: URL
    let runningFile: URL
    private let now: () -> Date
    private let lock = NSLock()
    private var inBackground = false
    private var timer: DispatchSourceTimer?

    /// Beside `root`, not inside: every entry there is a user's stores.
    public init(root: URL, now: @escaping () -> Date = { Date() }) {
        let directory = root.deletingLastPathComponent()
        file = directory.appendingPathComponent("crypto-app-present")
        runningFile = directory.appendingPathComponent("crypto-app-running")
        self.now = now
    }

    /// Writes the marks now and every five seconds for as long as the process runs.
    public func start() {
        let timer = DispatchSource.makeTimerSource(queue: .global(qos: .utility))
        timer.schedule(deadline: .now(), repeating: Self.beatEvery)
        timer.setEventHandler { [weak self] in self?.beat() }
        lock.lock()
        self.timer?.cancel()
        self.timer = timer
        lock.unlock()
        timer.resume()
    }

    /// The process runs: the running mark, and the foreground one in the foreground.
    func beat() {
        let time = Data(String(now().timeIntervalSince1970).utf8)
        lock.lock()
        defer { lock.unlock() }
        try? time.write(to: runningFile, options: .atomic)
        if !inBackground { try? time.write(to: file, options: .atomic) }
    }

    /// The app left the foreground: no foreground mark until `resume`. A call it still makes
    /// there costs a rebuild after a read by the extension, but the message that arrives a
    /// moment after the user left is read. The running mark is written on.
    public func clear() {
        lock.lock()
        defer { lock.unlock() }
        inBackground = true
        try? FileManager.default.removeItem(at: file)
    }

    /// The app is back in the foreground.
    public func resume() {
        lock.lock()
        inBackground = false
        lock.unlock()
        beat()
    }

    /// Whether the app ran in the foreground within the window.
    public var isPresent: Bool { fresh(file) }

    /// Whether the app ran within the window, in the foreground or not: a call that goes on in
    /// the background, a sync that is finishing.
    public var isRunning: Bool { fresh(runningFile) }

    private func fresh(_ file: URL) -> Bool {
        guard let text = try? String(contentsOf: file, encoding: .utf8),
              let seconds = TimeInterval(text)
        else { return false }
        let age = now().timeIntervalSince1970 - seconds
        return age >= 0 && age < Self.window
    }
}
