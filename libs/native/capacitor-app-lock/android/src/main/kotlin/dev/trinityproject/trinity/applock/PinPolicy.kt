package dev.trinityproject.trinity.applock

import kotlin.math.ceil

/**
 * Wall-clock epoch milliseconds, seconds since boot (deep sleep included) and which boot it is:
 * `bootId` differs for every boot and is null where it cannot be read.
 */
data class PinClockReading(val nowMs: Double, val uptimeS: Double, val bootId: String?)

/**
 * A record's failure count, and the two instants and the boot of its latest failure. The count is a Long
 * because Electron and Swift bound it by Number.MAX_SAFE_INTEGER, not by 32 bits.
 */
data class PinFailureState(
    val failures: Long,
    val failureAtMs: Double?,
    val failureUptimeS: Double?,
    val failureBootId: String?,
)

/**
 * Trinity's PIN rules, mirrored by electron/src/app-lock-pin.ts and the Swift `PinPolicy`.
 * All run native/app-lock/pin-policy-cases.json; change the fixture and every host together.
 */
object PinPolicy {
    private val WAITS_FROM_FIFTH = intArrayOf(30, 60, 300, 900)
    private const val LONGEST_WAIT = 3600

    /**
     * 4–16 ASCII digits, the whole string. Unicode digits are refused, never normalised:
     * `length` counts UTF-16 units, and any unit outside '0'..'9' fails the second check.
     */
    fun isValid(pin: String): Boolean = pin.length in 4..16 && pin.all { it in '0'..'9' }

    fun waitSeconds(failures: Long): Int {
        if (failures < 5) return 0
        val index = failures - 5
        return if (index < WAITS_FROM_FIFTH.size) WAITS_FROM_FIFTH[index.toInt()] else LONGEST_WAIT
    }

    /**
     * When the running wait ends, on the wall clock's scale; null when an attempt is allowed.
     * Time since boot decides, so moving the wall clock neither ends a wait early nor
     * lengthens it. While uptime is lower than at the failure, the wall clock can end the
     * wait too. Later in that boot uptime alone counts: all of it when the boot id tells of a
     * reboot, else only what passed the failure's uptime. A failure count without its
     * instants is refused when the record is decoded (PinRecord), as Electron's
     * decodePinRecord does, so it never gets here.
     */
    fun nextAttemptAt(state: PinFailureState, clock: PinClockReading): Double? {
        val wait = waitSeconds(state.failures).toDouble()
        val failureAt = state.failureAtMs
        val failureUptime = state.failureUptimeS
        if (wait == 0.0 || failureAt == null || failureUptime == null) return null
        val uptimeIsLower = clock.uptimeS < failureUptime
        val bootIdChanged =
            state.failureBootId != null && clock.bootId != null && state.failureBootId != clock.bootId
        val rebooted = uptimeIsLower || bootIdChanged
        val elapsedS = clock.uptimeS - (if (rebooted) 0.0 else failureUptime)
        val uptimeLeftMs = ceil((wait - elapsedS) * 1000)
        val wallLeftMs = failureAt + wait * 1000 - clock.nowMs
        val leftMs = if (uptimeIsLower) minOf(uptimeLeftMs, wallLeftMs) else uptimeLeftMs
        return if (leftMs > 0) clock.nowMs + leftMs else null
    }
}
