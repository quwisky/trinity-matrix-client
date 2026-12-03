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
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;

public class MainActivity extends BridgeActivity {
    private static final int TABLET_SMALLEST_WIDTH_DP = 600;
    // Static, so they survive recreate().
    private static final RendererRecoveries rendererRecoveries = new RendererRecoveries();
    private static boolean recreatedForRenderer = false;
    // A process killed during the recreation restores from saved state, where statics are gone.
    private static final String RECREATED_FOR_RENDERER = "recreatedForRenderer";

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Local plugins must register before super.onCreate() builds the bridge.
        registerPlugin(AppSettingsPlugin.class);
        registerPlugin(CallSessionPlugin.class);
        boolean rendererRecovery =
            recreatedForRenderer ||
            (savedInstanceState != null && savedInstanceState.getBoolean(RECREATED_FOR_RENDERER));
        if (rendererRecovery) {
            recreatedForRenderer = false;
            // The launch intent survives recreate(); without this the reload opens its link or
            // notification again.
            setIntent(
                new Intent(Intent.ACTION_MAIN)
                    .addCategory(Intent.CATEGORY_LAUNCHER)
                    .setClass(this, MainActivity.class)
            );
        }
        super.onCreate(savedInstanceState);
        applyOrientationPolicy(getResources().getConfiguration());
        // Null when the WebView couldn't be created; BridgeActivity then shows its fallback screen.
        if (getBridge() == null) {
            if (rendererRecovery) logWebViewFailure();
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
            Log.e("Trinity", "No WebView after a renderer recovery", error);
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
        recreatedForRenderer = true;
        recreate();
        return true;
    }

    @Override
    public void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (recreatedForRenderer) outState.putBoolean(RECREATED_FOR_RENDERER, true);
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
