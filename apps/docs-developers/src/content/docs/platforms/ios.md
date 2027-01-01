---
title: iOS
description: Synchronize, build, launch, and statically validate Trinity Chat's Capacitor iOS host.
audience: developer
contentChannel: develop
canonicalTopic: platform-ios
pageType: how-to
platforms: [ios]
---

iOS packages the shared Angular renderer in a Capacitor WebView. Building or launching the native project requires macOS and Xcode; device work can also require signing.

## Native crypto framework {#native-crypto-framework}

The iOS app runs end-to-end encryption on the native crypto crate (`native/crypto`), not on WASM; see [Native crypto](../native-crypto/#ios). Xcode cannot resolve the app's Swift packages until the crate's framework exists, so build it once, and again when the crate changes:

```bash
cd native/crypto && rustup target add aarch64-apple-ios aarch64-apple-ios-sim && cd ../..
native/crypto/build-ios.sh
```

## Synchronize and open {#sync-open}

```bash
pnpm ios:sync
pnpm ios:open
pnpm ios:run
```

Synchronization builds the shared production renderer, copies `www/`, and refreshes native plugin wiring. Review generated project changes when plugin or Capacitor configuration changes.

## Validate the host {#validate-ios}

```bash
pnpm ios:verify
pnpm nx run trinity-ios:verify-native
pnpm nx run trinity-ios:test-push
pnpm nx run trinity-ios:test-crypto
pnpm ios:build
```

The static verifier checks shared host contracts on any supported development machine. `verify-native` performs an unsigned simulator build and requires macOS and Xcode. For a release build, run `TRINITY_RELEASE_NOTES=required GITHUB_TOKEN=$(gh auth token) pnpm ios:build` after the release is published; the published release supplies the notes the app bundles. A successful unsigned simulator build does not prove device signing, App Store packaging, notification delivery, Keychain behavior on a device, or production lifecycle.

## Run the installed-app suite {#ios-e2e}

```bash
TRINITY_E2E_HOMESERVER=synapse TRINITY_E2E_HOMESERVER_RUNTIME=native TRINITY_E2E_SSO_PROVIDER=mock pnpm e2e:mobile:ios
```

The WebdriverIO and Appium suite drives the simulator build through the XCUITest driver. It needs macOS, Xcode, the pinned iOS Simulator runtime, `caddy` on `PATH`, and a Python 3 new enough for the pinned Synapse (the system Python 3.9 is too old); Synapse runs from a venv instead of Docker, without a second homeserver; with `dex` on `PATH` and `TRINITY_E2E_SSO_PROVIDER=mock`, the SSO spec signs in through Dex's form-free mock connector, and skips otherwise. Read [desktop and native tests](../../testing/desktop-and-native-tests/) for what simulator evidence does and does not prove.

## Dynamic Type {#dynamic-type}

The renderer reads iOS body text size through a hidden `-apple-system-body` probe and scales the root font size by its ratio to the default Large size (17px), accessibility sizes included. The app's Text size option multiplies that device scale, so Larger (125%) on a device at 2x is 250%, and Small is relative to the device size, not to 16px. The product is capped at 250% of the base root size, whatever the device and option, so layouts stay predictable: iOS's largest sizes (about 3.1x, or 3.9x with Larger) are held to 2.5x, which the largest accessibility size already nearly reaches (about 2.35x). Web, Android and desktop have no probe, so only the option applies there.

The size is read again when the app returns to the foreground or the window regains focus; WebKit fires no event for the change itself, so a change made in Control Center while Trinity Chat stays in front applies on the next return. Shrinking the size while reading a long room can move the reading position, because the timeline is clamped to its new, shorter height. Test it with `xcrun simctl ui <udid> content_size accessibility-extra-large`, and check layout at the cap with the root set to 250% in the browser (`text-scaling-cap.spec.mts`).

## Push extension and configuration {#push-extension}

The Xcode project has three targets: `App`, the `ShareExtension` app extension ([receiving shares](#share-target)) and the `NotificationService` app extension (`dev.trinityproject.trinity.NotificationService`), which renders push notifications while Trinity Chat is closed. The extension links the `TrinityPush` Swift package in `libs/native/capacitor-push/ios/TrinityPush` and, to read an encrypted message, `TrinityCryptoHost` from `libs/native/capacitor-crypto`; the app reaches `TrinityPush` through the `PushHandoff` plugin, the Swift package `TrinityCapacitorPush` that synchronization adds to `CapApp-SPM` from the workspace package `@trinity/capacitor-push`. Run the `TrinityPush` tests with `pnpm nx run trinity-ios:test-push`; it runs `swift test` and precedes the native builds in `verify-native` and CI's prebuilt build. The targets share the app group `group.dev.trinityproject.trinity` and a keychain access group, declared in `App/App.entitlements` and `NotificationService/NotificationService.entitlements` together with the push capability. The app also keeps its [native crypto stores](../native-crypto/#ios-plugin) in that app group and their keys in that keychain group; the extension opens a store to show the text of an encrypted message whose room key the store holds, and fetches a key that arrived after the app last ran with one `/sync` that acknowledges nothing ([the notification extension](../native-crypto/#ios-push)).

Debug and Release builds both sign with those entitlements, so a free personal team cannot sign the app: running on a device needs a paid team with the App IDs `dev.trinityproject.trinity` and `dev.trinityproject.trinity.NotificationService` registered for Push Notifications, App Groups and Keychain Sharing, and `dev.trinityproject.trinity.ShareExtension` registered for App Groups ([signing the share extension](#share-target-signing)). The installed-app suite signs its simulator build with `App/App.e2e.entitlements` (push environment included) instead.

Firebase Messaging is a Swift package of the `App` target, pinned to 12.17.0, the last release whose FCM-token API is not deprecated; `FirebaseAppDelegateProxyEnabled` is `NO` because `AppDelegate` forwards the APNs token itself. Push on a device needs a git-ignored `ios/App/App/GoogleService-Info.plist`; the file is optional for building. Without it the app reports the APNs token, which the Trinity gateway does not accept, so no push arrives. The Firebase, APNs key and App ID setup is tracked in [#1152](https://github.com/quwisky/trinity-matrix-client/issues/1152).

The installed-app suite cannot show the extension launching: the Simulator does not start notification service extensions for simulated pushes. `push-render-ios.e2e.mts` drives the same rendering path through a debug-only probe in the app. It also stores an already expired token through the plugin and checks that the push reads "Open Trinity Chat to read this message" without any read, and, on a build with native crypto, sends a message into an encrypted room and checks that the probe shows its text; the probe reads on the app's own crypto machine, not as the extension's second process. A real FCM token, the extension on a device, an encrypted message read by the extension while the app runs or is closed, the extension's memory with an open store, locked-phone rendering, closed-app delivery and tap-to-open need a physical device.

The extension resolves a poll vote or live-location position it can read as silent, with the types and fixture cases Android uses ([Android](../android/#push-rendering)). iOS lets an extension drop a notification only with the `com.apple.developer.usernotifications.filtering` entitlement, which Apple grants on request. Until then, a silent one is delivered passive, without sound, in the thread `silent:<roomId>`, and the extension first removes the delivered notifications of that thread, so a room keeps at most one. Once Apple has granted the entitlement, add it to `NotificationService.entitlements` and set `TrinityPushFiltering` to `true` in the extension's `Info.plist`: the extension then hands iOS empty content, which shows nothing. Opening the room clears its quiet entry with its other notifications (`DeliveredPushes`). Each vote or position still wakes the extension. Delivered quietly, it keeps the gateway's badge, which counts every encrypted event; dropped, it carries no badge, which the next push sets again. Under Always hide the extension reads nothing, so each one still shows "New message".

## Receiving shares {#share-target}

The `ShareExtension` target (`dev.trinityproject.trinity.ShareExtension`, `ios/App/ShareExtension`) puts Trinity Chat in other apps' share sheets. Its `NSExtensionActivationRule` offers it for text, one web URL, up to 20 images, 10 movies or 10 files; keep the rule to what `ShareViewController` handles, and never `TRUEPREDICATE`, which App Review rejects. It is wired like `NotificationService`: its own target, embedded by the app's "Embed Foundation Extensions" phase, automatic signing, the app's versions, and the App Group in `ShareExtension/ShareExtension.entitlements`. It links no package and needs no keychain group.

The extension cannot open Trinity Chat. Apple documents [`NSExtensionContext.open(_:completionHandler:)`](<https://developer.apple.com/documentation/foundation/nsextensioncontext/open(_:completionhandler:)>) as supported by the Today and iMessage extension points only, an extension has no `UIApplication.shared` ([App Extension Programming Guide](https://developer.apple.com/library/archive/documentation/General/Conceptual/ExtensibilityPG/ExtensionOverview.html)), and the target builds with `APPLICATION_EXTENSION_API_ONLY`. Reaching `UIApplication` through the responder chain is undocumented, so Trinity Chat does not do it. Instead the extension saves the share in the App Group container, shows "Saved for Trinity Chat" and completes; the person opens Trinity Chat.

`ShareInbox` (in `ShareViewController.swift`) writes one directory per share, `share-inbox/<milliseconds>-<uuid>/`: each file under its position (`0`, `1`, …) and `manifest.json` (`text`, `files` with `name` and `mimeType`, `unreadable`), written last, so the app never sees half a share. A link or a text selection joins `text`, loaded with `loadItem(forTypeIdentifier:)`, the call Apple's [`NSItemProvider`](https://developer.apple.com/documentation/foundation/nsitemprovider) page gives for an extension's attachments; everything else, a file URL included, is copied as a file. What cannot be loaded is counted in `unreadable`, and a failed copy leaves nothing under its position. While it saves, the sheet shows an activity indicator; swiping it away cancels the save and removes the directory. `ShareTargetPlugin` (in `MainViewController.swift`) has the contract of [Android's plugin](../android/#share-target): `pending` hands over the oldest share not yet handed over, `copy` describes its files, leaving out those above the upload limit and naming a file of unknown type `application/octet-stream` (stored without an extension, the WebView would serve it as `text/html`), and `discard` deletes its directory. The WebView reads the files from the container through `Capacitor.convertFileSrc`, without a second copy. The plugin sends `shareReceived` when Trinity Chat becomes active with something in the inbox; `ShareTargetService` asks for the next share once the one before is discarded, so the rest wait in the inbox. A share that was handed over and not discarded before the app closed is offered again at the next start; a directory without a manifest is removed after an hour, and a finished share nobody placed after seven days. `AppDelegate` keeps `share-inbox/` out of backups. `scripts/share-target-bridge.spec.mjs` holds the Swift plugin, the extension and the project file to this by reading them.

None of this has run: not in a simulator, not on a device. Untested are the share sheet entry, each kind of share (Safari link, text selection, Photos, Files), the confirmation, the pickup when Trinity Chat opens, App lock in between, and App Review.

Known limits:

- A share is picked up when Trinity Chat next becomes active. Beside the sending app in iPad Split View or Stage Manager, Trinity Chat stays active, so it shows the share only after it is left and reopened.
- Folders and packages arrive as unreadable.
- A reload of the WebView hides a share that was handed over and not discarded until the app restarts: the plugin remembers it as taken.
- An item offered both as a file and as a web URL is taken as the link.
- HEIC photos are untraced: whether a sender offers HEIC or JPEG, and what the room then shows, is unknown.
- A save cancelled after `manifest.json` was written is still delivered.

### Signing the share extension {#share-target-signing}

A signed build needs these once, in the [Apple Developer portal](https://developer.apple.com/account/resources/identifiers/list), before the first archive that contains the extension:

1. Register the App ID `dev.trinityproject.trinity.ShareExtension` (explicit, same team).
2. Enable **App Groups** on it and assign `group.dev.trinityproject.trinity`, the group the app and `NotificationService` already use. It needs no other capability.
3. With manual signing, create a development and an App Store provisioning profile for it. The project signs automatically (`CODE_SIGN_STYLE = Automatic`), and the TestFlight workflow archives with `-allowProvisioningUpdates`, which should create the profiles, and may register the App ID itself; whether it does for this target is unverified.

The app's own App ID and the App Group need no change.

## App Review: account deletion {#app-review-account-deletion}

App Store guideline 5.1.1(v) requires that an account created in the app can be deleted from it. Trinity Chat offers this in **Settings › Account › Delete account**, for the account Settings shows:

- On a server with the legacy Matrix account API, Trinity Chat deletes the account itself (`/account/deactivate`) after the person types DELETE and confirms with their password, or in the browser for an account without one. Deletion is permanent: the ID can never sign in or be registered again.
- On a server that uses OAuth 2.0 (Matrix Authentication Service), **Delete account at provider** opens the provider's account page in the system browser, which holds its own Delete account button. Trinity Chat removes the account from the device when the server stops accepting its token within 15 minutes of opening that page, unless **Check now** answered that the account still exists. After that, a token that stops working is an ordinary sign-out: the account and its keys stay for signing in again.

Give reviewers a disposable password account on a legacy-API homeserver in the review notes; deleting it consumes the account, so supply a fresh one for each submission.

## Calls {#calls}

`CallSessionPlugin` (in `MainViewController.swift`) sets the audio session for a call (`.playAndRecord`, `.videoChat`, Bluetooth and speaker allowed) on `begin` and releases it on `end`. `UIBackgroundModes` has `audio`, which is meant to keep a call's sound running in the background; there is no `voip` mode, CallKit or PushKit, so nothing rings while the app is closed. Capacitor already grants camera and microphone capture to the Element Call frame and allows inline playback. An audio interruption (an incoming phone call) is not handled yet, and the call path has not been run on a device. Legacy 1:1 calls need no native change: the same call session keeps them alive, and their media is captured in the main WebView frame instead of the Element Call frame, which is also untested on a device.

## Respect native ownership {#native-ownership}

Keep plugin access in `libs/platform-native` adapters and local plugin packages such as `@trinity/capacitor-push`, and consume shared host operations from application code. Legacy SSO signs in through `ASWebAuthenticationSession`, from the local plugin `@trinity/capacitor-auth-session` (the Swift package `TrinityCapacitorAuthSession` in `CapApp-SPM`); OAuth 2.0 and other provider pages open in the Safari View Controller (see [sign-in callbacks](../../architecture/host-capabilities/#sign-in-callbacks)). A status bar tap reaches the app as Capacitor's `statusTap` window event (the WebView's own scroll view is pinned), and `NativeStatusBarTapAdapter` scrolls the pane at the centre of the topmost open sheet or dialog, or of the screen when none is open, to its top. Test safe areas, keyboard resizing, system browser authentication, deep links, lifecycle, secure storage, notification activation, and Back behavior in the environment whose behavior changed.

Record iOS checks as unavailable when the required Apple environment is missing. Read [host capabilities](../../architecture/host-capabilities/) and [desktop and native tests](../../testing/desktop-and-native-tests/).

App icons and splash screens are generated from shared sources; see [application icons](../electron/#application-icons).
