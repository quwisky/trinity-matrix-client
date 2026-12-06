package dev.trinityproject.trinity.applock;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import org.json.JSONObject;

/**
 * Named secrets for the web layer (SecureStorageService in @trinity/platform-native), sealed by
 * SecretStore. Values are never logged; every storage failure is `storage-unavailable` with fixed
 * text. Calls run off the main thread on one worker, in order.
 *
 * `cap sync` registers this class from the @trinity/capacitor-app-lock package. The Capacitor
 * CLI finds it only with the annotation at the start of a line, followed by the class.
 */
@CapacitorPlugin(name = "TrinitySecureStorage")
public class SecureStoragePlugin extends Plugin {
    private static final String STORAGE_UNAVAILABLE = "storage-unavailable";
    private static final String UNAVAILABLE_MESSAGE = "Secure storage is unavailable";
    private static final String INVALID_ARGUMENT = "invalid-argument";
    private final ExecutorService work = Executors.newSingleThreadExecutor();
    private SecretStore store;

    @Override
    public void load() {
        store = new SecretStore(new SharedPreferencesSecretEntries(getContext()), new KeystoreSecretKeys());
    }

    @Override
    protected void handleOnDestroy() {
        // Calls already queued still finish and save their values.
        work.shutdown();
    }

    @PluginMethod
    public void get(PluginCall call) {
        String key = call.getString("key");
        if (key == null) {
            call.reject("Must provide key", INVALID_ARGUMENT);
            return;
        }
        submit(call, () -> {
            String value = store.read(key);
            JSObject result = new JSObject();
            result.put("value", value == null ? JSONObject.NULL : value);
            call.resolve(result);
        });
    }

    @PluginMethod
    public void set(PluginCall call) {
        String key = call.getString("key");
        String value = call.getString("value");
        if (key == null || value == null) {
            call.reject("Must provide key and value", INVALID_ARGUMENT);
            return;
        }
        submit(call, () -> {
            store.write(key, value);
            call.resolve();
        });
    }

    @PluginMethod
    public void remove(PluginCall call) {
        String key = call.getString("key");
        if (key == null) {
            call.reject("Must provide key", INVALID_ARGUMENT);
            return;
        }
        submit(call, () -> {
            store.remove(key);
            call.resolve();
        });
    }

    @PluginMethod
    public void clear(PluginCall call) {
        submit(call, () -> {
            store.clear();
            call.resolve();
        });
    }

    /**
     * Runs a call on the worker and answers any failure as `storage-unavailable`, never with the
     * error's own message. It catches Exception: Kotlin throws checked ones undeclared.
     */
    private void submit(PluginCall call, Runnable task) {
        try {
            work.execute(() -> {
                try {
                    task.run();
                } catch (Exception error) {
                    call.reject(UNAVAILABLE_MESSAGE, STORAGE_UNAVAILABLE);
                }
            });
        } catch (RejectedExecutionException error) {
            call.reject(UNAVAILABLE_MESSAGE, STORAGE_UNAVAILABLE);
        }
    }
}
