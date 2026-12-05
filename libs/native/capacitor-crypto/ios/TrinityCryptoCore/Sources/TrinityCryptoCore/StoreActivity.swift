import Foundation

/// Keeps the process from being suspended while crate calls run, and for a moment after the
/// last one: the crate gives the store's lease up in a write of its own, up to 50 ms after a
/// call returned. iOS kills a process suspended while it holds a file lock in the App Group
/// container (0xdead10cc), and SQLite takes one for every transaction.
public final class StoreActivity {
    /// Asks the system for an expiring activity (`ProcessInfo.performExpiringActivity`, which
    /// macOS lacks, so the caller passes it): it calls back later with `false` on a thread it
    /// keeps the process running for until that call returns, and with `true` when it gives
    /// none or takes it back.
    public typealias Acquire = (_ reason: String, _ block: @escaping (_ expired: Bool) -> Void) -> Void

    private let acquire: Acquire
    private let linger: TimeInterval
    private let lock = NSLock()
    private var calls = 0
    private var began = 0
    private var held: DispatchSemaphore?

    public init(linger: TimeInterval = 0.2, acquire: @escaping Acquire) {
        self.linger = linger
        self.acquire = acquire
    }

    /// Runs `call` under the activity; blocks until it has run. A call started when the system
    /// gives no activity, or one that outlasts it, runs unprotected.
    public func run<T>(_ call: () -> T) -> T {
        begin()
        defer { end() }
        return call()
    }

    private func begin() {
        guard let released = startsHolding() else { return }
        // Asked outside the lock: `release` takes it from the callback.
        acquire("Trinity crypto call") { expired in
            if expired {
                // Taken back, or never given: the next call asks again.
                self.release(released)
            } else {
                released.wait()
            }
        }
    }

    /// Counts the call in, and answers the semaphore of a new activity when none is held.
    private func startsHolding() -> DispatchSemaphore? {
        lock.lock()
        defer { lock.unlock() }
        calls += 1
        began += 1
        guard held == nil else { return nil }
        let released = DispatchSemaphore(value: 0)
        held = released
        return released
    }

    private func end() {
        lock.lock()
        defer { lock.unlock() }
        calls -= 1
        guard calls == 0, let released = held else { return }
        let last = began
        DispatchQueue.global().asyncAfter(deadline: .now() + linger) {
            self.release(released, unlessBegunSince: last)
        }
    }

    private func release(_ released: DispatchSemaphore, unlessBegunSince last: Int? = nil) {
        lock.lock()
        defer { lock.unlock() }
        guard held === released else { return }
        if let last, calls > 0 || began != last { return }
        held = nil
        released.signal()
    }
}
