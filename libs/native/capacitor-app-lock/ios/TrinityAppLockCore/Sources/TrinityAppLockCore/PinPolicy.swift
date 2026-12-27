import Foundation

/// A clock reading: wall-clock epoch milliseconds, seconds since boot (sleep included) and
/// which boot it is: `bootId` differs for every boot and is nil where it cannot be read.
public struct PinClockReading: Equatable {
    public let nowMs: Double
    public let uptimeS: Double
    public let bootId: String?

    public init(nowMs: Double, uptimeS: Double, bootId: String?) {
        self.nowMs = nowMs
        self.uptimeS = uptimeS
        self.bootId = bootId
    }
}

public struct PinFailureState: Codable, Equatable {
    public var failures: Int
    public var failureAtMs: Double?
    public var failureUptimeS: Double?
    public var failureBootId: String?

    public init(failures: Int, failureAtMs: Double?, failureUptimeS: Double?, failureBootId: String?) {
        self.failures = failures
        self.failureAtMs = failureAtMs
        self.failureUptimeS = failureUptimeS
        self.failureBootId = failureBootId
    }
}

/// Trinity's PIN rules, mirrored by electron/src/app-lock-pin.ts and the Kotlin `PinPolicy`.
/// All of them run native/app-lock/pin-policy-cases.json; change the fixture and every host
/// together.
public enum PinPolicy {
    private static let waitsFromFifth = [30, 60, 300, 900]
    private static let longestWait = 3600

    /// 4–16 ASCII digits, the whole string. Unicode digits are refused, never normalised.
    public static func isValid(_ pin: String) -> Bool {
        let scalars = pin.unicodeScalars
        guard (4...16).contains(scalars.count) else { return false }
        return scalars.allSatisfy { $0.value >= 0x30 && $0.value <= 0x39 }
    }

    public static func waitSeconds(afterFailures failures: Int) -> Int {
        guard failures >= 5 else { return 0 }
        let index = failures - 5
        return index < waitsFromFifth.count ? waitsFromFifth[index] : longestWait
    }

    /// When the running wait ends, on the wall clock's scale; nil when an attempt is allowed.
    /// Time since boot decides, so moving the wall clock neither ends a wait early nor
    /// lengthens it. While uptime is lower than at the failure, the wall clock can end the
    /// wait too. Later in that boot uptime alone counts: all of it when the boot id tells of a
    /// reboot, else only what passed the failure's uptime. A failure count without its
    /// instants is refused when the record is decoded (PinVerifier), as Electron's
    /// decodePinRecord does, so it never gets here.
    public static func nextAttemptAt(_ state: PinFailureState, at clock: PinClockReading) -> Double? {
        let wait = Double(waitSeconds(afterFailures: state.failures))
        guard wait > 0, let failureAt = state.failureAtMs, let failureUptime = state.failureUptimeS else {
            return nil
        }
        let uptimeIsLower = clock.uptimeS < failureUptime
        var bootIdChanged = false
        if let failureBoot = state.failureBootId, let boot = clock.bootId {
            bootIdChanged = failureBoot != boot
        }
        let rebooted = uptimeIsLower || bootIdChanged
        let elapsedS = clock.uptimeS - (rebooted ? 0 : failureUptime)
        let uptimeLeftMs = ((wait - elapsedS) * 1000).rounded(.up)
        let wallLeftMs = failureAt + wait * 1000 - clock.nowMs
        let leftMs = uptimeIsLower ? min(uptimeLeftMs, wallLeftMs) : uptimeLeftMs
        return leftMs > 0 ? clock.nowMs + leftMs : nil
    }
}
