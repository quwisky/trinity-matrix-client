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

    func testTheAppIsPresentForTheWindowAfterItsLastCall() {
        let app = presence()
        let other = presence()
        XCTAssertFalse(other.isPresent)

        app.mark()

        XCTAssertTrue(other.isPresent)
        time += AppPresence.window - 1
        XCTAssertTrue(other.isPresent)
        time += 1
        XCTAssertFalse(other.isPresent)
    }

    func testNoMarkIsWrittenBetweenLeavingTheForegroundAndComingBack() {
        let app = presence()
        app.mark()

        app.clear()
        XCTAssertFalse(presence().isPresent)
        app.mark()
        XCTAssertFalse(presence().isPresent)

        // Within the ten seconds of the last write: back in the foreground it is written anyway.
        time += 1
        app.resume()
        app.mark()
        XCTAssertTrue(presence().isPresent)
    }

    func testTheAppIsRunningForTheWindowAfterItsLastCallInTheBackgroundToo() {
        let app = presence()
        XCTAssertFalse(presence().isRunning)

        app.clear()
        app.mark()

        XCTAssertFalse(presence().isPresent)
        XCTAssertTrue(presence().isRunning)
        time += AppPresence.window
        XCTAssertFalse(presence().isRunning)
    }

    func testCallsCloseTogetherWriteTheMarkOnce() throws {
        let app = presence()
        let file = app.file
        app.mark()
        let first = try String(contentsOf: file, encoding: .utf8)

        time += AppPresence.writeEvery - 1
        app.mark()
        XCTAssertEqual(try String(contentsOf: file, encoding: .utf8), first)

        time += 1
        app.mark()
        XCTAssertNotEqual(try String(contentsOf: file, encoding: .utf8), first)
    }

    func testAMarkFromTheFutureOrUnreadableIsNoPresence() throws {
        let file = presence().file
        try Data("not a time".utf8).write(to: file)
        XCTAssertFalse(presence().isPresent)

        try Data(String(time.timeIntervalSince1970 + 60).utf8).write(to: file)
        XCTAssertFalse(presence().isPresent)
    }
}
