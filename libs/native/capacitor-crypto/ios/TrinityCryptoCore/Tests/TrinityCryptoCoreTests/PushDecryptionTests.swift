import Foundation
import XCTest
@testable import TrinityCryptoCore

private let user = "@a:example.org"
private let device = "DEVICE"
private let room = "!room:example.org"
private let event = #"{"type":"m.room.encrypted","sender":"@carol:example.org","content":{"ciphertext":"…"}}"#
private let decrypted = #"{"type":"m.room.message","content":{}}"#

private func json(_ value: Any) -> String {
    String(decoding: try! JSONSerialization.data(withJSONObject: value), as: UTF8.self)
}

/// The batch's answers: `decrypt`, then the sender's identity (known unless given).
private func answers(_ decrypt: [String: Any], identity: Any = ["masterKey": "{}"]) -> [[String: Any]] {
    [["result": [String: Any]()], ["result": false], decrypt, ["result": identity]]
}

/// A decrypted event whose lax shield has `color` (0 red, 1 grey, 2 none).
private func shielded(_ color: Int, code: Int? = 5) -> [String: Any] {
    var lax: [String: Any] = ["color": color]
    if let code { lax["code"] = code }
    let shieldState: [String: Any] = ["lax": lax, "strict": ["color": 0]]
    let result: [String: Any] = ["event": decrypted, "shieldState": shieldState]
    return ["result": result]
}

private func failure(_ code: String, detail: Int? = nil) -> [String: Any] {
    var error: [String: Any] = ["code": code]
    if let detail { error["details"] = ["code": detail] }
    return ["error": error]
}

private func megolmError(_ detail: Int) -> [String: Any] {
    failure("MegolmDecryptionError", detail: detail)
}

private let failed = failure("StoreError")

/// The crate as the push sees it: records what it was called with and gives `answer`.
private final class FakeNative {
    var requests: [String] = []
    var answer = json(answers(shielded(2)))
    var storePath: String?
    var keyDuringCall: [UInt8]?

    func call(
        _ userId: String, _ deviceId: String, _ request: String, _ path: String, _ key: UnsafeBufferPointer<UInt8>
    ) -> String {
        requests.append(request)
        storePath = path
        keyDuringCall = Array(key)
        return answer
    }
}

/// Android's PushDecryptionTest, without what iOS has no part in: the app's machine queue (the
/// extension is a process of its own) and a timeout (the crate bounds the wait for the lease).
final class PushDecryptionTests: StoreTestCase {
    private let keychain = FakeKeychain()
    private lazy var keys = StoreKeys(keychain: keychain, disk: TestDisk())
    private let crate = FakeNative()

    /// A store as the app left it: its Keychain key and its database.
    @discardableResult
    private func appStore() throws -> [UInt8] {
        let key = try keys.getOrCreate(root: root, directory: path(user, device))
        try store(user, device)
        return key
    }

    private func read(_ eventJson: String = event) -> PushDecryption.Reading {
        PushDecryption(storeKeys: keys, root: root, nativeCall: crate.call)
            .read(userId: user, deviceId: device, roomId: room, eventJson: eventJson)
    }

    private func read(answering answer: Any) -> PushDecryption.Reading {
        crate.answer = json(answer)
        return read()
    }

    private let nothing = PushDecryption.Reading.nothing

    func testADeviceWithoutAStoreIsNeverOpened() {
        XCTAssertEqual(read(), nothing)
        XCTAssertTrue(crate.requests.isEmpty, "native never called")
        XCTAssertFalse(exists(support), "no file created")
        XCTAssertTrue(keychain.items.isEmpty, "no key made")
    }

    func testAKeyWithoutAStoreOrAStoreWithoutItsKeyIsNotOpened() throws {
        try appStore()
        let items = keychain.items
        try FileManager.default.removeItem(at: path(user, device))
        XCTAssertEqual(read(), nothing)
        XCTAssertFalse(exists(path(user, device)), "no store made")

        try store(user, device)
        keychain.items = [:]
        XCTAssertEqual(read(), nothing)
        XCTAssertTrue(keychain.items.isEmpty, "no key made")

        keychain.items = items
        keychain.failing = true
        XCTAssertEqual(read(), nothing)
        XCTAssertTrue(crate.requests.isEmpty, "native never called")
    }

    func testDecryptsWithTheStoresPathAndKey() throws {
        let key = try appStore()
        XCTAssertEqual(read(), PushDecryption.Reading(event: decrypted, missingKey: false))
        XCTAssertEqual(crate.storePath, path(user, device).path)
        XCTAssertEqual(crate.keyDuringCall, key)
        XCTAssertEqual(key.count, 32)

        XCTAssertEqual(crate.requests.count, 1)
        let batch = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(crate.requests[0].utf8)) as? [[String: Any]])
        XCTAssertEqual(
            batch.map { $0["method"] as? String },
            ["init", "roomKeyRequestsEnabled", "decryptRoomEvent", "getIdentity"])
        for call in batch {
            XCTAssertEqual(call["userId"] as? String, user)
            XCTAssertEqual(call["deviceId"] as? String, device)
        }
        XCTAssertNil(batch[0]["params"])
        // matrix-js-sdk switches them off after its own init; a machine the push opened must
        // not ask either. A boolean, which the crate refuses as a number.
        XCTAssertTrue(crate.requests[0].contains(#""params":{"enabled":false}"#))
        let params = try XCTUnwrap(batch[2]["params"] as? [String: Any])
        XCTAssertEqual(params.count, 3)
        XCTAssertEqual(params["event"] as? String, event, "the event stays a JSON string")
        XCTAssertEqual(params["roomId"] as? String, room)
        // The crate's spelling (settings.rs), untrusted as matrix-js-sdk uses for the timeline.
        XCTAssertEqual(params["decryptionSettings"] as? [String: Int], ["sender_device_trust_requirement": 0])
        XCTAssertEqual(batch[3]["params"] as? [String: String], ["userId": "@carol:example.org"])
    }

    private func receive(_ events: String = #"[{"type":"m.room.encrypted"}]"#, counts: String = #"{"signed_curve25519":50}"#) -> Bool {
        PushDecryption(storeKeys: keys, root: root, nativeCall: crate.call)
            .receiveToDevice(userId: user, deviceId: device, toDeviceEvents: events, oneTimeKeyCounts: counts)
    }

    func testGivesTheMachineToDeviceMessagesAsTextAndSendsNothing() throws {
        try appStore()
        crate.answer = json([["result": [String: Any]()], ["result": false], ["result": [String: Any]()]])

        XCTAssertTrue(receive())

        let batch = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(crate.requests[0].utf8)) as? [[String: Any]])
        XCTAssertEqual(
            batch.map { $0["method"] as? String }, ["init", "roomKeyRequestsEnabled", "receiveSyncChanges"])
        let params = try XCTUnwrap(batch[2]["params"] as? [String: Any])
        XCTAssertEqual(params["toDeviceEvents"] as? String, #"[{"type":"m.room.encrypted"}]"#)
        XCTAssertEqual(params["oneTimeKeysCounts"] as? [String: Int], ["signed_curve25519": 50])
        XCTAssertEqual(params["changedDevices"] as? [String: [String]], ["changed": [], "left": []])
    }

    func testToDeviceMessagesAreNotTakenWithoutAStoreOrWhenTheCrateFails() throws {
        XCTAssertFalse(receive())
        XCTAssertTrue(crate.requests.isEmpty, "native never called")

        try appStore()
        crate.answer = json([["result": [String: Any]()], ["result": false], failed])
        XCTAssertFalse(receive())
        crate.answer = "not JSON"
        XCTAssertFalse(receive())
        XCTAssertFalse(receive(counts: "not JSON"))
        XCTAssertFalse(receive(counts: "[]"))
    }

    func testARedShieldGivesNothing() throws {
        try appStore()
        // A device its owner did not sign, or a sender the session does not belong to.
        XCTAssertEqual(read(answering: answers(shielded(0))), nothing)
        XCTAssertEqual(read(answering: answers(shielded(1))).event, decrypted)
    }

    func testAnUnsignedDeviceIsReadOnlyWhenItsOwnerHasNoIdentityToSignWith() throws {
        try appStore()
        let unsigned = shielded(0, code: 2)
        // No cross-signing: nothing the device could have been signed with, as in the app.
        XCTAssertEqual(read(answering: answers(unsigned, identity: NSNull())).event, decrypted)
        // Its owner cross-signs: a device they did not sign may be one a server added.
        XCTAssertEqual(read(answering: answers(unsigned)), nothing)
        // Another red shield (a sender the session does not belong to) is never read.
        XCTAssertEqual(read(answering: answers(shielded(0), identity: NSNull())), nothing)
    }

    func testAShieldWithoutACodeIsRead() throws {
        try appStore()
        // The crate's None shield, as for a verified sender.
        XCTAssertEqual(read(answering: answers(shielded(2, code: nil))).event, decrypted)
    }

    func testAnErrorInAnyAnswerOrAShortAnswerGivesNothing() throws {
        try appStore()
        var identityFailed = answers(shielded(0, code: 2))
        identityFailed[3] = failed
        XCTAssertEqual(read(answering: identityFailed), nothing)
        var requestsNotSwitchedOff = answers(shielded(2))
        requestsNotSwitchedOff[1] = failed
        XCTAssertEqual(read(answering: requestsNotSwitchedOff), nothing)
        // The decrypt answer alone would read as success.
        var notOpened = answers(shielded(2))
        notOpened[0] = failed
        XCTAssertEqual(read(answering: notOpened), nothing)
        XCTAssertEqual(read(answering: Array(answers(shielded(2)).prefix(3))), nothing)
        for unreadable in ["not JSON", "", "{}"] {
            crate.answer = unreadable
            XCTAssertEqual(read(), nothing, unreadable)
        }
    }

    func testAnEventWithoutASenderIsNotSent() throws {
        try appStore()
        XCTAssertEqual(read(#"{"type":"m.room.encrypted"}"#), nothing)
        XCTAssertEqual(read("not JSON"), nothing)
        XCTAssertTrue(crate.requests.isEmpty)
    }

    func testAnAnswerWithoutAShieldGivesNothing() throws {
        try appStore()
        XCTAssertEqual(read(answering: answers(["result": ["event": decrypted]])), nothing)
    }

    func testABuildWithoutTheLibraryGivesNothing() throws {
        try appStore()
        let withoutLibrary = PushDecryption(storeKeys: keys, root: root, nativeCall: nil)
        XCTAssertEqual(withoutLibrary.read(userId: user, deviceId: device, roomId: room, eventJson: event), nothing)
    }

    func testAMissingKeyIsReportedAsSuch() throws {
        try appStore()
        for detail in [0, 1] {
            XCTAssertEqual(
                read(answering: answers(megolmError(detail))),
                PushDecryption.Reading(event: nil, missingKey: true), "details.code \(detail)")
        }
    }

    func testAnotherDecryptionErrorIsNotAMissingKey() throws {
        try appStore()
        // Another answer failed too: the machine is not in a state a catch-up would mend.
        var notOpened = answers(megolmError(0))
        notOpened[0] = failed
        var identityFailed = answers(megolmError(0))
        identityFailed[3] = failed
        let others: [[[String: Any]]] = [
            answers(megolmError(3)),
            answers(megolmError(6)),
            answers(failure("MegolmDecryptionError")),
            answers(failure("StoreError", detail: 0)),
            notOpened,
            identityFailed,
            answers(shielded(0)),
        ]
        for other in others {
            XCTAssertEqual(read(answering: other), nothing, json(other))
        }
        XCTAssertEqual(crate.requests.count, others.count)
    }

    func testNothingReadIsNotAMissingKey() {
        crate.answer = json(answers(megolmError(0)))
        XCTAssertFalse(read().missingKey, "no store")
    }
}
