package dev.trinityproject.trinity;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.annotation.CapacitorPlugin;

/** Opens links that leave Trinity, as Capacitor does, and says when no app could open one. */
@CapacitorPlugin(name = "ExternalLinks")
public class ExternalLinksPlugin extends Plugin {
    @Override
    public Boolean shouldOverrideLoad(Uri url) {
        if (staysInWebView(url)) return null;
        try {
            getContext().startActivity(new Intent(Intent.ACTION_VIEW, url));
        } catch (ActivityNotFoundException error) {
            notifyListeners("linkNotOpened", new JSObject());
        }
        return true;
    }

    /** The links Bridge.launchIntent() leaves to the WebView. */
    private boolean staysInWebView(Uri url) {
        if ("data".equals(url.getScheme()) || "blob".equals(url.getScheme())) return true;
        Uri app = Uri.parse(getBridge().getAppUrl());
        return (
            (app.getHost().equals(url.getHost()) && app.getScheme().equals(url.getScheme())) ||
            getBridge().getAppAllowNavigationMask().matches(url.getHost())
        );
    }
}
