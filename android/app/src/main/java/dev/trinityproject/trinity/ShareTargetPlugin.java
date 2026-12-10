package dev.trinityproject.trinity;

import android.content.ClipData;
import android.content.ContentResolver;
import android.content.Intent;
import android.content.pm.ProviderInfo;
import android.database.Cursor;
import android.net.Uri;
import android.provider.OpenableColumns;
import androidx.core.content.IntentCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.UUID;
import org.json.JSONObject;

/**
 * Text and files another app sends to Trinity through the share sheet (ACTION_SEND and
 * ACTION_SEND_MULTIPLE). A share waits here until the web app asks for it, so one that started
 * the app, or arrived while it was locked, is not lost. Its files are copied into the cache,
 * where the WebView can read them, only when asked and only up to the size the app will send.
 */
@CapacitorPlugin(name = "ShareTarget")
public class ShareTargetPlugin extends Plugin {
    private static final String CACHE_DIR = "shared";
    private static final int COPY_BUFFER_BYTES = 64 * 1024;

    private static final int MAX_NAME_CHARS = 100;

    /** The share not yet handed to the web app. Set on the main thread, taken on the plugin's. */
    private volatile Intent waiting;
    /** Shares handed over, by id, with the streams still to copy. A second can arrive while the first is read. */
    private final Map<String, List<Uri>> taken = new ConcurrentHashMap<>();

    @Override
    public void load() {
        // Copies left by a process that ended before reading them.
        delete(new File(getContext().getCacheDir(), CACHE_DIR));
        offer(getActivity().getIntent());
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        if (offer(intent)) notifyListeners("shareReceived", new JSObject());
    }

    static boolean isShare(Intent intent) {
        if (intent == null) return false;
        String action = intent.getAction();
        return Intent.ACTION_SEND.equals(action) || Intent.ACTION_SEND_MULTIPLE.equals(action);
    }

    private boolean offer(Intent intent) {
        if (!isShare(intent)) return false;
        // Reopened from Recents: the share it was started with was already handled.
        if ((intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return false;
        waiting = intent;
        return true;
    }

    @PluginMethod
    public void pending(PluginCall call) {
        JSObject result = new JSObject();
        Intent intent = waiting;
        waiting = null;
        if (intent == null) {
            result.put("share", JSONObject.NULL);
            call.resolve(result);
            return;
        }
        // A recreated activity would be handed the same intent again.
        getActivity()
            .setIntent(
                new Intent(Intent.ACTION_MAIN)
                    .addCategory(Intent.CATEGORY_LAUNCHER)
                    .setClass(getContext(), MainActivity.class)
            );
        String id = UUID.randomUUID().toString();
        List<Uri> streams = streams(intent);
        taken.put(id, streams);
        CharSequence text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
        JSObject share = new JSObject();
        share.put("id", id);
        share.put("text", text == null ? "" : text.toString());
        share.put("fileCount", streams.size());
        result.put("share", share);
        call.resolve(result);
    }

    @PluginMethod
    public void copy(PluginCall call) {
        String id = call.getString("id");
        Double limit = call.getDouble("maxBytes");
        List<Uri> streams = id == null ? null : taken.get(id);
        if (streams == null || limit == null) {
            call.reject("No such share");
            return;
        }
        long maxBytes = limit.longValue();
        File dir = new File(new File(getContext().getCacheDir(), CACHE_DIR), id);
        JSArray files = new JSArray();
        int oversized = 0;
        int unreadable = 0;
        if (!dir.mkdirs() && !dir.isDirectory()) {
            call.reject("No room for the shared files");
            return;
        }
        ContentResolver resolver = getContext().getContentResolver();
        // shortcut: copies on Capacitor's one plugin thread, so other plugin calls wait behind a
        // large share; move to a worker if that shows.
        for (int index = 0; index < streams.size(); index++) {
            Uri uri = streams.get(index);
            String name = displayName(resolver, uri, index);
            File target = new File(dir, index + "-" + name);
            try {
                if (!copy(resolver, uri, target, maxBytes)) {
                    oversized++;
                    continue;
                }
            } catch (IOException | RuntimeException withdrawn) {
                // The sending app withdrew it, or never granted it: leave that one out.
                delete(target);
                unreadable++;
                continue;
            }
            JSObject file = new JSObject();
            file.put("path", Uri.fromFile(target).toString());
            file.put("name", name);
            String type = resolver.getType(uri);
            file.put("mimeType", type == null ? "" : type);
            files.put(file);
        }
        JSObject result = new JSObject();
        result.put("files", files);
        result.put("oversized", oversized);
        result.put("unreadable", unreadable);
        call.resolve(result);
    }

    @PluginMethod
    public void discard(PluginCall call) {
        String id = call.getString("id");
        if (id != null && taken.remove(id) != null) {
            delete(new File(new File(getContext().getCacheDir(), CACHE_DIR), id));
        }
        call.resolve();
    }

    /**
     * The shared streams another app may hand over. Only content URIs: a file URI, or one of
     * Trinity's own provider, could name Trinity's private files and have the user send them.
     */
    private List<Uri> streams(Intent intent) {
        List<Uri> found = new ArrayList<>();
        ClipData clip = intent.getClipData();
        if (clip != null) {
            for (int index = 0; index < clip.getItemCount(); index++) {
                Uri uri = clip.getItemAt(index).getUri();
                if (uri != null) found.add(uri);
            }
        }
        if (found.isEmpty()) {
            if (Intent.ACTION_SEND_MULTIPLE.equals(intent.getAction())) {
                ArrayList<Uri> many = IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri.class);
                if (many != null) found.addAll(many);
            } else {
                Uri one = IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri.class);
                if (one != null) found.add(one);
            }
        }
        List<Uri> allowed = new ArrayList<>();
        for (Uri uri : found) {
            if (fromAnotherApp(uri)) allowed.add(uri);
        }
        return allowed;
    }

    private boolean fromAnotherApp(Uri uri) {
        if (uri == null || !ContentResolver.SCHEME_CONTENT.equals(uri.getScheme())) return false;
        String authority = uri.getAuthority();
        // "user@authority" names the same provider under another spelling: refuse it unresolved.
        if (authority == null || authority.contains("@")) return false;
        ProviderInfo provider = getContext().getPackageManager().resolveContentProvider(authority, 0);
        return provider != null && !getContext().getPackageName().equals(provider.packageName);
    }

    /** The name the sending app gives the stream, without any path. */
    private static String displayName(ContentResolver resolver, Uri uri, int index) {
        String name = null;
        try (
            Cursor cursor = resolver.query(
                uri,
                new String[] { OpenableColumns.DISPLAY_NAME },
                null,
                null,
                null
            )
        ) {
            if (cursor != null && cursor.moveToFirst() && !cursor.isNull(0)) {
                name = cursor.getString(0);
            }
        } catch (RuntimeException unreadable) {
            // Falls back to a generic name below.
        }
        if (name != null) name = name.replaceAll("[/\\\\\\u0000]", "_").trim();
        // A file name has a length limit; the end carries the extension.
        if (name != null && name.length() > MAX_NAME_CHARS) name = name.substring(name.length() - MAX_NAME_CHARS).trim();
        return name == null || name.isEmpty() || name.startsWith(".") ? "file-" + (index + 1) : name;
    }

    /** False, with nothing left behind, when the stream is longer than `maxBytes`. */
    private static boolean copy(ContentResolver resolver, Uri uri, File target, long maxBytes)
        throws IOException {
        try (
            InputStream in = resolver.openInputStream(uri);
            OutputStream out = new FileOutputStream(target)
        ) {
            if (in == null) throw new IOException("No stream");
            byte[] buffer = new byte[COPY_BUFFER_BYTES];
            long total = 0;
            int read;
            while ((read = in.read(buffer)) != -1) {
                total += read;
                if (total > maxBytes) {
                    out.close();
                    delete(target);
                    return false;
                }
                out.write(buffer, 0, read);
            }
        }
        return true;
    }

    private static void delete(File file) {
        File[] children = file.listFiles();
        if (children != null) for (File child : children) delete(child);
        file.delete();
    }
}
