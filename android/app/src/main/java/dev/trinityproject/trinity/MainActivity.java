package dev.trinityproject.trinity;

import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.content.res.Configuration;
import android.os.Bundle;
import android.os.SystemClock;
import android.util.Log;
import android.view.ViewGroup;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;

public class MainActivity extends BridgeActivity {
    private static final int TABLET_SMALLEST_WIDTH_DP = 600;
    // Static, so it survives recreate().
    private static final RendererRecoveries rendererRecoveries = new RendererRecoveries();
    // In saved state, so it reaches only the activity recreate() builds, and every restore of it.
    private static final String LAUNCH_INTENT_HANDLED = "launchIntentHandled";
    private volatile boolean launchIntentHandled = false;

    /** The launch intent was acted on: a restored activity must not be handed it again. */
    void markLaunchIntentHandled() {
        launchIntentHandled = true;
    }

    /**
     * Whether an earlier activity already opened the launch intent's link or notification. A share
     * waits until it is taken, which markLaunchIntentHandled() says.
     */
    static boolean openedBefore(boolean restored, int intentFlags, boolean share) {
        return !share && (restored || (intentFlags & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0);
    }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Local plugins must register before super.onCreate() builds the bridge.
        registerPlugin(AppSettingsPlugin.class);
        registerPlugin(CallSessionPlugin.class);
        registerPlugin(ExternalLinksPlugin.class);
        registerPlugin(ShareTargetPlugin.class);
        launchIntentHandled =
            (savedInstanceState != null && savedInstanceState.getBoolean(LAUNCH_INTENT_HANDLED)) ||
            openedBefore(savedInstanceState != null, getIntent().getFlags(), ShareTargetPlugin.isShare(getIntent()));
        if (launchIntentHandled) {
            // The launch intent survives recreate() and the process; without this a reload or a
            // return from Recents opens its link or notification again.
            setIntent(
                new Intent(Intent.ACTION_MAIN)
                    .addCategory(Intent.CATEGORY_LAUNCHER)
                    .setClass(this, MainActivity.class)
            );
        }
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        applyOrientationPolicy(getResources().getConfiguration());
        // Null when the WebView couldn't be created; BridgeActivity then shows its fallback screen.
        if (getBridge() == null) {
            if (launchIntentHandled) logWebViewFailure();
            return;
        }
        getBridge().addWebViewListener(new WebViewListener() {
            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                return recoverFromDeadRenderer(view);
            }
        });
    }

    // BridgeActivity swallows the reason it couldn't create a WebView; name it in the log.
    private void logWebViewFailure() {
        try {
            new WebView(this).destroy();
        } catch (RuntimeException error) {
            Log.e("Trinity", "No WebView in a restored activity", error);
        }
    }

    // A WebView whose renderer died can't be reused; recreating the activity builds a new bridge.
    private boolean recoverFromDeadRenderer(WebView view) {
        // recreate() does nothing for an activity that is going away; there is nothing to recover.
        if (isFinishing() || isDestroyed()) return true;
        if (!rendererRecoveries.tryRecover(SystemClock.elapsedRealtime())) return false;
        if (view.getParent() instanceof ViewGroup) ((ViewGroup) view.getParent()).removeView(view);
        // Android's own recovery destroys the dead WebView before creating another.
        view.destroy();
        launchIntentHandled = true;
        recreate();
        return true;
    }

    @Override
    public void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (launchIntentHandled) outState.putBoolean(LAUNCH_INTENT_HANDLED, true);
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        // A foldable changes size without recreating the activity.
        applyOrientationPolicy(newConfig);
    }

    private void applyOrientationPolicy(Configuration config) {
        setRequestedOrientation(
            config.smallestScreenWidthDp < TABLET_SMALLEST_WIDTH_DP
                ? ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
                : ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
        );
    }
}
