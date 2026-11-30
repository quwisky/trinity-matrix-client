import Foundation
import XCTest
@testable import TrinityCryptoCore

final class AppPresenceTests: XCTestCase {
    private var root: URL!
    private var time = Date(timeIntervalSince1970: 1_000_000)

    override func setUpWithError() throws {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("trinity-presence-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        root = directory.appendingPathComponent("crypto")
    }

    override func tearDownWithError() throws {
        try FileManager.default.removeItem(at: root.deletingLastPathComponent())
    }

    private func presence() -> AppPresence {
        AppPresence(root: root) { self.time }
    }

    func testTheAppIsPresentAndRunningForTheWindowAfterItsLastBeat() {
        let app = presence()
        let other = presence()
        XCTAssertFalse(other.isPresent)
        XCTAssertFalse(other.isRunning)

        app.beat()

        XCTAssertTrue(other.isPresent)
        XCTAssertTrue(other.isRunning)
        time += AppPresence.window - 1
        XCTAssertTrue(other.isPresent)
        XCTAssertTrue(other.isRunning)
        time += 1
        XCTAssertFalse(other.isPresent)
        XCTAssertFalse(other.isRunning)
    }

    func testInTheBackgroundTheAppIsRunningAndNotPresent() {
        let app = presence()
        app.beat()

        app.clear()
        XCTAssertFalse(presence().isPresent)
        app.beat()
        XCTAssertFalse(presence().isPresent)
        XCTAssertTrue(presence().isRunning)

        // Coming back writes the mark at once, without waiting for the next beat.
        app.resume()
        XCTAssertTrue(presence().isPresent)
    }

    func testAStartedPresenceWritesItsMarksWithoutACall() {
        let app = AppPresence(root: root)
        app.start()

        let written = expectation(description: "marks written")
        DispatchQueue.global().async {
            while !(AppPresence(root: self.root).isPresent && AppPresence(root: self.root).isRunning) {
                usleep(10_000)
            }
            written.fulfill()
        }
        withExtendedLifetime(app) { wait(for: [written], timeout: 5) }
    }

    func testAMarkFromTheFutureOrUnreadableIsNoPresence() throws {
        let file = presence().file
        try Data("not a time".utf8).write(to: file)
        XCTAssertFalse(presence().isPresent)

        try Data(String(time.timeIntervalSince1970 + 60).utf8).write(to: file)
        XCTAssertFalse(presence().isPresent)
    }
}
