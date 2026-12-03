package dev.trinityproject.trinity;

import android.content.pm.ActivityInfo;
import android.content.res.Configuration;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.ViewGroup;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;

public class MainActivity extends BridgeActivity {
    private static final int TABLET_SMALLEST_WIDTH_DP = 600;
    private static final long RENDERER_RECOVERY_WINDOW_MS = 30_000;
    // Static, so it survives recreate(): a renderer that dies again right away ends the app.
    private static long lastRendererRecovery = -RENDERER_RECOVERY_WINDOW_MS;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Local plugins must register before super.onCreate() builds the bridge.
        registerPlugin(AppSettingsPlugin.class);
        registerPlugin(CallSessionPlugin.class);
        super.onCreate(savedInstanceState);
        applyOrientationPolicy(getResources().getConfiguration());
        getBridge().addWebViewListener(new WebViewListener() {
            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                return recoverFromDeadRenderer(view);
            }
        });
    }

    // A WebView whose renderer died can't be reused; recreating the activity builds a new bridge.
    private boolean recoverFromDeadRenderer(WebView view) {
        long now = SystemClock.elapsedRealtime();
        if (now - lastRendererRecovery < RENDERER_RECOVERY_WINDOW_MS) return false;
        lastRendererRecovery = now;
        if (view.getParent() instanceof ViewGroup) ((ViewGroup) view.getParent()).removeView(view);
        view.destroy();
        recreate();
        return true;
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
