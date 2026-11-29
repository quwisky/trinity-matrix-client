package dev.trinityproject.trinity.crypto;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.IOException;
import java.security.SecureRandom;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONException;

/**
 * The native crypto crate for the app's JavaScript shim. `call` and `callBatch` take one
 * machine's JSON request or batch and resolve `{ response }`, the crate's JSON; the plugin
 * opens that machine's store itself (path and Keystore-wrapped key, never from or to
 * JavaScript). Errors carry a fixed message and a code, never request or answer text.
 */
@CapacitorPlugin(name = "TrinityCrypto")
public class TrinityCryptoPlugin extends Plugin {
    static final String NOT_BUILT = "NotBuilt";
    static final String INVALID_ARGUMENTS = "InvalidArguments";
    static final String QUEUE_FULL = "QueueFull";
    static final String KEY_UNAVAILABLE = "KeyUnavailable";
    static final String STORE_UNAVAILABLE = "StoreUnavailable";
    static final String NATIVE_ERROR = "NativeError";
    static final String TOO_MANY_MACHINES = "TooManyMachines";
    /** A call other than `init` for a machine that is not open (a late poll after a deletion). */
    static final String UNKNOWN_MACHINE = "UnknownMachine";

    /** How long a deletion waits for the machine's earlier calls before it reports failure. */
    private static final long CLOSE_WAIT_MS = 5000;

    /**
     * Requests that may hold an `init`, which needs the store key. Only a hint to skip unwrapping
     * the key for every other batch: an `init` it misses gets no store and the crate refuses it.
     */
    private static final Pattern INIT = Pattern.compile("\"method\"\\s*:\\s*\"init\"");

    /** Process-wide, and shared with {@link PushDecryption}: one thread per machine, whoever calls. */
    static final MachineExecutors EXECUTORS = new MachineExecutors(
        MachineExecutors.QUEUE_CAPACITY,
        MachineExecutors.MAX_MACHINES
    );
    /** Deletions wait for a machine's thread here, never on the main thread or the machine's own. */
    private static final ExecutorService MAINTENANCE = Executors.newSingleThreadExecutor(runnable -> {
        Thread thread = new Thread(runnable, "trinity-crypto-maintenance");
        thread.setDaemon(true);
        return thread;
    });
    /** Key checks wait on the Keystore here, so one that hangs holds up no deletion or erase. */
    private static final ExecutorService STATUS = Executors.newSingleThreadExecutor(runnable -> {
        Thread thread = new Thread(runnable, "trinity-crypto-status");
        thread.setDaemon(true);
        return thread;
    });
    private StoreKeys storeKeys;

    /** Plugin instances loaded and not destroyed: each is a WebView whose client syncs this account. */
    private static final AtomicInteger BRIDGES = new AtomicInteger();

    @Override
    public void load() {
        storeKeys = storeKeys();
        BRIDGES.incrementAndGet();
    }

    @Override
    protected void handleOnDestroy() {
        BRIDGES.decrementAndGet();
    }

    /** Whether the app's own client exists in this process, visible or not. */
    static boolean appRuns() {
        return BRIDGES.get() > 0;
    }

    static StoreKeys storeKeys() {
        return new StoreKeys(
            new KeystoreWrappingKey(new KeystoreWrappingKey.AndroidKeystore(), KeystoreWrappingKey.CONFIRM_DELAY_MS),
            new SecureRandom(),
            CryptoStores.ANDROID_DISK
        );
    }

    @PluginMethod
    public void available(PluginCall call) {
        JSObject result = new JSObject();
        result.put("available", TrinityCryptoNative.LOADED);
        call.resolve(result);
    }

    @PluginMethod
    public void call(PluginCall call) {
        run(call, "request");
    }

    @PluginMethod
    public void callBatch(PluginCall call) {
        run(call, "requests");
    }

    /**
     * Closes the machine after its earlier calls, then deletes its store and its Keystore wrapping
     * key; nothing there is success. Fails when a call of that machine does not return in time.
     */
    @PluginMethod
    public void deleteStore(PluginCall call) {
        String userId = call.getString("userId");
        String deviceId = call.getString("deviceId");
        if (userId == null || deviceId == null) {
            call.reject("userId and deviceId are required", INVALID_ARGUMENTS);
            return;
        }
        File directory = CryptoStores.directory(getContext().getNoBackupFilesDir(), userId, deviceId);
        maintain(call, () -> {
            boolean[] deleted = { false };
            boolean retired = retire(() -> EXECUTORS.retire(userId, deviceId, () -> {
                close(userId, deviceId);
                try {
                    storeKeys.delete(directory, CLOSE_WAIT_MS);
                    deleted[0] = true;
                } catch (IOException | java.security.GeneralSecurityException | RuntimeException ignored) {
                    // Reported below (a SecurityException from a file, a ProviderException from the Keystore).
                } catch (InterruptedException interrupted) {
                    Thread.currentThread().interrupt();
                }
            }, CLOSE_WAIT_MS));
            if (retired && deleted[0]) {
                call.resolve();
            } else {
                call.reject("the store could not be deleted", STORE_UNAVAILABLE);
            }
        });
    }

    /**
     * Whether the device's store can open, without making or changing anything: `present`,
     * `absent` (no store), `lost` (its key is gone for good, so only a new device can sign back
     * in) or `unavailable` (the Keystore cannot be reached right now).
     */
    @PluginMethod
    public void keyStatus(PluginCall call) {
        String userId = call.getString("userId");
        String deviceId = call.getString("deviceId");
        if (userId == null || deviceId == null) {
            call.reject("userId and deviceId are required", INVALID_ARGUMENTS);
            return;
        }
        File directory = CryptoStores.directory(getContext().getNoBackupFilesDir(), userId, deviceId);
        STATUS.execute(() -> {
            StoreKeys.Status status;
            try {
                status = storeKeys.status(directory, CryptoStores.associatedData(userId, deviceId));
            } catch (Throwable error) {
                // Unanswered, the sign-in page would stay busy; nothing here proves the key gone.
                status = StoreKeys.Status.UNAVAILABLE;
            }
            JSObject result = new JSObject();
            result.put("status", status.name().toLowerCase(java.util.Locale.ROOT));
            call.resolve(result);
        });
    }

    /**
     * Deletes every store below `crypto/` that no `[userId, deviceId]` of `keep` (a JSON array)
     * names, sparing any whose machine is open; then the user directories left empty, and the
     * wrapping keys of stores that are gone. An empty `keep` deletes stores only with
     * `noSessions` (the caller read a saved, empty session list); otherwise it rejects.
     */
    @PluginMethod
    public void sweep(PluginCall call) {
        String keepJson = call.getString("keep");
        boolean noSessions = Boolean.TRUE.equals(call.getBoolean("noSessions", false));
        Set<String> keep = new HashSet<>();
        try {
            JSONArray machines = new JSONArray(keepJson == null ? "" : keepJson);
            for (int i = 0; i < machines.length(); i++) {
                JSONArray machine = machines.getJSONArray(i);
                keep.add(MachineExecutors.key(machine.getString(0), machine.getString(1)));
            }
        } catch (JSONException error) {
            call.reject("keep must be a JSON array of [userId, deviceId]", INVALID_ARGUMENTS);
            return;
        }
        File root = CryptoStores.root(getContext().getNoBackupFilesDir());
        maintain(call, () -> {
            if (!CryptoStores.sweep(root, keep, noSessions, EXECUTORS, CryptoStores.ANDROID_DISK)) {
                call.reject("a store could not be deleted", STORE_UNAVAILABLE);
                return;
            }
            boolean swept = true;
            try {
                storeKeys.deleteOrphanKeys(root, keep, EXECUTORS, CLOSE_WAIT_MS);
            } catch (IOException | java.security.GeneralSecurityException error) {
                swept = false;
            } catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
                swept = false;
            }
            if (swept) {
                call.resolve();
            } else {
                call.reject("a store could not be deleted", STORE_UNAVAILABLE);
            }
        });
    }

    /**
     * Closes every machine, then deletes every store and every store's Keystore wrapping key: an
     * erase of all data. Everything is deleted even when a machine did not close in time, but
     * that is then reported as a failure; so is a Keystore that stays busy.
     */
    @PluginMethod
    public void wipeAll(PluginCall call) {
        File root = CryptoStores.root(getContext().getNoBackupFilesDir());
        maintain(call, () -> {
            boolean closed = retire(() -> EXECUTORS.retireAll(TrinityCryptoPlugin::close, CLOSE_WAIT_MS));
            boolean deleted;
            try {
                storeKeys.wipe(root, CLOSE_WAIT_MS);
                deleted = true;
            } catch (IOException | java.security.GeneralSecurityException error) {
                deleted = false;
            } catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
                deleted = false;
            }
            if (closed && deleted) {
                call.resolve();
            } else {
                call.reject("native crypto could not be erased completely", STORE_UNAVAILABLE);
            }
        });
    }

    /** Runs `task` on the maintenance thread; one that throws rejects the call instead of leaving it unanswered. */
    private static void maintain(PluginCall call, Runnable task) {
        MAINTENANCE.execute(() -> {
            try {
                task.run();
            } catch (Throwable error) {
                call.reject("native crypto maintenance failed", STORE_UNAVAILABLE);
            }
        });
    }

    private interface Retirement {
        boolean run() throws InterruptedException;
    }

    private static boolean retire(Retirement retirement) {
        try {
            return retirement.run();
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            return false;
        }
    }

    /** Closes the machine in the crate; the files go anyway, and a machine left open fails its next call. */
    private static void close(String userId, String deviceId) {
        if (!TrinityCryptoNative.LOADED) return;
        try {
            TrinityCryptoNative.call(userId, deviceId, closeRequest(userId, deviceId), null, null);
        } catch (Throwable ignored) {
            // As above.
        }
    }

    private void run(PluginCall call, String argument) {
        String userId = call.getString("userId");
        String deviceId = call.getString("deviceId");
        String request = call.getString(argument);
        if (userId == null || deviceId == null || request == null) {
            call.reject("userId, deviceId and " + argument + " are required", INVALID_ARGUMENTS);
            return;
        }
        if (!TrinityCryptoNative.LOADED) {
            call.reject("native crypto is not in this build", NOT_BUILT);
            return;
        }
        File directory = CryptoStores.directory(getContext().getNoBackupFilesDir(), userId, deviceId);
        boolean init = INIT.matcher(request).find();
        submit(call, userId, deviceId, init, () -> {
            byte[] key = null;
            try {
                if (init) {
                    key = storeKeys.getOrCreate(directory, CryptoStores.associatedData(userId, deviceId));
                }
                String response = TrinityCryptoNative.call(userId, deviceId, request, directory.getPath(), key);
                JSObject result = new JSObject();
                result.put("response", response);
                call.resolve(result);
            } catch (StoreKeys.KeyUnavailable error) {
                call.reject("the store key is unavailable", KEY_UNAVAILABLE);
            } catch (StoreKeys.KeystoreUnreachable error) {
                call.reject("the keystore cannot be reached", STORE_UNAVAILABLE);
            } catch (java.io.IOException error) {
                call.reject("the store could not be opened", STORE_UNAVAILABLE);
            } catch (Throwable error) {
                // Errors too: a stale library throws UnsatisfiedLinkError, which would end the thread.
                call.reject("the native call failed", NATIVE_ERROR);
            } finally {
                if (key != null) Arrays.fill(key, (byte) 0);
            }
        }, () -> {
            // Queued behind a deletion: the machine it was for is closed and its store gone.
            if (init) {
                call.reject("the store was deleted; open it again", STORE_UNAVAILABLE);
            } else {
                call.reject("the machine is not open", UNKNOWN_MACHINE);
            }
        });
    }

    private static void submit(PluginCall call, String userId, String deviceId, boolean opens, Runnable task, Runnable retired) {
        switch (EXECUTORS.submit(userId, deviceId, opens, task, retired)) {
            case QUEUE_FULL:
                call.reject("too many calls are waiting for this machine", QUEUE_FULL);
                break;
            case TOO_MANY_MACHINES:
                call.reject("too many machines are open", TOO_MANY_MACHINES);
                break;
            case NOT_OPEN:
                call.reject("the machine is not open", UNKNOWN_MACHINE);
                break;
            case DELETING:
                call.reject("the store is being deleted", STORE_UNAVAILABLE);
                break;
            default:
                break;
        }
    }

    static String closeRequest(String userId, String deviceId) {
        JSObject request = new JSObject();
        request.put("method", "close");
        request.put("userId", userId);
        request.put("deviceId", deviceId);
        return request.toString();
    }
}
