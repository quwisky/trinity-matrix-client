import Foundation
import XCTest
@testable import TrinityCryptoCore

/// A Keychain in memory. `failing` answers every call as a Keychain that cannot be reached.
final class FakeKeychain: StoreKeychain {
    private let lock = NSLock()
    private var stored: [String: [UInt8]] = [:]
    var failing = false
    var failingDeleteAll = false
    /// Runs inside `save`, before the item is stored.
    var saving: () -> Void = {}

    var items: [String: [UInt8]] {
        get { lock.withLock { stored } }
        set { lock.withLock { stored = newValue } }
    }

    func read(_ account: String) throws -> [UInt8]? {
        try reach()
        return items[account]
    }

    func save(_ account: String, _ key: [UInt8]) throws {
        try reach()
        saving()
        lock.withLock { stored[account] = key }
    }

    func delete(_ account: String) throws {
        try reach()
        lock.withLock { stored[account] = nil }
    }

    func deleteAll() throws {
        if failing || failingDeleteAll { throw StoreError.keychainUnreachable }
        items = [:]
    }

    func accounts() throws -> [String] {
        try reach()
        return Array(items.keys)
    }

    private func reach() throws {
        if failing { throw StoreError.keychainUnreachable }
    }
}

/// The real disk, except for the paths in `failing`, which cannot be statted.
final class TestDisk: StoreDisk {
    var failing: Set<String> = []

    func exists(_ url: URL) throws -> Bool {
        if failing.contains(url.path) { throw StoreError.disk }
        return try SystemDisk().exists(url)
    }
}

/// A value several queues write.
final class Shared<Value> {
    private let lock = NSLock()
    private var stored: Value

    init(_ value: Value) {
        stored = value
    }

    var value: Value {
        get { lock.withLock { stored } }
        set { lock.withLock { stored = newValue } }
    }

    func update(_ change: (inout Value) -> Void) {
        lock.withLock { change(&stored) }
    }
}

extension DispatchSemaphore {
    /// Whether it was signalled within five seconds.
    func arrives() -> Bool {
        wait(timeout: .now() + 5) == .success
    }
}

class StoreTestCase: XCTestCase {
    /// `<Application Support>` of a test: a directory of its own, removed afterwards.
    var support = URL(fileURLWithPath: NSTemporaryDirectory())
    var root: URL { CryptoStores.root(support) }

    override func setUp() {
        support = FileManager.default.temporaryDirectory
            .appendingPathComponent("trinity-crypto-\(UUID().uuidString)", isDirectory: true)
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: support)
    }

    func path(_ userId: String, _ deviceId: String) -> URL {
        CryptoStores.directory(root, userId, deviceId)
    }

    /// A store on disk, as the crate leaves one: its directory and SQLite's file.
    @discardableResult
    func store(_ userId: String, _ deviceId: String) throws -> URL {
        let url = path(userId, deviceId)
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        try Data().write(to: url.appendingPathComponent("matrix-sdk-crypto.sqlite3"))
        return url
    }

    func exists(_ url: URL) -> Bool {
        FileManager.default.fileExists(atPath: url.path)
    }
}
