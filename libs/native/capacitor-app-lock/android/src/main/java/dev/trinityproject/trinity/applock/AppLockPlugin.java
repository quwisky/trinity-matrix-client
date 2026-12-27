package dev.trinityproject.trinity.applock;

import android.app.Activity;
import android.content.res.TypedArray;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.view.ViewGroup;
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
 * The App lock PIN verifier for the web layer (AppLockPinBridge in @trinity/capacitor-app-lock).
 * The PIN arrives once per call and is never logged, stored or returned; errors carry stable
 * codes only (every storage failure, read, write or delete, is `storage-unavailable`). Work runs
 * off the main thread on one worker, one call at a time: PBKDF2 takes a few hundred milliseconds.
 *
 * `cap sync` registers this class from the @trinity/capacitor-app-lock package. The Capacitor
 * CLI finds it only with the annotation at the start of a line, followed by the class.
 */
@CapacitorPlugin(name = "TrinityAppLock")
public class AppLockPlugin extends Plugin {
    private static final String STORAGE_UNAVAILABLE = "storage-unavailable";
    private static final String UNAVAILABLE_MESSAGE = "Secure storage is unavailable";
    private static final String PIN_INVALID = "pin-invalid";
    private final ExecutorService work = Executors.newSingleThreadExecutor();
    private PinVerifier verifier;

    /** Long enough for a slow page to lock and paint; past it the app must not stay covered. */
    private static final long RETURN_HOLD_MS = 3_000;
    // Main thread only, like the lifecycle callbacks.
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Runnable removeHold = this::removeHold;
    private boolean holdEnabled;
    private boolean stopped;
    private View hold;
    private int accessibilityBefore;

    @Override
    public void load() {
        verifier = new PinVerifier(new KeystorePinStore(getContext()));
    }

    @Override
    protected void handleOnDestroy() {
        // Calls already queued still finish and save their record.
        work.shutdown();
        main.removeCallbacks(removeHold);
    }

    /**
     * The web view keeps its last frame while stopped and shows it on return, before the page can
     * lock. A plain view put over it now is in the first frame back; the page releases it.
     */
    @Override
    protected void handleOnStop() {
        stopped = true;
        main.removeCallbacks(removeHold);
        if (!holdEnabled || hold != null) return;
        Activity activity = getActivity();
        hold = new View(activity);
        TypedArray theme = activity.obtainStyledAttributes(new int[] { android.R.attr.windowBackground });
        hold.setBackground(theme.getDrawable(0));
        theme.recycle();
        // Takes the touches meant for what it covers, and hides that from screen readers.
        hold.setClickable(true);
        View page = getBridge().getWebView();
        accessibilityBefore = page.getImportantForAccessibility();
        page.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
        activity.addContentView(
            hold,
            new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        );
    }

    @Override
    protected void handleOnStart() {
        stopped = false;
        // A page that crashed, or was never told of a short stop, won't release it.
        if (hold != null) main.postDelayed(removeHold, RETURN_HOLD_MS);
    }

    @PluginMethod
    public void setReturnHold(PluginCall call) {
        boolean enabled = call.getBoolean("enabled", false);
        main.post(() -> {
            holdEnabled = enabled;
            if (!enabled) removeHold();
            call.resolve();
        });
    }

    /** Ignored while stopped: that release belongs to an earlier return. */
    @PluginMethod
    public void releaseReturnHold(PluginCall call) {
        main.post(() -> {
            if (!stopped) removeHold();
            call.resolve();
        });
    }

    private void removeHold() {
        main.removeCallbacks(removeHold);
        if (hold == null) return;
        ((ViewGroup) hold.getParent()).removeView(hold);
        hold = null;
        getBridge().getWebView().setImportantForAccessibility(accessibilityBefore);
    }

    @PluginMethod
    public void pinStatus(PluginCall call) {
        submit(call, () -> {
            PinStatus status = verifier.status();
            if (status instanceof PinStatus.Ready ready) {
                JSObject result = new JSObject();
                result.put("set", ready.getSet());
                result.put("nextAttemptAt", orNull(ready.getNextAttemptAt()));
                call.resolve(result);
            } else {
                call.reject(UNAVAILABLE_MESSAGE, STORAGE_UNAVAILABLE);
            }
        });
    }

    @PluginMethod
    public void setPin(PluginCall call) {
        String pin = call.getString("pin");
        if (pin == null) {
            call.reject("Must provide pin", PIN_INVALID);
            return;
        }
        submit(call, () -> {
            switch (verifier.set(pin)) {
                case COMPLETED -> call.resolve();
                case INVALID -> call.reject("The PIN must be 4 to 16 digits", PIN_INVALID);
                default -> call.reject(UNAVAILABLE_MESSAGE, STORAGE_UNAVAILABLE);
            }
        });
    }

    @PluginMethod
    public void verifyPin(PluginCall call) {
        // A missing PIN goes through the verifier as an empty one, so it meets the same order as
        // any malformed PIN: an unreadable record is unavailable, otherwise it is invalid.
        String pin = call.getString("pin", "");
        submit(call, () -> {
            PinCheck check = verifier.verify(pin);
            String name;
            Object next = JSONObject.NULL;
            if (check instanceof PinCheck.Verified) {
                name = "verified";
            } else if (check instanceof PinCheck.Failed failed) {
                name = "failed";
                next = orNull(failed.getNextAttemptAt());
            } else if (check instanceof PinCheck.Delayed delayed) {
                name = "delayed";
                next = delayed.getNextAttemptAt();
            } else if (check instanceof PinCheck.Invalid) {
                name = "invalid";
            } else {
                name = "unavailable";
            }
            JSObject result = new JSObject();
            result.put("result", name);
            result.put("nextAttemptAt", next);
            call.resolve(result);
        });
    }

    @PluginMethod
    public void clearPin(PluginCall call) {
        submit(call, () -> {
            if (verifier.clear()) {
                call.resolve();
            } else {
                call.reject(UNAVAILABLE_MESSAGE, STORAGE_UNAVAILABLE);
            }
        });
    }

    /**
     * Android's presented UI (share sheet, Custom Tabs, camera) are separate activities, not
     * views over the web view, and this plugin can't take them down; they can stay on top of
     * Trinity's activity and come back in front of the lock screen. Resolves at once.
     */
    @PluginMethod
    public void dismissPresented(PluginCall call) {
        call.resolve();
    }

    /**
     * Runs a call on the worker. Anything unexpected is answered as `storage-unavailable` with
     * fixed text, never the error's own message, so no call is left waiting. It catches
     * Exception, not RuntimeException: Kotlin declares no checked exceptions, so a checked one
     * (Android's JSONException, a Keystore or Cipher error) could otherwise end the worker
     * thread and the app.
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

    private static Object orNull(Double value) {
        return value == null ? JSONObject.NULL : value;
    }
}
