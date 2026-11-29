package dev.trinityproject.trinity.push

import android.content.Context
import dev.trinityproject.trinity.crypto.PushDecryption
import org.json.JSONObject

/** What the machine made of an event: [event] when it read it, [missingKey] when it lacks the key. */
data class PushReading(val event: JSONObject?, val missingKey: Boolean = false)

/** The account's crypto machine, as the push uses it. */
interface PushDecryptor {
    fun read(accountId: String, deviceId: String, roomId: String, event: JSONObject, deadline: Deadline): PushReading

    /** False while the app's own client runs in this process: its sync reads the to-device messages. */
    fun mayCatchUp(): Boolean

    /** Gives the machine pending to-device messages; false when it did not take them. */
    fun receive(accountId: String, deviceId: String, pending: PendingToDevice, deadline: Deadline): Boolean
}

/** The machine the app's crypto plugin uses: nothing created, nothing sent, nothing acknowledged. */
class NativePushDecryptor(private val context: Context) : PushDecryptor {
    override fun read(accountId: String, deviceId: String, roomId: String, event: JSONObject, deadline: Deadline): PushReading {
        val reading = PushDecryption.read(context, accountId, deviceId, roomId, event.toString(), deadline.remainingMillis())
        return PushReading(reading.event?.let(::JSONObject), reading.missingKey)
    }

    override fun mayCatchUp(): Boolean = !PushDecryption.appRuns()

    override fun receive(accountId: String, deviceId: String, pending: PendingToDevice, deadline: Deadline): Boolean =
        PushDecryption.receiveToDevice(
            context,
            accountId,
            deviceId,
            pending.events,
            pending.oneTimeKeyCounts,
            deadline.remainingMillis(),
        )
}
