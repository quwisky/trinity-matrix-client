package dev.trinityproject.trinity.crypto;

import android.content.Context;
import java.io.File;
import java.util.Arrays;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Reads one room event for the push renderer on the account's machine, without the WebView. */
public final class PushDecryption {
    /** {@link TrinityCryptoNative#call}, swappable in tests. */
    interface NativeCall {
        String call(String userId, String deviceId, String request, String storePath, byte[] storeKey);
    }

    /** WASM `ShieldColor.Red`. */
    private static final int RED = 0;
    /** WASM `ShieldStateCode.UnsignedDevice`: the device is not signed by its owner. */
    private static final int UNSIGNED_DEVICE = 2;

    private final MachineExecutors executors;
    private final StoreKeys storeKeys;
    private final File noBackupDir;
    /** Null in a build without the library. */
    private final NativeCall nativeCall;

    PushDecryption(MachineExecutors executors, StoreKeys storeKeys, File noBackupDir, NativeCall nativeCall) {
        this.executors = executors;
        this.storeKeys = storeKeys;
        this.noBackupDir = noBackupDir;
        this.nativeCall = nativeCall;
    }

    /** What a push learned about one event. */
    public static final class Reading {
        private static final Reading NOTHING = new Reading(null, false);

        /** The decrypted event JSON, or null. */
        public final String event;
        /** True when the machine has no key for the event's session or message index. */
        public final boolean missingKey;

        private Reading(String event, boolean missingKey) {
            this.event = event;
            this.missingKey = missingKey;
        }
    }

    private static PushDecryption ofThePlugin(Context context) {
        return new PushDecryption(
            TrinityCryptoPlugin.EXECUTORS,
            TrinityCryptoPlugin.storeKeys(),
            context.getNoBackupFilesDir(),
            TrinityCryptoNative.LOADED ? TrinityCryptoNative::call : null
        );
    }

    /**
     * The decrypted event (JSON with `type` and `content`), or none when it cannot be read:
     * no native library, no store for this device, the store is being deleted, the key is
     * missing, or `timeoutMs` passed. Never creates a store. Blocks the calling thread.
     */
    public static Reading read(Context context, String userId, String deviceId, String roomId, String eventJson, long timeoutMs) {
        return ofThePlugin(context).read(userId, deviceId, roomId, eventJson, timeoutMs);
    }

    /**
     * Whether the app's own client exists in this process, visible or not. It then owns the
     * to-device stream: the machine would decrypt messages only that client reads (call media
     * keys), and the client's own copy would be a replay it cannot read.
     */
    public static boolean appRuns() {
        return TrinityCryptoPlugin.appRuns();
    }

    /**
     * Gives the machine to-device events a sync returned (`toDeviceEvents`: the JSON array as text;
     * `oneTimeKeyCounts`: the sync's `device_one_time_keys_count` object as text). True when it
     * took them. Sends nothing. Same rules as `read`: only an existing store, never closes.
     */
    public static boolean receiveToDevice(Context context, String userId, String deviceId, String toDeviceEvents, String oneTimeKeyCounts, long timeoutMs) {
        if (appRuns()) return false;
        return ofThePlugin(context).receiveToDevice(userId, deviceId, toDeviceEvents, oneTimeKeyCounts, timeoutMs);
    }

    Reading read(String userId, String deviceId, String roomId, String eventJson, long timeoutMs) {
        try {
            String answers = answers(userId, deviceId, request(userId, deviceId, roomId, eventJson), timeoutMs);
            return answers == null ? Reading.NOTHING : reading(answers);
        } catch (JSONException | RuntimeException unreadable) {
            return Reading.NOTHING;
        }
    }

    boolean receiveToDevice(String userId, String deviceId, String toDeviceEvents, String oneTimeKeyCounts, long timeoutMs) {
        try {
            if (toDeviceEvents == null) return false;
            // The events stay text, as the crate takes them: nothing here reads a to-device message.
            JSONObject params = new JSONObject()
                .put("toDeviceEvents", toDeviceEvents)
                .put("changedDevices", new JSONObject().put("changed", new JSONArray()).put("left", new JSONArray()))
                .put("oneTimeKeysCounts", new JSONObject(oneTimeKeyCounts));
            String request = opening(userId, deviceId).put(call("receiveSyncChanges", userId, deviceId, params)).toString();
            String response = answers(userId, deviceId, request, timeoutMs);
            if (response == null) return false;
            JSONArray answers = new JSONArray(response);
            for (int i = 0; i < 3; i++) if (answers.getJSONObject(i).has("error")) return false;
            return true;
        } catch (JSONException | RuntimeException unreadable) {
            return false;
        }
    }

    /** The crate's answers to the batch `request`, or null: the rules both entry points share. */
    private String answers(String userId, String deviceId, String request, long timeoutMs) {
        if (nativeCall == null || timeoutMs <= 0) return null;
        long deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(timeoutMs);
        try {
            File directory = CryptoStores.directory(noBackupDir, userId, deviceId);
            byte[] associatedData = CryptoStores.associatedData(userId, deviceId);
            // Before a thread is opened for it: an account without a native store gets no machine.
            if (storeKeys.status(directory, associatedData) != StoreKeys.Status.PRESENT) return null;
            CountDownLatch done = new CountDownLatch(1);
            AtomicReference<String> answers = new AtomicReference<>();
            MachineExecutors.Submitted submitted = executors.submit(userId, deviceId, true, () -> {
                byte[] key = null;
                try {
                    // Not getOrCreate: a store deleted since the check above must stay deleted.
                    key = storeKeys.existing(directory, associatedData);
                    answers.set(nativeCall.call(userId, deviceId, request, directory.getPath(), key));
                } catch (Throwable unreadable) {
                    // Errors too: a stale library throws UnsatisfiedLinkError, which would end the thread.
                } finally {
                    if (key != null) Arrays.fill(key, (byte) 0);
                    done.countDown();
                }
            }, done::countDown);
            if (submitted != MachineExecutors.Submitted.OK) return null;
            // A call still running is left to finish (and wipe its key); its answer is dropped.
            return done.await(deadline - System.nanoTime(), TimeUnit.NANOSECONDS) ? answers.get() : null;
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            return null;
        }
    }

    private static JSONObject call(String method, String userId, String deviceId, JSONObject params) throws JSONException {
        return new JSONObject().put("method", method).put("userId", userId).put("deviceId", deviceId).put("params", params);
    }

    /**
     * `init` first: the machine may not be open. Then no room key requests, which matrix-js-sdk
     * switches off after its own `init`: a key this device lacks must not be asked of the others.
     */
    private static JSONArray opening(String userId, String deviceId) throws JSONException {
        return new JSONArray()
            .put(new JSONObject().put("method", "init").put("userId", userId).put("deviceId", deviceId))
            .put(call("roomKeyRequestsEnabled", userId, deviceId, new JSONObject().put("enabled", false)));
    }

    /** After {@link #opening}: the event, then its sender's identity, which decides what an unsigned device means ({@link #reading}). */
    private static String request(String userId, String deviceId, String roomId, String eventJson) throws JSONException {
        JSONObject params = new JSONObject()
            .put("event", eventJson)
            .put("roomId", roomId)
            .put("decryptionSettings", new JSONObject().put("sender_device_trust_requirement", 0));
        String sender = new JSONObject(eventJson).getString("sender");
        return opening(userId, deviceId)
            .put(call("decryptRoomEvent", userId, deviceId, params))
            .put(call("getIdentity", userId, deviceId, new JSONObject().put("userId", sender)))
            .toString();
    }

    /**
     * The decrypted event, when no answer of the batch is an error and its shield allows it.
     * Untrusted decryption reads any event it has the key for and reports what is wrong with its
     * sender only in the shield: the app shows a warning there, a notification has none. A red
     * shield therefore shows no text (a sender the session does not belong to, a changed
     * identity, a device its cross-signing owner did not sign, which a server may have added).
     * The exception is a device of an owner with no cross-signing identity: there is nothing it
     * could be signed with, and no stronger claim to protect.
     */
    private static Reading reading(String response) throws JSONException {
        JSONArray answers = new JSONArray(response);
        JSONObject decrypt = answers.getJSONObject(2);
        for (int i = 0; i < 4; i++) if (i != 2 && answers.getJSONObject(i).has("error")) return Reading.NOTHING;
        if (decrypt.has("error")) return new Reading(null, missingKey(decrypt.getJSONObject("error")));
        JSONObject result = decrypt.getJSONObject("result");
        JSONObject shield = result.getJSONObject("shieldState").getJSONObject("lax");
        boolean ownerCannotSign = shield.optInt("code", -1) == UNSIGNED_DEVICE && answers.getJSONObject(3).get("result") == JSONObject.NULL;
        if (shield.getInt("color") == RED && !ownerCannotSign) return Reading.NOTHING;
        return new Reading(result.getString("event"), false);
    }

    /** WASM `DecryptionErrorCode` 0 (`MissingRoomKey`) or 1 (`UnknownMessageIndex`): a key that may still be on its way. */
    private static boolean missingKey(JSONObject error) {
        JSONObject details = error.optJSONObject("details");
        int code = details == null ? -1 : details.optInt("code", -1);
        return "MegolmDecryptionError".equals(error.optString("code")) && (code == 0 || code == 1);
    }
}
