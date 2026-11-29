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
        if (nativeCall == null) return null;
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

    /** `init` first: the machine may not be open, and for an open one it changes nothing. */
    private static String request(String userId, String deviceId, String roomId, String eventJson) throws JSONException {
        JSONObject params = new JSONObject()
            .put("event", eventJson)
            .put("roomId", roomId)
            .put("decryptionSettings", new JSONObject().put("sender_device_trust_requirement", 0));
        return new JSONArray()
            .put(new JSONObject().put("method", "init").put("userId", userId).put("deviceId", deviceId))
            .put(new JSONObject().put("method", "decryptRoomEvent").put("userId", userId).put("deviceId", deviceId).put("params", params))
            .toString();
    }

    /** The event of the batch's second answer, when neither answer is an error. */
    private static String decrypted(String response) throws JSONException {
        JSONArray answers = new JSONArray(response);
        if (answers.getJSONObject(0).has("error") || answers.getJSONObject(1).has("error")) return null;
        return answers.getJSONObject(1).getJSONObject("result").getString("event");
    }
}
