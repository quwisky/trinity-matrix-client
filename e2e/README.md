# Trinity e2e

This is the entry point for running Trinity's browser, host, and protocol journeys. Use
repository commands rather than invoking Playwright or Docker directly: each registered
target owns its build, services, credentials, teardown, and ignored artifacts.

[Matrix E2E tests](../apps/docs-developers/src/content/docs/testing/matrix-e2e-tests.md#shared-resources) explains that
ownership model. [Commands](../apps/docs-developers/src/content/docs/reference/commands.md)
is the canonical command list; [Testing strategy](../apps/docs-developers/src/content/docs/testing/testing-strategy.md) explains what a
result proves.

## Choose a task

| You need to check                                           | Start with                                               |
| ----------------------------------------------------------- | -------------------------------------------------------- |
| Pull-request-classified E2E coverage                        | `pnpm e2e`                                               |
| Every required E2E suite available locally                  | `pnpm e2e:all`                                           |
| One product workflow in Chromium                            | `pnpm e2e:browser`, or focused `trinity-e2e-browser:e2e` |
| Production PWA startup, routing, or offline behavior        | `pnpm nx run trinity-e2e-web:production-pwa`             |
| Production Web renderer behavior                            | `pnpm e2e:web`                                           |
| Matrix protocol flow, verification, media, rooms, or search | `pnpm e2e:protocol` or focused `pnpm e2e:<flow>`         |
| Live login discovery smoke                                  | `pnpm smoke:login`                                       |
| Installed Android app behavior                              | `pnpm e2e:mobile`                                        |
| Launched Electron shell behavior                            | `pnpm electron:e2e`                                      |

Install browser binaries before a browser suite:

```bash
pnpm exec playwright install chromium webkit
```

## Before running a suite

Check its prerequisites. Docker is required by homeserver-backed suites unless `TRINITY_E2E_HOMESERVER_RUNTIME=native` runs Synapse and Caddy, plus Dex and Mailpit when `dex` and `mailpit` are on `PATH` (and Sydent with Mailpit), as host processes (see the Matrix E2E guide). Android requires a
dedicated API 36 emulator, its SDK and JDK 21; Electron needs its separately installed
shell dependencies and a display; iOS needs macOS, Xcode, the pinned iOS Simulator and the native homeserver runtime
(`pnpm e2e:mobile:ios`). The aggregate preflights selected suites.

The disposable homeserver is Tuwunel unless `TRINITY_E2E_HOMESERVER` selects `synapse` or `tuwunel-oauth`
(see the [Matrix E2E guide](../apps/docs-developers/src/content/docs/testing/matrix-e2e-tests.md#choose-homeserver)).
The disposable homeserver stack uses fixed ports and shared state. Run homeserver-backed commands
sequentially, never in parallel. Lifecycle targets and aggregates are uncached and serialized;
let them start and stop their own services. Do not start a competing Docker stack, server,
emulator, or Playwright process. A missing prerequisite is unavailable validation, not a pass.
Every current registered suite except `mobile.ios` is required by the full local gate; `pnpm e2e:all` skips iOS where its preflight fails.

## Focus a canonical browser journey

The canonical browser target remains the owner even when selecting one file or title:

```bash
pnpm nx run trinity-e2e-browser:e2e -- conversations/message-links.spec.mts
pnpm nx run trinity-e2e-browser:e2e -- --grep "message link"
```

The browser suite uses a development build and the disposable homeserver. It cannot prove a
production service worker, installed Android app, or Electron boundary; choose the matching task above
when that boundary matters. Browser specs live directly under
`e2e/browser/journeys/<capability>/`; `node scripts/e2e-suite-registry.mjs check` (part of `pnpm architecture:check`) rejects a spec outside a known
capability folder, a capability folder with no spec, and specs left in the former `e2e/playwright/` root.

## Mobile (Android and iOS)

Playwright owns renderer journeys (`e2e/browser`, including touch and mobile viewport
profiles) and Electron. `pnpm e2e:mobile` runs the WebdriverIO and Appium suite in
`e2e/mobile`, which owns installed-app behavior. It builds the production Capacitor app,
installs it on a validated dedicated emulator, and can clear the test application and change
ADB reverse mappings. For the run it also hides Android's system error dialogs (the
`hide_error_dialogs` global setting, restored afterwards) and closes any already open, since an
"isn't responding" dialog holds input focus. Set `TRINITY_ANDROID_SERIAL` only for a
disposable dedicated emulator.

Mobile layer rule: a test belongs in `e2e/mobile` only if it needs the installed app (native plugin, OS UI, hardware or system event, deep link). Everything else stays in `e2e/browser`.

- Prerequisites: Android SDK, the `Trinity_API_36` AVD, JDK 21 and Docker (homeserver).
  Create the AVD from an API 36 Google APIs image for your host's architecture; CI uses
  x86_64, and Apple-silicon Macs can only run arm64-v8a. The emulator needs a working
  hypervisor, so it does not boot inside a VM without nested virtualization.

  ```bash
  # Apple silicon (use x86_64 on Intel and Linux hosts)
  sdkmanager "emulator" "system-images;android-36;google_apis;arm64-v8a"
  avdmanager create avd -n Trinity_API_36 -k "system-images;android-36;google_apis;arm64-v8a" -d pixel_7
  ```

- `pnpm e2e:mobile` installs the pinned UiAutomator2 driver into the repo-local `.appium`
  (`node scripts/setup-appium.mjs` does that step alone), then runs every spec.
- `pnpm e2e:mobile -- --spec e2e/mobile/specs/<file>.e2e.mts` runs one spec.
- Artifacts land in `dist/.playwright/trinity-e2e-mobile/<run-id>/mobile.android/wdio`
  (Appium log, JUnit, failure screenshots and native hierarchies). Text artifacts are
  scrubbed of Matrix ids, tokens and passwords when the run completes.
- CI runs this as two `mobile-e2e` jobs, with no retries. Each selects half the specs
  through `TRINITY_MOBILE_SPECS` (comma-separated paths relative to `e2e/mobile`, listed in
  `.github/workflows/ci.yml`); `TRINITY_MOBILE_SPECS=./specs/smoke.e2e.mts pnpm e2e:mobile`
  narrows a local run the same way.
- iOS: `TRINITY_E2E_HOMESERVER=synapse TRINITY_E2E_HOMESERVER_RUNTIME=native TRINITY_E2E_SSO_PROVIDER=mock pnpm e2e:mobile:ios`
  on macOS with Xcode, `caddy` and a Python 3 new enough for the pinned Synapse (the system Python 3.9 is too old) on `PATH`, plus `dex` (`brew install dexidp`) for the
  SSO spec, which skips without it. That spec signs in through Dex's form-free mock connector,
  because the Simulator drops keystrokes typed into the Safari view; without
  `TRINITY_E2E_SSO_PROVIDER=mock` the homeserver keeps Dex's password form and the spec skips. It builds the simulator app, installs
  the pinned XCUITest driver, then boots (or reuses) the pinned `iPhone 17` on `iOS 27.0`
  (override with `TRINITY_IOS_DEVICE`, `TRINITY_IOS_RUNTIME` or `TRINITY_IOS_UDID`), installs the
  app and trusts the run's Caddy root in the Simulator keychain. The first session builds
  WebDriverAgent (about 7 minutes) into `dist/ios-wda`. The nightly builds both before the suite
  (`TRINITY_IOS_PREBUILT_APP=1`, `TRINITY_IOS_PREBUILT_WDA=1`). Artifacts land under `mobile.ios/`.
- Platform-only tests call `onlyOn('android' | 'ios', reason)`, which skips with the reason in
  the run log; Back for open panels, attachments, location, notifications, share and App
  lock's app-switcher cover (`app-lock.e2e.mts` reads `FLAG_SECURE` from the window manager)
  are Android-only. The same spec gives the emulator a screen lock and a fingerprint through
  Settings, unlocks with the emulated sensor (`mobile: fingerprint`), and clears both after.
- Device-rendered push: `push-render-ios.e2e.mts` (iOS only) drives the extension's rendering
  path through a debug-only `PushHandoff.renderProbe` call inside the app, because the Simulator
  neither launches notification service extensions for `xcrun simctl push` nor completes APNs
  registration on ad-hoc builds. `push-render-android.e2e.mts` (Android only) drives
  `DevicePushHandler` through the debug-only, DUMP-protected `PushRenderProbeReceiver` (from the
  `@trinity/capacitor-push` module's debug source set) with the app terminated, reads the
  notification shade, then taps the notification and checks that its room opens; on CI the
  native code does not trust the run's Caddy CA, so the body there is the fallback "New
  message". Both specs also store an already expired token through the plugin and check for
  "Open Trinity Chat to read this message", which needs no network. Both also migrate an expired token
  whose endpoint is a stub on port 8449 (ADB reverse on Android, under a debug-only network security
  config), and expect the stub's message text, so the renderer's refresh is exercised; on iOS that is
  the probe's wiring, not the extension's. Neither shows a real FCM token,
  the extension launching, locked-phone rendering or closed-app delivery through
  `push.trinityproject.dev`, and the iOS spec does not cover tap-to-open.
- Native token refresh: `token-refresh-dex.e2e.mts` (iOS only, skips without `dex` on `PATH`) sends
  real refresh grants from the plugin's native refresher to a Dex of its own: rotation, the rotated
  token surviving a relaunch and its launch sweep in the keychain, a refused grant and a network
  failure. It calls the PushHandoff plugin from the WebView and does not drive a Matrix session,
  because Synapse does not accept Dex's tokens; it seeds token-less OAuth registry entries, which
  keep the records through the sweep and start no client. It starts its own Dex because the stack's 2.46.1 hangs on a refresh grant
  ([dexidp/dex#5017](https://github.com/dexidp/dex/issues/5017)).
- Native OAuth tokens: `mas-native-tokens.e2e.mts` (Android only, skips without the MAS stack)
  signs a fresh account in on MAS's real pages in a Custom Tab, then waits through a real refresh
  by the native vault, a restart, the upgrade from an older build's stored tokens, and a session
  ended at MAS through re-auth to a new device. An admin sign-in from Settings comes back to the
  admin area, and Close leads to Rooms. `TRINITY_E2E_MAS=1` adds the stack, and makes the
  runner put this run's Caddy root in the emulator's system store (needs `adb root`, so a
  `google_apis` image; gone at the next reboot), because native code trusts nothing else, and give
  Chrome flags that skip its first-run screens and its certificate check. No app build changes.
  It reads tokens on the device and compares digests. It sees that no token request left the
  WebView through Resource Timing, which gives URLs, not bodies, and it revokes with the access
  token, since the vault never hands out the refresh token. CI runs it in the non-blocking
  `mobile-mas-e2e` job.
- CI runs iOS in the `E2E (iOS nightly)` workflow, never on pull requests.

## Calls

The call journey joins a real two-party call through LiveKit. It skips unless
`TRINITY_E2E_CALLS=1` adds LiveKit and lk-jwt-service to the Synapse stack:

```bash
TRINITY_E2E_HOMESERVER=synapse TRINITY_E2E_CALLS=1 pnpm nx run trinity-e2e-browser:e2e -- conversations/call.spec.mts
```

See [Run the call journey](../apps/docs-developers/src/content/docs/testing/matrix-e2e-tests.md#call-journey).

## Sign-in through MAS

The journeys for a server that signs in through Matrix Authentication Service (MAS) skip unless
`TRINITY_E2E_MAS=1` adds MAS and a Synapse of its own to the stack: sessions, QR sign-in, and
server administration's separate admin sign-in, accounts and sign-up codes.

```bash
TRINITY_E2E_MAS=1 pnpm nx run trinity-e2e-browser:e2e -- accounts/mas-session.spec.mts
TRINITY_E2E_MAS=1 pnpm nx run trinity-e2e-browser:e2e -- server-administration/server-admin-mas.spec.mts
TRINITY_E2E_MAS=1 pnpm nx run trinity-e2e-browser:e2e -- server-administration/server-admin-mas-accounts.spec.mts
TRINITY_E2E_MAS=1 pnpm nx run trinity-e2e-browser:e2e -- server-administration/server-admin-mas-codes.spec.mts
```

See [Run the MAS journeys](../apps/docs-developers/src/content/docs/testing/matrix-e2e-tests.md#mas-journeys).

## MSC2545 image-pack management

The image-pack journey is shared by browser and Electron wrappers. It
covers finding a pack, adding and removing an account reference, selecting it in a room,
and sending its sticker against the disposable homeserver. Run its browser copy through the owner:

```bash
pnpm nx run trinity-e2e-browser:e2e -- conversations/stickers-custom-emoji.spec.mts
```

Use Electron when the host boundary is part of the change. Their prerequisites
and cleanup rules still apply.

## Protocol suites and remote mode

Focused protocol commands such as `pnpm e2e:verify`, `pnpm e2e:verify:qr`, and
`pnpm e2e:media` use disposable accounts and the lifecycle-owned stack by default.
Remote mode is opt-in with `TRINITY_E2E_PROTOCOL_MODE=remote` and requires all of
`TRINITY_HS`, `TRINITY_USER`, and `TRINITY_PASS`. The homeserver must be an absolute HTTPS
URL with no embedded credentials. `e2e:rooms` and `e2e:search` also require
`TRINITY_SECONDARY_USER` and `TRINITY_SECONDARY_PASS`; a partial set is rejected before work
starts. The exact validation is owned by [`e2e/protocol/runtime.mts`](protocol/runtime.mts).

Remote mode can create rooms, messages, account data, and encryption state. Use dedicated test
accounts, never a personal account. It keeps normal TLS verification and suppresses traces so
credentials cannot enter artifacts. The aggregate protocol gate remains disposable-only.

## Results and failure handling

Runs write traces, screenshots, reports, and summaries under ignored
`dist/.playwright/` paths. Inspect the first failure and its retained diagnostics before
retrying. A retry can identify a flaky first attempt; it does not make an initial failure
a clean pass. For review, record command, exit status, host, and unavailable prerequisites.

## Where former detail moved

- Suite ownership, fixed-port sequencing, and shared resources:
  [Matrix E2E tests](../apps/docs-developers/src/content/docs/testing/matrix-e2e-tests.md#shared-resources).
- Exact commands and focused protocol aliases:
  [Commands](../apps/docs-developers/src/content/docs/reference/commands.md).
- Validation choice, source-shape guards, and result limits:
  [Testing strategy](../apps/docs-developers/src/content/docs/testing/testing-strategy.md).
- Web, desktop, Android, and iOS prerequisites:
  [Platforms](../apps/docs-developers/src/content/docs/platforms/web-and-pwa.md).
