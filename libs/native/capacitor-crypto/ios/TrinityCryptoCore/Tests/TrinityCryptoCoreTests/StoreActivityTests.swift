import Foundation
import XCTest
@testable import TrinityCryptoCore

final class StoreActivityTests: XCTestCase {
    /// The system's side: grants each request on a thread of its own and counts those held.
    private final class System {
        private let lock = NSLock()
        private var requestCount = 0
        private var heldCount = 0
        private var blocks: [(Bool) -> Void] = []

        var requests: Int { lock.withLock { requestCount } }
        var held: Int { lock.withLock { heldCount } }

        func acquire(_ reason: String, _ block: @escaping (Bool) -> Void) {
            lock.withLock {
                requestCount += 1
                blocks.append(block)
            }
            Thread.detachNewThread {
                self.lock.withLock { self.heldCount += 1 }
                block(false)
                self.lock.withLock { self.heldCount -= 1 }
            }
        }

        func expireLast() {
            let block = lock.withLock { blocks.last }
            block?(true)
        }
    }

    private func eventually(_ condition: @escaping () -> Bool) -> Bool {
        for _ in 0..<400 {
            if condition() { return true }
            Thread.sleep(forTimeInterval: 0.005)
        }
        return condition()
    }

    func testTheActivityIsHeldThroughACallAndGivenUpAMomentAfterTheLast() {
        let system = System()
        let activity = StoreActivity(linger: 0.05, acquire: system.acquire)

        let answer = activity.run { () -> Int in
            XCTAssertTrue(eventually { system.held == 1 })
            return 7
        }

        XCTAssertEqual(answer, 7)
        // Still held right after the call: the crate's own write comes now.
        XCTAssertEqual(system.held, 1)
        XCTAssertTrue(eventually { system.held == 0 })
        XCTAssertEqual(system.requests, 1)
    }

    func testCallsCloseTogetherShareOneActivity() {
        let system = System()
        let activity = StoreActivity(linger: 0.2, acquire: system.acquire)

        activity.run {}
        activity.run {}
        activity.run {}

        XCTAssertEqual(system.requests, 1)
        XCTAssertTrue(eventually { system.held == 0 })
    }

    func testACallAfterTheSystemTookTheActivityBackAsksAgain() {
        let system = System()
        let activity = StoreActivity(linger: 5, acquire: system.acquire)
        activity.run {}
        XCTAssertTrue(eventually { system.held == 1 })

        system.expireLast()

        XCTAssertTrue(eventually { system.held == 0 })
        activity.run {}
        XCTAssertEqual(system.requests, 2)
    }
}
