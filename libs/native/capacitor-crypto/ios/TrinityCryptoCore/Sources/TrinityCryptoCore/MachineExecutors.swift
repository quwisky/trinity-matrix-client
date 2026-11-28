import Foundation

/// One serial queue per machine (user and device), so a stuck machine holds up only its own
/// calls, each with a bounded number of waiting calls, and at most a fixed number of machines.
/// A machine is keyed by its store directory below `crypto/` (see ``CryptoStores``).
///
/// A retirement (closing the machine, deleting its store) is the last thing its queue runs:
/// when it ends, the calls waiting behind it are settled without running and the machine is
/// forgotten, both under this lock, so a later `init` always gets a fresh queue and no two
/// queues ever work on one store.
public final class MachineExecutors {
    public static let queueCapacity = 64
    /// More accounts than anyone signs in on one phone; each holds a store.
    public static let maxMachines = 16

    public enum Submitted {
        case ok, queueFull, tooManyMachines, notOpen, deleting
    }

    private final class Retirement {
        let task: () throws -> Void
        private let done = DispatchSemaphore(value: 0)
        private var succeeded = false

        init(_ task: @escaping () throws -> Void) {
            self.task = task
        }

        /// Called once, by the machine's queue; `succeeded` is read only after `done`.
        func finish(_ succeeded: Bool) {
            self.succeeded = succeeded
            done.signal()
        }

        func finished(before deadline: DispatchTime) -> Bool {
            done.wait(timeout: deadline) == .success && succeeded
        }
    }

    private enum Job {
        /// A call and how to settle it without running it (its machine was retired first).
        case call(task: () -> Void, retired: () -> Void)
        case retirement(Retirement)
    }

    private final class Machine {
        let userId: String
        let deviceId: String
        /// Opened only to delete a store that was not open: holds no place under the cap.
        let deletion: Bool
        let queue = DispatchQueue(label: "dev.trinityproject.trinity.crypto.machine", qos: .userInitiated)
        var waiting: [Job] = []
        var running = false

        init(_ userId: String, _ deviceId: String, deletion: Bool) {
            self.userId = userId
            self.deviceId = deviceId
            self.deletion = deletion
        }
    }

    private let lock = NSLock()
    private var machines: [String: Machine] = [:]
    /// Stores the sweep is deleting with no machine open: none may open until it is done.
    private var sweeping: Set<String> = []
    private let capacity: Int
    private let maxMachines: Int

    public init(capacity: Int = MachineExecutors.queueCapacity, maxMachines: Int = MachineExecutors.maxMachines) {
        self.capacity = capacity
        self.maxMachines = maxMachines
    }

    /// Runs `task` after the machine's earlier tasks, or `retired` in its place when a
    /// retirement queued before it ends first. Only a task that `opens` the machine (an
    /// `init`) starts a queue for one that is not open: a late call after a deletion must not
    /// bring a forgotten machine back and use up a place.
    public func submit(
        _ userId: String, _ deviceId: String, opens: Bool,
        task: @escaping () -> Void, retired: @escaping () -> Void = {}
    ) -> Submitted {
        let key = CryptoStores.key(userId, deviceId)
        lock.lock()
        defer { lock.unlock() }
        var machine = machines[key]
        if machine == nil {
            if !opens { return .notOpen }
            if sweeping.contains(key) { return .deleting }
            if machines.values.filter({ !$0.deletion }).count >= maxMachines { return .tooManyMachines }
            machine = open(key, userId, deviceId, deletion: false)
        }
        return enqueue(.call(task: task, retired: retired), machine!, key) ? .ok : .queueFull
    }

    public func isOpen(_ key: String) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return machines[key] != nil
    }

    /// Runs `task` (closing the machine and deleting its store) after the machine's earlier
    /// calls; then the calls waiting behind it are settled and the machine forgotten, whether
    /// it worked or threw. With no machine open it runs on a queue opened for it (holding no
    /// place under the cap), never under this lock, as it may wait on the Keychain. False when
    /// the task threw, did not finish within `timeout` (a call that never returns: it still
    /// runs once that call does), or the store is being swept.
    public func retire(
        _ userId: String, _ deviceId: String, timeout: TimeInterval, task: @escaping () throws -> Void
    ) -> Bool {
        let key = CryptoStores.key(userId, deviceId)
        let retirement = Retirement(task)
        lock.lock()
        if sweeping.contains(key) {
            lock.unlock()
            return false
        }
        let machine = machines[key] ?? open(key, userId, deviceId, deletion: true)
        let queued = enqueue(.retirement(retirement), machine, key)
        lock.unlock()
        return queued && retirement.finished(before: .now() + timeout)
    }

    /// Retires every machine with `close` on its own queue after its earlier calls. False
    /// when any did not close within `timeout` in total; such a machine is forgotten once its
    /// close runs, or stays when its queue was full.
    public func retireAll(timeout: TimeInterval, close: @escaping (_ userId: String, _ deviceId: String) -> Void) -> Bool {
        var closing: [Retirement] = []
        var closed = true
        lock.lock()
        for (key, machine) in machines {
            let retirement = Retirement { close(machine.userId, machine.deviceId) }
            if enqueue(.retirement(retirement), machine, key) {
                closing.append(retirement)
            } else {
                closed = false
            }
        }
        lock.unlock()
        let deadline = DispatchTime.now() + timeout
        for retirement in closing where !retirement.finished(before: deadline) {
            closed = false
        }
        return closed
    }

    /// Runs `delete` for a store with no machine open, while no machine can open; false
    /// otherwise. It runs outside this lock, so a disk that hangs holds up no other
    /// machine's calls.
    public func ifIdle(_ key: String, _ delete: () -> Void) -> Bool {
        lock.lock()
        if machines[key] != nil || sweeping.contains(key) {
            lock.unlock()
            return false
        }
        sweeping.insert(key)
        lock.unlock()
        delete()
        lock.lock()
        sweeping.remove(key)
        lock.unlock()
        return true
    }

    /// Whether at least `count` jobs wait behind the machine's running one (for tests).
    func waiting(_ key: String, _ count: Int) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return (machines[key]?.waiting.count ?? 0) >= count
    }

    private func open(_ key: String, _ userId: String, _ deviceId: String, deletion: Bool) -> Machine {
        let machine = Machine(userId, deviceId, deletion: deletion)
        machines[key] = machine
        return machine
    }

    /// Under the lock. An idle machine's queue takes the job at once, so only jobs behind a
    /// running one count against the capacity.
    private func enqueue(_ job: Job, _ machine: Machine, _ key: String) -> Bool {
        if !machine.running {
            machine.running = true
            machine.queue.async { self.work(machine, key, job) }
            return true
        }
        if machine.waiting.count >= capacity { return false }
        machine.waiting.append(job)
        return true
    }

    private func work(_ machine: Machine, _ key: String, _ first: Job) {
        var job = first
        while true {
            switch job {
            case .call(let task, _):
                task()
            case .retirement(let retirement):
                let succeeded = (try? retirement.task()) != nil
                lock.lock()
                let left = machine.waiting
                machine.waiting = []
                if machines[key] === machine { machines[key] = nil }
                lock.unlock()
                for waiting in left {
                    switch waiting {
                    case .call(_, let retired): retired()
                    case .retirement(let later): later.finish(false)
                    }
                }
                retirement.finish(succeeded)
                return
            }
            lock.lock()
            if machine.waiting.isEmpty {
                machine.running = false
                lock.unlock()
                return
            }
            job = machine.waiting.removeFirst()
            lock.unlock()
        }
    }
}
