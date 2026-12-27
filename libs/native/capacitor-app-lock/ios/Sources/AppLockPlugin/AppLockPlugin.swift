import Capacitor
import SafariServices
import TrinityAppLockCore
import UIKit

/**
 * The App lock PIN verifier for the web layer (AppLockPinBridge in @trinity/capacitor-app-lock).
 * The PIN arrives once per call and is never logged, stored or returned; errors carry stable
 * codes only (every storage failure, read, write or delete, is `storage-unavailable`). Work runs
 * off the main thread: PBKDF2 takes a few hundred milliseconds.
 *
 * `cap sync` registers this class from the @trinity/capacitor-app-lock package, so it is a
 * public CAPPlugin: Capacitor's automatic registration skips CAPInstancePlugin subclasses.
 */
@objc(AppLockPlugin)
public class AppLockPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "AppLockPlugin"
    public let jsName = "TrinityAppLock"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "pinStatus", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setPin", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "verifyPin", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clearPin", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "dismissPresented", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setReturnHold", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "releaseReturnHold", returnType: CAPPluginReturnPromise),
    ]
    private let verifier = PinVerifier(store: KeychainPinStore())
    private let work = DispatchQueue(label: "dev.trinityproject.trinity.app-lock.plugin", qos: .userInitiated)

    /// Long enough for a slow page to lock and paint; past it the app must not stay covered.
    private static let returnHoldSeconds = 3.0
    // Main thread only.
    private var holdEnabled = false
    // applicationState still reads .background around willEnterForeground.
    private var inBackground = false
    private var hold: ReturnHold?
    private var holdTimeout: DispatchWorkItem?

    override public func load() {
        let center = NotificationCenter.default
        center.addObserver(
            self, selector: #selector(didEnterBackground),
            name: UIApplication.didEnterBackgroundNotification, object: nil)
        center.addObserver(
            self, selector: #selector(willEnterForeground),
            name: UIApplication.willEnterForegroundNotification, object: nil)
    }

    /// The web view keeps its last frame while suspended and shows it on return, before the page
    /// can lock. A plain view put over it now is in the first frame back; the page releases it.
    @objc private func didEnterBackground() {
        inBackground = true
        holdTimeout?.cancel()
        guard holdEnabled, hold == nil, let webView else { return }
        let view = ReturnHold(frame: webView.bounds)
        view.windowChanged = { [weak self] in self?.startHoldTimeout() }
        view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.backgroundColor = UIColor(named: "LaunchBackground") ?? .systemBackground
        // Keeps VoiceOver out of what it covers.
        view.accessibilityViewIsModal = true
        hold = view
        webView.addSubview(view)
    }

    @objc private func willEnterForeground() {
        inBackground = false
        startHoldTimeout()
    }

    /// A page that crashed won't release the hold. The full-screen photo gallery takes the web
    /// view out of the window, where the page doesn't paint, so a full period runs from its return.
    private func startHoldTimeout() {
        holdTimeout?.cancel()
        guard !inBackground, hold?.window != nil else { return }
        let timeout = DispatchWorkItem { [weak self] in self?.removeHold() }
        holdTimeout = timeout
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.returnHoldSeconds, execute: timeout)
    }

    @objc func setReturnHold(_ call: CAPPluginCall) {
        let enabled = call.getBool("enabled") ?? false
        DispatchQueue.main.async {
            self.holdEnabled = enabled
            if !enabled { self.removeHold() }
            call.resolve()
        }
    }

    /// Ignored in the background: that release belongs to an earlier return.
    @objc func releaseReturnHold(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            if !self.inBackground { self.removeHold() }
            call.resolve()
        }
    }

    private func removeHold() {
        holdTimeout?.cancel()
        hold?.removeFromSuperview()
        hold = nil
    }

    @objc func pinStatus(_ call: CAPPluginCall) {
        work.async {
            switch self.verifier.status() {
            case .ready(let set, let nextAttemptAt):
                call.resolve(["set": set, "nextAttemptAt": nextAttemptAt ?? NSNull()])
            case .unavailable:
                call.reject("Secure storage is unavailable", "storage-unavailable")
            }
        }
    }

    @objc func setPin(_ call: CAPPluginCall) {
        guard let pin = call.getString("pin") else {
            call.reject("Must provide pin", "pin-invalid")
            return
        }
        work.async {
            switch self.verifier.set(pin) {
            case .completed: call.resolve()
            case .invalid: call.reject("The PIN must be 4 to 16 digits", "pin-invalid")
            case .unavailable: call.reject("Secure storage is unavailable", "storage-unavailable")
            }
        }
    }

    @objc func verifyPin(_ call: CAPPluginCall) {
        // A missing PIN goes through the verifier as an empty one, so it meets the same order
        // as any malformed PIN: an unreadable record is unavailable, otherwise it is invalid.
        let pin = call.getString("pin") ?? ""
        work.async {
            switch self.verifier.verify(pin) {
            case .verified:
                call.resolve(["result": "verified", "nextAttemptAt": NSNull()])
            case .failed(let next):
                call.resolve(["result": "failed", "nextAttemptAt": next ?? NSNull()])
            case .delayed(let next):
                call.resolve(["result": "delayed", "nextAttemptAt": next])
            case .invalid:
                call.resolve(["result": "invalid", "nextAttemptAt": NSNull()])
            case .unavailable:
                call.resolve(["result": "unavailable", "nextAttemptAt": NSNull()])
            }
        }
    }

    @objc func clearPin(_ call: CAPPluginCall) {
        work.async {
            if self.verifier.clear() {
                call.resolve()
            } else {
                call.reject("Secure storage is unavailable", "storage-unavailable")
            }
        }
    }

    /// Locking: native UI Trinity presented over the web view (share sheet, browser sheet,
    /// camera) is not under the web lock screen, so take it down. Always resolves.
    ///
    /// The photo gallery stays up: it shows the device's photos and nothing of Trinity's, and
    /// @capacitor/camera offers no way to close it from outside. Dismissed behind its back, it
    /// would never answer its call and would present the next gallery on the one that is gone.
    /// Closing it leads to the lock screen.
    ///
    /// While Trinity is inactive, @capacitor/privacy-screen's app-switcher cover sits on top of
    /// the presented stack. Dismissing the stack takes the cover with it, so it goes back up at
    /// once if Trinity is still inactive; that plugin still holds it and takes it down on
    /// becoming active.
    ///
    /// A dismissal in code doesn't tell an SFSafariViewController's delegate it finished, so
    /// @capacitor/browser would keep it as open and refuse every later page. Its delegate hears
    /// `safariViewControllerDidFinish`, as after Done: that clears its state at once, and its
    /// finished handler dismisses whatever the root presents (animated), then sends
    /// `browserFinished`. That dismissal is a no-op here only because the presented stack is
    /// already gone, so the call must stay before the cover is presented again; after it, the
    /// handler would take the cover down and leave the app-switcher snapshot uncovered.
    ///
    /// The camera's delegate likewise hears `imagePickerControllerDidCancel`, as after Cancel:
    /// @capacitor/camera then rejects its call as cancelled and can open again.
    @objc func dismissPresented(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let root = self.bridge?.viewController,
                  let presented = root.presentedViewController,
                  !Self.isPhotoGallery(presented) else {
                call.resolve()
                return
            }
            var stack = [presented]
            var top = presented
            while let next = top.presentedViewController {
                stack.append(next)
                top = next
            }
            let cover = Self.isPrivacyCover(top) ? top : nil
            if cover === presented {
                call.resolve()
                return
            }
            root.dismiss(animated: false) {
                stack.forEach(Self.tellDismissed)
                // Only while still inactive: once didBecomeActive has run, that plugin has let go
                // of the cover, and putting it back would leave it over a running Trinity.
                guard let cover, root.presentedViewController == nil,
                      UIApplication.shared.applicationState != .active else {
                    call.resolve()
                    return
                }
                root.present(cover, animated: false) { call.resolve() }
            }
        }
    }

    private static func tellDismissed(_ controller: UIViewController) {
        if let sheet = controller as? SFSafariViewController {
            sheet.delegate?.safariViewControllerDidFinish?(sheet)
        } else if let camera = controller as? UIImagePickerController {
            camera.delegate?.imagePickerControllerDidCancel?(camera)
        }
    }

    /// @capacitor/camera's gallery: a plain full-screen navigation controller around its own
    /// photo grid. The camera is a subclass, so it doesn't match.
    private static func isPhotoGallery(_ controller: UIViewController) -> Bool {
        type(of: controller) == UINavigationController.self
            && controller.modalPresentationStyle == .fullScreen
    }

    /// The privacy screen plugin's cover: a plain full-screen controller it presents itself.
    private static func isPrivacyCover(_ controller: UIViewController) -> Bool {
        type(of: controller) == UIViewController.self
            && controller.modalPresentationStyle == .overFullScreen
    }
}

/// Says when it enters or leaves the window along with the web view it covers.
private final class ReturnHold: UIView {
    var windowChanged: (() -> Void)?

    override func didMoveToWindow() {
        super.didMoveToWindow()
        windowChanged?()
    }
}
