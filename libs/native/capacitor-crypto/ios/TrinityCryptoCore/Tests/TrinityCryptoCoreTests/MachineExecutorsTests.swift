import Foundation
import XCTest
@testable import TrinityCryptoCore

final class MachineExecutorsTests: XCTestCase {
    private struct Denied: Error {}

    private func key(_ userId: String, _ deviceId: String = "D") -> String {
        CryptoStores.key(userId, deviceId)
    }

    func testTheCapsAreSixtyFourWaitingCallsAndSixteenMachines() {
        XCTAssertEqual(MachineExecutors.queueCapacity, 64)
        XCTAssertEqual(MachineExecutors.maxMachines, 16)
    }

    func testAStuckMachineHoldsUpOnlyItsOwnCallsAndItsQueueIsBounded() {
        let executors = MachineExecutors(capacity: 2, maxMachines: 8)
        let release = DispatchSemaphore(value: 0)
        let other = DispatchSemaphore(value: 0)
        XCTAssertEqual(executors.submit("@a:x", "D", opens: true, task: { _ = release.arrives() }), .ok)
        // Running one, two waiting: the third is refused.
        XCTAssertEqual(executors.submit("@a:x", "D", opens: true, task: {}), .ok)
        XCTAssertEqual(executors.submit("@a:x", "D", opens: true, task: {}), .ok)
        XCTAssertEqual(executors.submit("@a:x", "D", opens: true, task: {}), .queueFull)
        // Another machine (here the same user's other device) runs meanwhile.
        XCTAssertEqual(executors.submit("@a:x", "E", opens: true, task: { other.signal() }), .ok)
        XCTAssertTrue(other.arrives())
        release.signal()
    }

    func testCallsOfOneMachineRunInOrder() {
        let executors = MachineExecutors(capacity: 8, maxMachines: 8)
        let order = Shared("")
        let done = DispatchSemaphore(value: 0)
        for number in 0..<5 {
            _ = executors.submit("@a:x", "D", opens: true, task: { order.update { $0 += "\(number)" } })
        }
        _ = executors.submit("@a:x", "D", opens: true, task: { done.signal() })
        XCTAssertTrue(done.arrives())
        XCTAssertEqual(order.value, "01234")
    }

    func testTheNumberOfMachinesIsCappedAndARetiredMachineFreesItsPlace() {
        let executors = MachineExecutors(capacity: 8, maxMachines: 2)
        XCTAssertEqual(executors.submit("@a:x", "D", opens: true, task: {}), .ok)
        XCTAssertEqual(executors.submit("@b:x", "D", opens: true, task: {}), .ok)
        XCTAssertEqual(executors.submit("@c:x", "D", opens: true, task: {}), .tooManyMachines)
        XCTAssertTrue(executors.retire("@a:x", "D", timeout: 5) {})
        XCTAssertFalse(executors.isOpen(key("@a:x")))
        XCTAssertEqual(executors.submit("@c:x", "D", opens: true, task: {}), .ok)
    }

    func testOnlyAnInitOpensAMachineSoALateCallCannotBringOneBack() {
        let executors = MachineExecutors(capacity: 8, maxMachines: 1)
        let ran = Shared(false)
        XCTAssertEqual(executors.submit("@a:x", "D", opens: false, task: { ran.value = true }), .notOpen)
        XCTAssertFalse(executors.isOpen(key("@a:x")))
        XCTAssertEqual(executors.submit("@a:x", "D", opens: true, task: {}), .ok)
        XCTAssertTrue(executors.retire("@a:x", "D", timeout: 5) {})
        // A late poll for the deleted machine: refused, and the one place stays free.
        XCTAssertEqual(executors.submit("@a:x", "D", opens: false, task: { ran.value = true }), .notOpen)
        XCTAssertEqual(executors.submit("@b:x", "D", opens: true, task: {}), .ok)
        XCTAssertFalse(ran.value)
    }

    func testRetiringWaitsForEarlierCallsAndReportsAStuckOne() {
        let executors = MachineExecutors(capacity: 8, maxMachines: 8)
        let release = DispatchSemaphore(value: 0)
        _ = executors.submit("@a:x", "D", opens: true, task: { _ = release.arrives() })
        let deleted = Shared(false)
        // The stuck call never finishes in time: the retirement reports failure and keeps the machine.
        XCTAssertFalse(executors.retire("@a:x", "D", timeout: 0.1) { deleted.value = true })
        XCTAssertTrue(executors.isOpen(key("@a:x")))
        XCTAssertFalse(deleted.value)
        release.signal()
        // A machine with nothing open runs the task at once.
        let ran = Shared(false)
        XCTAssertTrue(executors.retire("@n:x", "D", timeout: 5) { ran.value = true })
        XCTAssertTrue(ran.value)
    }

    func testOnlyAnIdleStoreIsHandedToTheSweep() {
        let executors = MachineExecutors(capacity: 8, maxMachines: 8)
        _ = executors.submit("@a:x", "D", opens: true, task: {})
        var swept: [String] = []
        XCTAssertFalse(executors.ifIdle(key("@a:x")) { swept.append("a") })
        XCTAssertTrue(executors.ifIdle(key("@b:x")) { swept.append("b") })
        XCTAssertEqual(swept, ["b"])
    }

    func testRetiringAllClosesEveryMachineAndForgetsThem() {
        let executors = MachineExecutors(capacity: 8, maxMachines: 8)
        _ = executors.submit("@a:x", "D", opens: true, task: {})
        _ = executors.submit("@b:x", "E", opens: true, task: {})
        let closed = Shared<[String]>([])
        XCTAssertTrue(
            executors.retireAll(timeout: 5) { userId, deviceId in
                closed.update { $0.append(userId + "|" + deviceId) }
            })
        XCTAssertEqual(closed.value.sorted(), ["@a:x|D", "@b:x|E"])
        XCTAssertFalse(executors.isOpen(key("@a:x")))
        XCTAssertFalse(executors.isOpen(key("@b:x", "E")))
    }

    func testRetiringAllReportsAMachineThatDoesNotCloseInTime() {
        let executors = MachineExecutors(capacity: 8, maxMachines: 8)
        let release = DispatchSemaphore(value: 0)
        _ = executors.submit("@a:x", "D", opens: true, task: { _ = release.arrives() })
        XCTAssertFalse(executors.retireAll(timeout: 0.1) { _, _ in })
        release.signal()
    }

    func testAStuckDeletionOfAClosedMachineHoldsUpNoOtherMachine() {
        let executors = MachineExecutors(capacity: 8, maxMachines: 8)
        let deleting = DispatchSemaphore(value: 0)
        let release = DispatchSemaphore(value: 0)
        let retired = DispatchSemaphore(value: 0)
        // No machine open: the deletion (a hung Keychain) still must not run under the lock.
        DispatchQueue.global().async {
            _ = executors.retire("@n:x", "D", timeout: 10) {
                deleting.signal()
                _ = release.arrives()
            }
            retired.signal()
        }
        XCTAssertTrue(deleting.arrives())
        let other = DispatchSemaphore(value: 0)
        XCTAssertEqual(executors.submit("@b:x", "E", opens: true, task: { other.signal() }), .ok)
        XCTAssertTrue(other.arrives())
        // A call for the machine being deleted waits behind the deletion, then is settled
        // without running: its store is gone.
        let ran = Shared(false)
        let settled = DispatchSemaphore(value: 0)
        XCTAssertEqual(
            executors.submit("@n:x", "D", opens: true, task: { ran.value = true }, retired: { settled.signal() }),
            .ok)
        release.signal()
        XCTAssertTrue(retired.arrives())
        XCTAssertTrue(settled.arrives())
        XCTAssertFalse(ran.value)
    }

    func testFailedOrSlowDeletionsOfClosedMachinesNeverUseUpThePlaces() {
        let executors = MachineExecutors(capacity: 8, maxMachines: 16)
        for number in 0..<20 {
            // A file call or the Keychain refused.
            XCTAssertFalse(executors.retire("@n:x", "D\(number)", timeout: 5) { throw Denied() })
            XCTAssertFalse(executors.isOpen(key("@n:x", "D\(number)")))
        }
        // A deletion that outlasts the wait is forgotten once it does finish.
        let slow = DispatchSemaphore(value: 0)
        XCTAssertFalse(executors.retire("@slow:x", "D", timeout: 0.05) { _ = slow.arrives() })
        slow.signal()
        for _ in 0..<100 where executors.isOpen(key("@slow:x")) {
            Thread.sleep(forTimeInterval: 0.02)
        }
        XCTAssertFalse(executors.isOpen(key("@slow:x")))
        let ran = DispatchSemaphore(value: 0)
        XCTAssertEqual(executors.submit("@a:x", "D", opens: true, task: { ran.signal() }), .ok)
        XCTAssertTrue(ran.arrives())
    }

    func testAStuckSweepDeletionHoldsUpNoSubmitAndKeepsItsStoreFromOpening() {
        let executors = MachineExecutors(capacity: 8, maxMachines: 8)
        let deleting = DispatchSemaphore(value: 0)
        let release = DispatchSemaphore(value: 0)
        let done = DispatchSemaphore(value: 0)
        let swept = Shared(false)
        DispatchQueue.global().async {
            swept.value = executors.ifIdle(self.key("@n:x")) {
                deleting.signal()
                _ = release.arrives()
            }
            done.signal()
        }
        XCTAssertTrue(deleting.arrives())
        let other = DispatchSemaphore(value: 0)
        XCTAssertEqual(executors.submit("@b:x", "E", opens: true, task: { other.signal() }), .ok)
        XCTAssertTrue(other.arrives())
        XCTAssertEqual(executors.submit("@n:x", "D", opens: true, task: {}), .deleting)
        XCTAssertFalse(executors.retire("@n:x", "D", timeout: 5) {}, "nor is it deleted twice at once")
        XCTAssertFalse(executors.ifIdle(key("@n:x")) {}, "one sweep at a time per store")
        release.signal()
        XCTAssertTrue(done.arrives())
        XCTAssertTrue(swept.value)
        XCTAssertEqual(executors.submit("@n:x", "D", opens: true, task: {}), .ok)
    }

    func testCallsQueuedBehindARetirementAreSettledWithoutRunningAndANewInitRunsAfterThem() {
        let executors = MachineExecutors(capacity: 16, maxMachines: 8)
        let hold = DispatchSemaphore(value: 0)
        let order = Shared<[String]>([])
        XCTAssertEqual(executors.submit("@a:x", "D", opens: true, task: { _ = hold.arrives() }), .ok)
        let retired = DispatchSemaphore(value: 0)
        DispatchQueue.global().async {
            _ = executors.retire("@a:x", "D", timeout: 10) { order.update { $0.append("deleted") } }
            retired.signal()
        }
        while !executors.waiting(key("@a:x"), 1) {
            Thread.sleep(forTimeInterval: 0.005)
        }
        let ranAfter = Shared(0)
        let settled = DispatchSemaphore(value: 0)
        for number in 0..<10 {
            XCTAssertEqual(
                executors.submit(
                    "@a:x", "D", opens: number == 0, task: { ranAfter.update { $0 += 1 } },
                    retired: {
                        order.update { $0.append("settled") }
                        settled.signal()
                    }),
                .ok)
        }
        // A second deletion behind the first one is not run either.
        let second = DispatchSemaphore(value: 0)
        let secondSucceeded = Shared(true)
        DispatchQueue.global().async {
            secondSucceeded.value = executors.retire("@a:x", "D", timeout: 10) { ranAfter.update { $0 += 1 } }
            second.signal()
        }
        while !executors.waiting(key("@a:x"), 12) {
            Thread.sleep(forTimeInterval: 0.005)
        }
        hold.signal()
        XCTAssertTrue(retired.arrives())
        for _ in 0..<10 {
            XCTAssertTrue(settled.arrives())
        }
        XCTAssertTrue(second.arrives())
        XCTAssertFalse(secondSucceeded.value)
        XCTAssertEqual(ranAfter.value, 0, "nothing queued behind the deletion ran")
        XCTAssertFalse(executors.isOpen(key("@a:x")))

        // An init after the retirement: a fresh queue, after the deletion and every settled call.
        let opened = DispatchSemaphore(value: 0)
        XCTAssertEqual(
            executors.submit(
                "@a:x", "D", opens: true,
                task: {
                    order.update { $0.append("init") }
                    opened.signal()
                }),
            .ok)
        XCTAssertTrue(opened.arrives())
        XCTAssertEqual(order.value, ["deleted"] + [String](repeating: "settled", count: 10) + ["init"])
    }

    func testDeletionsOfClosedStoresDoNotCountAgainstTheCapAndInitsCannotPassIt() {
        let executors = MachineExecutors(capacity: 8, maxMachines: 2)
        XCTAssertEqual(executors.submit("@a:x", "D", opens: true, task: {}), .ok)
        XCTAssertEqual(executors.submit("@b:x", "D", opens: true, task: {}), .ok)
        // At the cap, a deletion of a never-opened store still runs.
        let ran = Shared(false)
        XCTAssertTrue(executors.retire("@n:x", "D", timeout: 5) { ran.value = true })
        XCTAssertTrue(ran.value)
        // Stuck deletions occupy no place either.
        let release = DispatchSemaphore(value: 0)
        for number in 0..<5 {
            XCTAssertFalse(executors.retire("@s:x", "D\(number)", timeout: 0.01) { _ = release.arrives() })
        }
        XCTAssertEqual(executors.submit("@c:x", "D", opens: true, task: {}), .tooManyMachines)
        XCTAssertTrue(executors.retire("@a:x", "D", timeout: 5) {})
        XCTAssertEqual(executors.submit("@c:x", "D", opens: true, task: {}), .ok)
        XCTAssertEqual(executors.submit("@d:x", "D", opens: true, task: {}), .tooManyMachines)
        for _ in 0..<5 {
            release.signal()
        }
    }

    func testNoTwoQueuesEverWorkOnTheSameStore() {
        let executors = MachineExecutors(capacity: 64, maxMachines: 8)
        let users = ["@a:x", "@b:x", "@c:x"]
        let inFlight = Shared<[String: Int]>([:])
        let overlap = Shared(false)
        var generator = SystemRandomNumberGenerator()
        let rounds = (0..<200).map { _ in
            (user: users.randomElement(using: &generator) ?? "@a:x", operation: Int.random(in: 0..<4, using: &generator),
             sleep: Double(Int.random(in: 0..<3, using: &generator)) / 1000)
        }
        DispatchQueue.concurrentPerform(iterations: rounds.count) { index in
            let round = rounds[index]
            let key = self.key(round.user)
            let work = {
                inFlight.update {
                    $0[key, default: 0] += 1
                    if $0[key, default: 0] > 1 { overlap.value = true }
                }
                Thread.sleep(forTimeInterval: round.sleep)
                inFlight.update { $0[key, default: 0] -= 1 }
            }
            switch round.operation {
            case 0, 1: _ = executors.submit(round.user, "D", opens: round.operation == 0, task: work)
            case 2: _ = executors.retire(round.user, "D", timeout: 2, task: work)
            default: _ = executors.ifIdle(key, work)
            }
        }
        // Let queued work finish.
        for user in users {
            _ = executors.retire(user, "D", timeout: 5) {}
        }
        XCTAssertFalse(overlap.value, "two queues worked on one store at once")
    }
}
