---
title: Android
description: Synchronize, build, launch, and validate Trinity Chat's Capacitor Android host.
audience: developer
contentChannel: develop
canonicalTopic: platform-android
pageType: how-to
platforms: [android]
---

Android packages the shared Angular renderer in a Capacitor WebView and supplies native host operations through plugins. Development requires the Android SDK, Java, the [native crypto toolchain](#native-crypto-toolchain), and an emulator or device.

## Synchronize and run {#sync-run}

```bash
pnpm android:sync
pnpm android:run
```

Synchronization builds the production `trinity` target, copies `www/` into the Android project, and refreshes Capacitor plugin wiring. Because it updates generated native files, review the resulting changes instead of treating them as disposable output.

## Build and validate {#build-validate}

```bash
pnpm android:verify
pnpm nx run trinity-android:verify-native
pnpm android:build
pnpm e2e:mobile
```

The static verifier checks host contracts. Native verification runs Android unit tests after synchronization. The debug build creates an APK, while the installed E2E target (WebdriverIO and Appium in `e2e/mobile`) drives the installed app on a managed emulator.

The release target creates an AAB but remains unsigned unless external signing is configured. Build it after the release is published, with the release notes the app bundles: `TRINITY_RELEASE_NOTES=required GITHUB_TOKEN=$(gh auth token) pnpm android:build:release`. Keep credentials and publishing procedure out of public documentation.

## Supported architectures {#architectures}

A release for distribution ships 64-bit ARM (`arm64-v8a`) only: Android phones of the last
years. 32-bit ARM (`armeabi-v7a`) and `x86` are not built, so a phone that runs only 32-bit apps
cannot install Trinity Chat. Development builds (debug and the mobile E2E builds) add `x86_64` for
the emulator. The minimum Android version is 8.0 (API 26), which Capacitor 9 requires, and few 64-bit-only devices run
anything that old.

One build setting, `-PtrinityAndroidAbis` or `TRINITY_ANDROID_ABIS` (comma-separated), sets the
ABIs: it picks the native crypto libraries that are built and packaged, and it sets
`ndk.abiFilters`, so the package declares only those ABIs and the native libraries other
plugins bring are filtered the same way. A device whose ABI has no library
cannot install the app at all. Defaults:
`arm64-v8a` for release, `arm64-v8a,x86_64` for debug. The mobile E2E run sets
`arm64-v8a,x86_64` and CI's emulator jobs `x86_64`; neither of those builds is published.

## Native crypto toolchain {#native-crypto-toolchain}

The Android app runs end-to-end encryption on the native crypto crate (`native/crypto`), not on WASM; see [Native crypto](../native-crypto/#android). Every Android build, debug and release, cross-builds the crate's `libtrinity_crypto.so` for the ABIs of its build type in the Gradle task `buildNativeCrypto<Variant>`, which Gradle skips while the crate's sources are unchanged. It needs:

- Rust 1.101.0, pinned by `native/crypto/rust-toolchain.toml` (CI uses the same version), with the Android targets: `rustup target add aarch64-linux-android x86_64-linux-android`;
- `cargo install cargo-ndk --locked --version 4.1.2`;
- the NDK `28.2.13676358` (`sdkmanager "ndk;28.2.13676358"`), found through `ANDROID_NDK_HOME` or under `$ANDROID_HOME/ndk`.

Without them the build fails and says what is missing; no build produces an app without native crypto. The release profile is built for size (fat LTO, one codegen unit, `opt-level = "s"` with the cryptography and JSON crates at 3; see `native/crypto/Cargo.toml`): a cold build of both ABIs takes about four minutes on a 16-thread machine. The packaged arm64 library is about 12 MB. CI runs the crate's tests once more in that release profile on the host, and the mobile E2E suite runs the x86_64 library on the emulator; the arm64 library itself is exercised only on a real device. Gradle properties, or the environment variables beside them, change what is built:

| Property                              | Environment                            | Effect                                                                                                                                                                                                           |
| ------------------------------------- | -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `-PtrinityAndroidAbis=x86_64`         | `TRINITY_ANDROID_ABIS=x86_64`          | The ABIs the app ships, for every build type; see [Supported architectures](#architectures).                                                                                                                     |
| `-PtrinityNativeCryptoPrebuilt=<dir>` | `TRINITY_NATIVE_CRYPTO_PREBUILT=<dir>` | Packages `<dir>/<abi>/libtrinity_crypto.so` instead of building (what CI does). The build fails unless `<dir>/crate-sources.sha256`, which `native/crypto/build-android.sh` writes, matches the crate's sources. |

`pnpm android:build:release` checks the bundle with `scripts/android-release-isolation.mjs`: native code for `arm64-v8a` only (or the ABIs `TRINITY_ANDROID_ABIS` sets), with the library for each and the `TrinityCrypto` plugin, and never debug-only crypto code. A release build also stops on a call above the minimum API level (Android lint's `NewApi`, fatal for the release lint run).

## Push rendering {#push-rendering}

`TrinityMessagingService` replaces the push plugin's messaging service and renders push notifications while Trinity Chat is closed or in the background. It lives with the `PushHandoff` plugin in the `:trinity-capacitor-push` Gradle module, which synchronization adds from the workspace package in `libs/native/capacitor-push/android`. Its Kotlin text rules and resolver have JVM unit tests, driven by the fixture shared with iOS, that run under `testDebugUnitTest`: `pnpm nx run trinity-android:verify-native` locally and CI's Android step. The module depends on `:trinity-capacitor-crypto`: for an encrypted message of an account on [native crypto](../native-crypto/#android-plugin), the service decrypts the event on that account's machine, with the room keys in the device's crypto store, and shows its text. When the machine lacks the event's room key, as for a message sent after the app was closed, the service catches up once: one `GET /_matrix/client/v3/sync` with `timeout=0`, `set_presence=offline` (so it never marks the user online), the filter `{"room":{"rooms":[]},"presence":{"types":[]},"account_data":{"types":[]}}` and no `since` returns the device's pending to-device messages, the machine takes them (`receiveSyncChanges`), and the event is read once more. A request without `since` acknowledges nothing, so the app's own sync receives the same messages later, and the machine refuses that second copy as a replay. The machine decrypts every Olm message in that batch, also one only the app's client reads (a call's media key), which the client then cannot read from its own copy. That costs nothing outside a call, because keys are sent again when the app's device joins one, and the service makes no catch-up while a call's foreground service runs. A message that arrives during a call in the background is still shown, with its text when the machine already has its room key. Only while Trinity Chat's page is on screen does the service hand a push to the plugin, and the running app decides what shows. A call Android refused the foreground service (`begin` answered `started: false`) has no such cover until Trinity Chat returns to the front and the start is retried: a key caught up then stays unreadable to the app until the next rotation. The catch-up runs only after a missing-key answer, only with at least 2 seconds of the push's 8 left, and reads one page (about 100 messages; a second page would need a `since`, which would acknowledge the first). The service sends nothing: no `since`, no key upload, query or claim, no key backup request, no to-device message and none of the machine's outgoing requests, and it requests no keys of the user's other devices (it switches the machine's room key requests off, as matrix-js-sdk does). So a message whose key the catch-up did not bring (a failed or oversized read, more than a page pending, too little time left), a message whose shield is red (a device this phone does not know, a device its cross-signing owner did not sign, a sender its session does not belong to, an identity that changed after it was verified; not a device of an owner for whom this phone holds no cross-signing identity, which has nothing to be signed with), a message whose room key was only imported, as from the key backup (a grey shield, treated as a missing key), an account on WASM crypto and a build without the library show "Encrypted message"; under the Notification text setting Always hide it decrypts nothing. iOS's extension follows the same rules, and makes no catch-up while the app runs ([iOS](../native-crypto/#ios-push)). JVM tests in both modules cover this with stand-ins for the homeserver and the crate, and a crate test (`a_room_key_delivered_again_changes_nothing`) pins that a room key delivered again changes nothing. The app keeps the manifest removal of the plugin's own messaging service and points the module's notification icon and accent at its resources in `res/values/push_notification_appearance.xml`.

Push on a device needs a git-ignored `android/app/google-services.json`. The build runs without it, but Android registers for push only when Firebase is initialized, so push stays unsupported and the app keeps presenting its own notifications. Once registered, the running app stops presenting message notifications while its page is hidden and leaves them to the service; reaction notifications and a visible app are unchanged.

Poll votes and live-location positions post nothing. When the event the service reads, after decrypting it or in the clear, has type `org.matrix.msc3381.poll.response`, `m.poll.response`, `org.matrix.msc3672.beacon` or `m.beacon` (`PushRenderRules.SILENT_TYPES`, mirrored on iOS and listed as `expected.silent` cases in `native/push-render/push-render-cases.json`), the resolver answers `PushOutcome.Ignore`. A server push rule cannot do this: encrypted, these events look like call rings (`org.matrix.msc4075.rtc.notification`), which carry the same `m.reference` relation, so a rule would also stop encrypted calls ringing. The cost is a push, and a brief wake-up, for each vote or position (about every 10 seconds while someone shares), and an event the device cannot decrypt still shows "Encrypted message". Under the Notification text setting Always hide the service decrypts nothing, so it cannot tell a vote or position from a message, and each one still posts "New message". Each silent one is also a data push that shows nothing; FCM may lower the priority of an app whose high-priority pushes often show nothing, which would delay real messages and rings, and how the push gateway sets priority for these is not yet checked. In the open app, decrypted votes and positions match no notifying rule; `quiet-event-types.spec.ts` (`data-access-notifications`) pins that.

Debug builds (including the E2E-only secondary package) contain the module's shell-only probe receiver that the installed-app suite uses to drive the renderer without FCM: it posts a notification with the app terminated, then taps it and checks that the room opens. On CI that suite shows the fallback "New message" body, because the native code does not trust the end-to-end proxy's certificate authority. A second test stores an already expired token and checks for "Open Trinity Chat to read this message", which needs no network. Three more, skipped on a build without native crypto, serve the renderer an encrypted event from a stub homeserver with the app terminated: one the app itself sent, whose text must show; the same event under a session ID the device has no key for, which must stay "Encrypted message"; and one a second user sent with a new session after the app was terminated, whose key the stub serves as a pending to-device message on `/sync`: its text must show, and the app, started again, must still read the room when its own sync delivers that key a second time. A real FCM token and closed-app delivery through the gateway need a physical device, and so does a real push for an encrypted message: decryption in a push has not run on a phone.

## Sign-in {#sign-in}

The Android app does not offer legacy SSO: on a homeserver that has it, the sign-in page hides **Continue with SSO** and says the server's single sign-on isn't supported in the Android app yet, keeping password sign-in when the server offers it. OAuth 2.0 sign-in opens the provider in Custom Tabs. See [sign-in callbacks](../../architecture/host-capabilities/#sign-in-callbacks).

## WebView renderer recovery {#renderer-recovery}

When Android kills or crashes the WebView's renderer (low memory, or a renderer crash), `MainActivity` detaches and destroys the dead WebView and recreates itself, which builds a new bridge and loads the app again, as after a restart: the session, and drafts the store had already written, come back. The recreated activity starts with a plain launcher intent, so the reload doesn't open the link or notification that first launched the app again. The same goes for an activity Android restores after it ended the process, and for one reopened from Recents; a share nobody has taken yet is kept. After three recoveries within five minutes, a further death falls back to Android's default, which ends the app, so a page that keeps dying can't reload forever (`RendererRecoveries`, with JVM tests). Recreating the activity also ends a running call, and `CallSessionPlugin` stops its foreground service. Android reports a dead renderer only from 8.0 (API 26); on 7.x the renderer usually runs in the app's process, so nothing changes there. The installed-app suite's `renderer-recovery.e2e.mts` crashes the renderer through CDP (`Page.crash`) on the emulator and checks the reload, the limit and the launch intent; a low-memory kill, which Android reports differently, and a physical device are untested.

## Links that leave Trinity Chat {#external-links}

A link followed in the WebView (in a message, a link preview, a location or a settings page) opens in whichever app Android picks for it. Capacitor ignores it when there is none, as on a device without a browser, so `ExternalLinksPlugin` opens these links itself and sends `linkNotOpened`, and Trinity Chat says that no app can open the link. Links to Trinity Chat's own pages keep Capacitor's handling.

## Calls {#calls}

Calls run in the WebView, in the Element Call frame. The manifest needs `MODIFY_AUDIO_SETTINGS` as well as `RECORD_AUDIO` and `CAMERA`: Capacitor's `WebChromeClient` asks for it with every microphone request and refuses the request when it is not declared, which also breaks voice messages. `CallSessionPlugin` starts `CallSessionService`, a foreground service that keeps the process, microphone and camera alive in the background. It declares only the service types whose runtime permission is granted (`microphone`, `camera`, else `mediaPlayback`), starts again each time Trinity Chat returns to the front during a call, to declare what a permission prompt has granted since or to retry a start Android refused, is never stopped from outside before it has reached the foreground (Android kills the app otherwise), and stops on `end`, on the notification's **Hang up** and when the task is removed. Neither a wake lock nor a Wi-Fi lock is held; Doze on a real device with the screen off for several minutes is untested. Legacy 1:1 calls need no native change: the same call session keeps them alive, and their media is captured in the main WebView frame instead of the Element Call frame. This has not been run on a device yet.

## Receiving shares {#share-target}

`MainActivity` declares `ACTION_SEND` and `ACTION_SEND_MULTIPLE` for any type. `ShareTargetPlugin` queues each intent until the web app asks for it (`pending` hands over the oldest, and the web app asks for the next once it has placed or dropped that one, so the rest stay in the host if the rooms page goes away or App lock comes down), so a share that starts the app waits through sign-in restore and App lock, and a second one does not replace it; a share to the running app arrives through `onNewIntent` and the `shareReceived` event. Only `content://` URIs whose provider belongs to another app (or another profile) are read; the rest are reported as unreadable. Once a share is handed over, the activity's intent is reset and the launch intent is marked handled in saved state, so a recreated or restored activity does not offer the same share twice, while one not yet handed over is offered again. `copy` writes each stream to `cacheDir/shared/<id>/<position>`, skipping one above the upload limit before it is fully copied and counting the ones it cannot read; the web app reads the copies and `discard` removes them, and anything left is removed at the next start. On the web side `ShareTargetService` (`libs/platform-native`) exposes the share and keeps one the host handed over after its subscriber left (App lock coming down as the share arrives) for whichever subscriber is there next; `ShareIntoRoomService` (`libs/feature/rooms`) asks for the conversation, one share at a time, adds the text to its draft and stages the files in its composer, after any files of an earlier share that still wait for that conversation. `share-target.e2e.mts` covers shared text to a running and a stopped app; shared files, and a share arriving while App lock is on, are untested on a device. A share that arrives while Settings or another page outside the rooms page is open waits until the rooms page is shown.

## Test native behavior natively {#native-behavior}

Use an installed-host journey for permissions, system Back, app lifecycle, native secure storage, push, badges, keyboards, touch gestures, and WebView TLS. A mobile browser profile remains useful for layout but cannot prove these paths.

Read [platform integrations](../../development/platform-integrations/) and [desktop and native tests](../../testing/desktop-and-native-tests/).

App icons and splash screens are generated from shared sources; see [application icons](../electron/#application-icons).
