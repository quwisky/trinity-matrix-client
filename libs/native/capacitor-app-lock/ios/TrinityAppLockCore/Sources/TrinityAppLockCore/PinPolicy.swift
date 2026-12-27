import Foundation

/// A clock reading: wall-clock epoch milliseconds and seconds since boot, sleep included.
public struct PinClockReading: Equatable {
    public let nowMs: Double
    public let uptimeS: Double

    public init(nowMs: Double, uptimeS: Double) {
        self.nowMs = nowMs
        self.uptimeS = uptimeS
    }
}

public struct PinFailureState: Codable, Equatable {
    public var failures: Int
    public var failureAtMs: Double?
    public var failureUptimeS: Double?

    public init(failures: Int, failureAtMs: Double?, failureUptimeS: Double?) {
        self.failures = failures
        self.failureAtMs = failureAtMs
        self.failureUptimeS = failureUptimeS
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
    /// Both deadlines must pass, so moving the wall clock forward ends nothing early and
    /// moving it back keeps the wait. A reboot shows only while uptime is lower than at the
    /// failure: then the wall clock alone counts. Later in that boot it cannot be told apart
    /// from a clock set forward, so the uptime wait counts. A failure count without its
    /// instants is refused when the record is decoded (PinVerifier), as Electron's
    /// decodePinRecord does, so it never gets here.
    public static func nextAttemptAt(_ state: PinFailureState, at clock: PinClockReading) -> Double? {
        let wait = Double(waitSeconds(afterFailures: state.failures))
        guard wait > 0, let failureAt = state.failureAtMs, let failureUptime = state.failureUptimeS else {
            return nil
        }
        let rebooted = clock.uptimeS < failureUptime
        let uptimeLeftS = rebooted ? 0 : wait - (clock.uptimeS - failureUptime)
        let deadline = max(failureAt + wait * 1000, clock.nowMs + (uptimeLeftS * 1000).rounded(.up))
        return deadline > clock.nowMs ? deadline : nil
    }
}
