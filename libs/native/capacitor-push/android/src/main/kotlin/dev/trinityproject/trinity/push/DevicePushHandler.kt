package dev.trinityproject.trinity.push

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.Person
import androidx.core.content.ContextCompat

/** How one push is shown under App lock's Notification text. */
enum class DevicePresentation { FULL, FULL_WITH_GENERIC_PUBLIC, GENERIC_ONLY }

/** An unknown mode hides everything. */
fun devicePresentation(mode: String): DevicePresentation = when (mode) {
    NotificationTextMode.SHOW -> DevicePresentation.FULL
    NotificationTextMode.HIDE_ON_LOCK_SCREEN -> DevicePresentation.FULL_WITH_GENERIC_PUBLIC
    else -> DevicePresentation.GENERIC_ONLY
}

/**
 * The presentation the store's mirror asks for; a store fault hides everything, and so does
 * [accountId] having left the store (signed out) while its push resolved.
 */
fun presentationFor(store: HandoffReader, accountId: String?): DevicePresentation {
    val reader = BoundedPushResolver.FaultTolerantReader(store)
    if (accountId != null && reader.account(accountId) == null) return DevicePresentation.GENERIC_ONLY
    return devicePresentation(reader.notificationText())
}

/** The module's string resources in the device's language. */
fun pushText(context: Context): PushText = PushText(
    newMessage = context.getString(R.string.trinity_push_new_message),
    expiredToken = context.getString(R.string.trinity_push_expired_token),
    encryptedMessage = context.getString(R.string.trinity_push_encrypted_message),
    sentImage = context.getString(R.string.trinity_push_sent_image),
    sentVideo = context.getString(R.string.trinity_push_sent_video),
    sentAudio = context.getString(R.string.trinity_push_sent_audio),
    sentFile = context.getString(R.string.trinity_push_sent_file),
    sharedLocation = context.getString(R.string.trinity_push_shared_location),
    sentSticker = context.getString(R.string.trinity_push_sent_sticker),
    spoiler = context.getString(R.string.trinity_push_spoiler),
    spoilerReason = context.getString(R.string.trinity_push_spoiler_reason),
)

/**
 * Posts, updates or cancels the notification for one device-rendered push: one
 * MessagingStyle notification per account and room on the `messages` channel, newer
 * messages appended to it. Resolution is bounded by one total 8 s budget (see
 * [BoundedPushResolver]). Logs nothing about the push.
 */
class DevicePushHandler(
    private val context: Context,
    private val handoff: HandoffReader = PushHandoffStore(context),
    private val text: PushText = pushText(context),
    private val resolver: BoundedPushResolver = BoundedPushResolver(
        handoff,
        HttpMatrixApi(),
        TokenRefresher.fromContext(context),
        decryptor = NativePushDecryptor(context),
        text = text,
        shownRooms = { accountId -> deliveredRooms(context, accountId) },
        mayCatchUp = { !processInForeground() },
    ),
) {
    fun handle(data: Map<String, String>, messageId: String?) {
        val compat = NotificationManagerCompat.from(context)
        when (val outcome = resolver.resolve(data)) {
            is PushOutcome.Post -> post(compat, outcome, messageId)
            is PushOutcome.CancelRooms -> for (roomId in outcome.roomIds) {
                val key = roomNotificationKey(outcome.accountId, roomId)
                compat.cancel(key.tag, key.id)
            }
            PushOutcome.Ignore -> Unit
        }
    }

    private fun post(compat: NotificationManagerCompat, outcome: PushOutcome.Post, messageId: String?) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) !=
            PackageManager.PERMISSION_GRANTED
        ) {
            return
        }
        ensureChannel()
        val key = roomNotificationKey(outcome.accountId, outcome.roomId ?: outcome.eventId)
        val previous = platformManager()?.activeNotifications
            ?.firstOrNull { it.tag == key.tag && it.id == key.id }
            ?.notification
        // Kept in the notification itself, so it outlives this process and goes with it.
        val shown = previous?.extras?.getStringArrayList(EVENTS_EXTRA).orEmpty()
        val events = Bundle().apply {
            putStringArrayList(EVENTS_EXTRA, ArrayList(eventsShownWith(outcome.eventId, shown) ?: return))
        }
        val rendered = outcome.notification
        // App lock's Notification text and the account, read as late as possible.
        val presentation = presentationFor(handoff, outcome.accountId)
        if (presentation == DevicePresentation.GENERIC_ONLY) {
            // A plain notification: replacing the room's one drops its conversation history too.
            compat.notify(key.tag, key.id, genericNotification(outcome, key, messageId).addExtras(events).build())
            return
        }
        val style = previous?.let { NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(it) }
            ?: NotificationCompat.MessagingStyle(
                Person.Builder().setName(context.applicationInfo.loadLabel(context.packageManager)).build(),
            )
        style.setConversationTitle(if (outcome.direct) null else rendered.title)
        style.setGroupConversation(!outcome.direct)
        style.addMessage(
            rendered.body,
            System.currentTimeMillis(),
            Person.Builder().setName(rendered.subtitle.ifEmpty { rendered.title }).build(),
        )
        val notification = NotificationCompat.Builder(context, MESSAGES_CHANNEL_ID)
            .setSmallIcon(R.drawable.trinity_push_small_icon)
            .setColor(ContextCompat.getColor(context, R.color.trinity_push_color))
            .setContentTitle(rendered.title)
            .setContentText(rendered.body)
            .setStyle(style)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setAutoCancel(true)
            .setSilent(!outcome.sound)
            .setContentIntent(tapIntent(outcome, key, messageId))
            .addExtras(events)
            .apply {
                if (presentation == DevicePresentation.FULL_WITH_GENERIC_PUBLIC) {
                    // Shown on a secure lock screen where the lock-screen setting hides sensitive content.
                    setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
                    setPublicVersion(genericNotification(outcome, key, messageId).build())
                }
            }
            .build()
        compat.notify(key.tag, key.id, notification)
    }

    /** "New message" and nothing else: no title (the system shows the app's name), sender or history. */
    private fun genericNotification(
        outcome: PushOutcome.Post,
        key: RoomNotificationKey,
        messageId: String?,
    ): NotificationCompat.Builder = NotificationCompat.Builder(context, MESSAGES_CHANNEL_ID)
        .setSmallIcon(R.drawable.trinity_push_small_icon)
        .setColor(ContextCompat.getColor(context, R.color.trinity_push_color))
        .setContentText(text.newMessage)
        .setCategory(NotificationCompat.CATEGORY_MESSAGE)
        .setAutoCancel(true)
        .setSilent(!outcome.sound)
        .setContentIntent(tapIntent(outcome, key, messageId))

    /**
     * Opens the host's launcher activity (MainActivity) with the push's extras, as an explicit
     * intent with the same flags as before; this module cannot name the app's classes. Null
     * only where the host has no launcher (the E2E-only secondaryDebug peer), which then
     * posts without a tap action.
     */
    private fun tapIntent(outcome: PushOutcome.Post, key: RoomNotificationKey, messageId: String?): PendingIntent? {
        val activity = context.packageManager.getLaunchIntentForPackage(context.packageName)?.component
            ?: return null
        val intent = Intent().setComponent(activity)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        for ((name, value) in pushTapExtras(outcome, messageId)) intent.putExtra(name, value)
        return PendingIntent.getActivity(
            context,
            tapRequestCode(key),
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    /**
     * PushService creates `messages` at registration; this creates it if it is missing and
     * otherwise only renames it to the device's language. Creating an existing channel with a
     * lower importance would lower it, so its own importance is passed back.
     */
    private fun ensureChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val manager = platformManager() ?: return
        manager.createNotificationChannel(
            NotificationChannel(
                MESSAGES_CHANNEL_ID,
                context.getString(R.string.trinity_push_messages_channel),
                manager.getNotificationChannel(MESSAGES_CHANNEL_ID)?.importance
                    ?: NotificationManager.IMPORTANCE_HIGH,
            ),
        )
    }

    private fun platformManager(): NotificationManager? =
        context.getSystemService(NotificationManager::class.java)

    private companion object {
        const val EVENTS_EXTRA = "dev.trinityproject.trinity.push.events"
    }
}
