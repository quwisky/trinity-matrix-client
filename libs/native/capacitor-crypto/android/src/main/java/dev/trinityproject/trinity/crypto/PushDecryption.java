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

/** Decrypts one room event for the push renderer on the account's machine, without the WebView. */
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

    /**
     * The decrypted event (JSON with `type` and `content`), or null when it cannot be read:
     * no native library, no store for this device, the store is being deleted, the key is
     * missing, or `timeoutMs` passed. Never creates a store. Blocks the calling thread.
     */
    public static String decrypt(Context context, String userId, String deviceId, String roomId, String eventJson, long timeoutMs) {
        return new PushDecryption(
            TrinityCryptoPlugin.EXECUTORS,
            TrinityCryptoPlugin.storeKeys(),
            context.getNoBackupFilesDir(),
            TrinityCryptoNative.LOADED ? TrinityCryptoNative::call : null
        ).decrypt(userId, deviceId, roomId, eventJson, timeoutMs);
    }

    String decrypt(String userId, String deviceId, String roomId, String eventJson, long timeoutMs) {
        if (nativeCall == null || timeoutMs <= 0) return null;
        long deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(timeoutMs);
        try {
            File directory = CryptoStores.directory(noBackupDir, userId, deviceId);
            byte[] associatedData = CryptoStores.associatedData(userId, deviceId);
            // Before a thread is opened for it: an account without a native store gets no machine.
            if (storeKeys.status(directory, associatedData) != StoreKeys.Status.PRESENT) return null;
            String request = request(userId, deviceId, roomId, eventJson);
            CountDownLatch done = new CountDownLatch(1);
            AtomicReference<String> event = new AtomicReference<>();
            MachineExecutors.Submitted submitted = executors.submit(userId, deviceId, true, () -> {
                byte[] key = null;
                try {
                    // Not getOrCreate: a store deleted since the check above must stay deleted.
                    key = storeKeys.existing(directory, associatedData);
                    event.set(decrypted(nativeCall.call(userId, deviceId, request, directory.getPath(), key)));
                } catch (Throwable unreadable) {
                    // Errors too: a stale library throws UnsatisfiedLinkError, which would end the thread.
                } finally {
                    if (key != null) Arrays.fill(key, (byte) 0);
                    done.countDown();
                }
            }, done::countDown);
            if (submitted != MachineExecutors.Submitted.OK) return null;
            // A call still running is left to finish (and wipe its key); its answer is dropped.
            return done.await(deadline - System.nanoTime(), TimeUnit.NANOSECONDS) ? event.get() : null;
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            return null;
        } catch (JSONException | RuntimeException unreadable) {
            return null;
        }
    }

    /**
     * `init` first: the machine may not be open. Then no room key requests, which matrix-js-sdk
     * switches off after its own `init`: a key this device lacks must not be asked of the others.
     * Last the sender's identity, which decides what an unsigned device means ({@link #decrypted}).
     */
    private static String request(String userId, String deviceId, String roomId, String eventJson) throws JSONException {
        JSONObject params = new JSONObject()
            .put("event", eventJson)
            .put("roomId", roomId)
            .put("decryptionSettings", new JSONObject().put("sender_device_trust_requirement", 0));
        String sender = new JSONObject(eventJson).getString("sender");
        return new JSONArray()
            .put(new JSONObject().put("method", "init").put("userId", userId).put("deviceId", deviceId))
            .put(new JSONObject().put("method", "roomKeyRequestsEnabled").put("userId", userId).put("deviceId", deviceId)
                .put("params", new JSONObject().put("enabled", false)))
            .put(new JSONObject().put("method", "decryptRoomEvent").put("userId", userId).put("deviceId", deviceId).put("params", params))
            .put(new JSONObject().put("method", "getIdentity").put("userId", userId).put("deviceId", deviceId)
                .put("params", new JSONObject().put("userId", sender)))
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
    private static String decrypted(String response) throws JSONException {
        JSONArray answers = new JSONArray(response);
        for (int i = 0; i < 4; i++) if (answers.getJSONObject(i).has("error")) return null;
        JSONObject result = answers.getJSONObject(2).getJSONObject("result");
        JSONObject shield = result.getJSONObject("shieldState").getJSONObject("lax");
        boolean ownerCannotSign = shield.optInt("code", -1) == UNSIGNED_DEVICE && answers.getJSONObject(3).get("result") == JSONObject.NULL;
        if (shield.getInt("color") == RED && !ownerCannotSign) return null;
        return result.getString("event");
    }
}
