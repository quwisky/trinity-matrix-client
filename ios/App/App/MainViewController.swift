import AVFoundation
import Capacitor
import UIKit
import UserNotifications

/**
 * The app's bridge for coordinating WebKit history gestures with Angular-owned surfaces.
 *
 * WKWebView ships with `allowsBackForwardNavigationGestures` off, and Capacitor does not turn
 * it on. Trinity enables it while Angular reports no dialog or registered panel that should
 * consume Back first. Both WebKit edges share this one switch, so disabling it also yields
 * the right edge to the open drawer's closing gesture.
 *
 * Start disabled, deliberately. A rejected bridge call should lose the convenience gesture,
 * not restore the bug where WebKit navigates underneath a visible panel. Angular explicitly
 * enables it after the root shell has observed an empty interception stack.
 */
class MainViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        super.capacitorDidLoad()
        webView?.allowsBackForwardNavigationGestures = false
        // Capacitor paints the WebView with systemBackground (black in dark mode) until the first
        // page paint. The launch screen's colour set follows the system appearance, which
        // capacitor.config.ts's single `backgroundColor` can't.
        if let launchBackground = UIColor(named: "LaunchBackground") {
            webView?.backgroundColor = launchBackground
            webView?.scrollView.backgroundColor = launchBackground
        }
        // The page paints the status bar's strip in the colour of the bar below it (#1868); the
        // scroll view's top edge effect would tint that strip in dark mode.
        if #available(iOS 26.0, *) {
            webView?.scrollView.topEdgeEffect.isHidden = true
        }
        bridge?.registerPluginInstance(NativeNavigationPlugin())
        bridge?.registerPluginInstance(AppSettingsPlugin())
        bridge?.registerPluginInstance(KeyboardFramePlugin())
        bridge?.registerPluginInstance(CallSessionPlugin())
        bridge?.registerPluginInstance(ShareTargetPlugin())
    }
}

/**
 * Reports each keyboard frame change with the keyboard's own animation timing, so the web layout
 * moves with the keyboard (`NativeKeyboardInsetAdapter`). The keyboard plugin's events carry only
 * a height, and its hide event waits a run-loop turn.
 *
 * The height is the part of the WebView the keyboard covers, as Apple advises, so a hardware
 * keyboard's off-screen frame reports only its visible bar.
 */
@objc(KeyboardFramePlugin)
class KeyboardFramePlugin: CAPInstancePlugin, CAPBridgedPlugin {
    let identifier = "KeyboardFramePlugin"
    let jsName = "KeyboardFrame"
    let pluginMethods: [CAPPluginMethod] = []

    override func load() {
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(keyboardWillChangeFrame(_:)),
            name: UIResponder.keyboardWillChangeFrameNotification,
            object: nil
        )
    }

    @objc func keyboardWillChangeFrame(_ notification: Notification) {
        guard let webView = bridge?.webView, let screen = webView.window?.screen,
              let info = notification.userInfo,
              let end = (info[UIResponder.keyboardFrameEndUserInfoKey] as? NSValue)?.cgRectValue
        else { return }
        let frame = webView.convert(end, from: screen.coordinateSpace)
        let covered = webView.bounds.intersection(frame)
        var data: [String: Any] = [
            "height": covered.isNull ? 0 : covered.height,
            "curve": info[UIResponder.keyboardAnimationCurveUserInfoKey] as? Int ?? 7
        ]
        if let duration = info[UIResponder.keyboardAnimationDurationUserInfoKey] as? Double {
            data["duration"] = duration
        }
        notifyListeners("keyboardFrame", data: data)
    }
}

@objc(NativeNavigationPlugin)
class NativeNavigationPlugin: CAPInstancePlugin, CAPBridgedPlugin {
    let identifier = "NativeNavigationPlugin"
    let jsName = "NativeNavigation"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "setGesturesEnabled", returnType: CAPPluginReturnPromise)
    ]

    @objc func setGesturesEnabled(_ call: CAPPluginCall) {
        guard let enabled = call.getBool("enabled") else {
            call.reject("Must provide enabled")
            return
        }

        DispatchQueue.main.async { [weak self] in
            self?.bridge?.webView?.allowsBackForwardNavigationGestures = enabled
            call.resolve()
        }
    }
}

/**
 * Opens Trinity's page in the Settings app, where a permission the user refused can be turned
 * back on. The composer offers it after camera or photo-library access is denied (#919).
 * App lock's "Hide on the lock screen" opens Trinity's notification page and reads its Show
 * Previews setting, which that choice follows.
 */
@objc(AppSettingsPlugin)
class AppSettingsPlugin: CAPInstancePlugin, CAPBridgedPlugin {
    let identifier = "AppSettingsPlugin"
    let jsName = "AppSettings"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "openAppSettings", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openNotificationSettings", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "notificationPreviewSetting", returnType: CAPPluginReturnPromise)
    ]

    @objc func openAppSettings(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let url = URL(string: UIApplication.openSettingsURLString) else {
                call.reject("Settings are unavailable")
                return
            }
            UIApplication.shared.open(url) { opened in
                if opened {
                    call.resolve()
                } else {
                    call.reject("Settings are unavailable")
                }
            }
        }
    }

    /// Trinity's page under Settings › Notifications (iOS 16 and later; the app targets 16.4).
    @objc func openNotificationSettings(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let url = URL(string: UIApplication.openNotificationSettingsURLString) else {
                call.reject("Settings are unavailable")
                return
            }
            UIApplication.shared.open(url) { opened in
                if opened {
                    call.resolve()
                } else {
                    call.reject("Settings are unavailable")
                }
            }
        }
    }

    /// Show Previews for Trinity: "always", "whenUnlocked" or "never"; null for a value this
    /// build doesn't know.
    @objc func notificationPreviewSetting(_ call: CAPPluginCall) {
        UNUserNotificationCenter.current().getNotificationSettings { settings in
            let value: Any
            switch settings.showPreviewsSetting {
            case .always: value = "always"
            case .whenAuthenticated: value = "whenUnlocked"
            case .never: value = "never"
            @unknown default: value = NSNull()
            }
            call.resolve(["value": value])
        }
    }
}

/**
 * Holds the app's audio session for a call (`NativeCallSessionAdapter`). An active
 * `.playAndRecord` session and the `audio` background mode keep the Element Call iframe's
 * audio running with the screen locked or another app in front. iOS has no ongoing notification,
 * so this plugin never sends `hangUp`. Failures resolve `started: false`: the call goes on.
 */
@objc(CallSessionPlugin)
class CallSessionPlugin: CAPInstancePlugin, CAPBridgedPlugin {
    let identifier = "CallSessionPlugin"
    let jsName = "CallSession"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "begin", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "end", returnType: CAPPluginReturnPromise)
    ]

    @objc func begin(_ call: CAPPluginCall) {
        let session = AVAudioSession.sharedInstance()
        do {
            try session.setCategory(.playAndRecord, mode: .videoChat, options: [.allowBluetoothHFP, .defaultToSpeaker])
            try session.setActive(true)
            call.resolve(["started": true])
        } catch {
            call.resolve(["started": false, "reason": error.localizedDescription])
        }
    }

    @objc func end(_ call: CAPPluginCall) {
        let session = AVAudioSession.sharedInstance()
        try? session.setActive(false, options: .notifyOthersOnDeactivation)
        // Back to the default category, so later app sounds follow the silent switch again.
        try? session.setCategory(.soloAmbient)
        call.resolve()
    }
}

/**
 * Text and files another app sends to Trinity through the share sheet (`ShareTargetService`),
 * with the contract of Android's `ShareTargetPlugin`. The ShareExtension target leaves each share
 * as a directory in the App Group's `share-inbox` (`ShareInbox`); they wait there, oldest first,
 * until the web app asks, so one shared while Trinity was closed or locked is not lost. The
 * WebView reads the files where they lie, and `discard` deletes the share. One the web app took
 * and never discarded, because the app was closed first, is offered again at the next start;
 * one nobody placed within seven days is deleted.
 */
@objc(ShareTargetPlugin)
class ShareTargetPlugin: CAPInstancePlugin, CAPBridgedPlugin {
    let identifier = "ShareTargetPlugin"
    let jsName = "ShareTarget"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "pending", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "copy", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "discard", returnType: CAPPluginReturnPromise)
    ]
    /// An unfinished share older than this was left by an extension that iOS ended.
    private static let abandonedAfterMilliseconds: Int64 = 60 * 60 * 1000
    /// A finished share nobody put in a room for this long is deleted: seven days.
    private static let expiredAfterMilliseconds: Int64 = 7 * 24 * 60 * 60 * 1000

    /// The shares handed to the web app. Read and written on the bridge's queue only.
    private var taken = Set<String>()

    private var inbox: URL? {
        guard let group = Bundle.main.object(forInfoDictionaryKey: "TrinityAppGroup") as? String else { return nil }
        return FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)?
            .appendingPathComponent("share-inbox", isDirectory: true)
    }

    override func load() {
        // The extension cannot open Trinity, so a share is found when the person comes back.
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(didBecomeActive),
            name: UIApplication.didBecomeActiveNotification,
            object: nil
        )
    }

    @objc func didBecomeActive() {
        // Any directory counts, taken or unfinished: `pending` answers which one, on its queue.
        guard let inbox, let shares = try? FileManager.default.contentsOfDirectory(atPath: inbox.path),
              !shares.isEmpty
        else { return }
        notifyListeners("shareReceived", data: [:])
    }

    @objc func pending(_ call: CAPPluginCall) {
        var share: Any = NSNull()
        let fileManager = FileManager.default
        let now = Int64(Date().timeIntervalSince1970 * 1000)
        let root = inbox
        let waiting = (root.flatMap { try? fileManager.contentsOfDirectory(atPath: $0.path) } ?? []).sorted()
        for id in waiting where !taken.contains(id) {
            guard let directory = root?.appendingPathComponent(id) else { break }
            let manifest = readManifest(id)
            let keptFor = manifest == nil ? Self.abandonedAfterMilliseconds : Self.expiredAfterMilliseconds
            if now - (Int64(id.prefix(13)) ?? 0) > keptFor {
                try? fileManager.removeItem(at: directory)
                continue
            }
            // Still being written.
            guard let manifest else { continue }
            let text = manifest["text"] as? String ?? ""
            let fileCount = entries(in: manifest).count + (manifest["unreadable"] as? Int ?? 0)
            // One with nothing to hand over must not hide the shares behind it.
            if text.isEmpty && fileCount == 0 {
                try? fileManager.removeItem(at: directory)
                continue
            }
            taken.insert(id)
            share = ["id": id, "text": text, "fileCount": fileCount] as [String: Any]
            break
        }
        call.resolve(["share": share])
    }

    @objc func copy(_ call: CAPPluginCall) {
        guard let id = call.getString("id"), taken.contains(id), let maxBytes = call.getDouble("maxBytes"),
              let directory = inbox?.appendingPathComponent(id), let manifest = readManifest(id)
        else {
            call.reject("No such share")
            return
        }
        var files: [[String: String]] = []
        var oversized = 0
        var unreadable = manifest["unreadable"] as? Int ?? 0
        for (index, entry) in entries(in: manifest).enumerated() {
            let file = directory.appendingPathComponent(String(index))
            guard let size = (try? FileManager.default.attributesOfItem(atPath: file.path))?[.size] as? NSNumber
            else {
                unreadable += 1
                continue
            }
            if size.doubleValue > maxBytes {
                oversized += 1
                continue
            }
            files.append([
                "path": file.absoluteString,
                "name": entry["name"] ?? "file-\(index + 1)",
                // Stored without an extension, the WebView would serve an unnamed type as text/html.
                "mimeType": entry["mimeType"].flatMap { $0.isEmpty ? nil : $0 } ?? "application/octet-stream"
            ])
        }
        call.resolve(["files": files, "oversized": oversized, "unreadable": unreadable])
    }

    @objc func discard(_ call: CAPPluginCall) {
        if let id = call.getString("id"), taken.remove(id) != nil, let inbox {
            try? FileManager.default.removeItem(at: inbox.appendingPathComponent(id))
        }
        call.resolve()
    }

    private func readManifest(_ id: String) -> [String: Any]? {
        guard let file = inbox?.appendingPathComponent(id).appendingPathComponent("manifest.json"),
              let data = try? Data(contentsOf: file)
        else { return nil }
        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    }

    private func entries(in manifest: [String: Any]) -> [[String: String]] {
        manifest["files"] as? [[String: String]] ?? []
    }
}
