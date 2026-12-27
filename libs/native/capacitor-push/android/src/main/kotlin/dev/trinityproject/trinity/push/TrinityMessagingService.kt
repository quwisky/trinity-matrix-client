package dev.trinityproject.trinity.push

import android.app.ActivityManager
import com.capacitorjs.plugins.pushnotifications.MessagingService
import com.google.firebase.messaging.RemoteMessage

/**
 * Replaces the push plugin's MessagingService: this module's manifest declares it and the
 * host app's manifest removes the plugin's. With Trinity's page on screen the plugin handles
 * the message exactly as before, and the running app's notification policy decides what shows.
 * Otherwise, also during a call in the background, Trinity renders the gateway's data-only
 * device-render push itself: the policy leaves a hidden page's messages to it. Token callbacks
 * stay the plugin's.
 */
class TrinityMessagingService : MessagingService() {
    override fun onMessageReceived(remoteMessage: RemoteMessage) {
        if (pagesOnScreen.any()) {
            super.onMessageReceived(remoteMessage)
            return
        }
        DevicePushHandler(applicationContext).handle(remoteMessage.data, remoteMessage.messageId)
    }
}

/**
 * Whether an activity is visible or a foreground service runs, as one does during a call. Android
 * reports no difference between the two here.
 */
internal fun processInForeground(): Boolean {
    val info = ActivityManager.RunningAppProcessInfo()
    ActivityManager.getMyMemoryState(info)
    return info.importance <= ActivityManager.RunningAppProcessInfo.IMPORTANCE_VISIBLE
}
