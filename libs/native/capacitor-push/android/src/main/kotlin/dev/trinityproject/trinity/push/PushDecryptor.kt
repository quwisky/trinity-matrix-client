package dev.trinityproject.trinity.push

import android.content.Context
import dev.trinityproject.trinity.crypto.PushDecryption
import org.json.JSONObject

/** Reads an encrypted event on the account's crypto machine; null when it cannot. */
fun interface PushDecryptor {
    fun decrypt(accountId: String, deviceId: String, roomId: String, event: JSONObject, deadline: Deadline): JSONObject?
}

/** The machine the app's crypto plugin uses: keys already stored, no sync, nothing created. */
class NativePushDecryptor(private val context: Context) : PushDecryptor {
    override fun decrypt(accountId: String, deviceId: String, roomId: String, event: JSONObject, deadline: Deadline): JSONObject? =
        PushDecryption.read(context, accountId, deviceId, roomId, event.toString(), deadline.remainingMillis())
            .event?.let(::JSONObject)
}
