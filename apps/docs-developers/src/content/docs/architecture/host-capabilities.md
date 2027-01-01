---
title: Host capabilities
description: Use negotiated browser, Capacitor, and Electron operations without scattering platform checks.
audience: developer
contentChannel: develop
canonicalTopic: architecture-host-capabilities
pageType: explanation
platforms: [web, desktop, android, ios]
---

Trinity models platform behavior as narrow host operations. Application and feature code consume those contracts; the selected browser, Capacitor, or Electron adapter decides whether and how an operation is supported.

## Negotiate once, consume explicit support {#capability-manifest}

The protocol-versioned host manifest covers authentication handoff, deep links, Back, file export, notification presentation, location, badges, secure storage, lifecycle, update checks (the web app's service worker; the desktop app's self-update is not a negotiated operation, see [data and updates](../../platforms/electron/#data-updates)), the desktop title bar (overlay colours, the application menu, the system-title-bar preference and relaunch), and App lock's user presence (the system prompt and the Trinity Chat PIN), lock integration (the desktop menu item, power events and the hold before showing a window hidden while App lock is on; on phones, only the hold below) and screen privacy (the mobile app-switcher cover, which reports whether it also blocks screen capture, and the dismissal of native UI Trinity Chat presented, on each lock). Every operation reports `supported` or a stable unavailable reason such as `not-supported` or `protocol-mismatch`.

On phones, a suspended web view comes back with its last frame, before the page can lock. So while App lock is on, `AppLockPlugin` puts a plain background over the web view when the app goes to the background, and the page's `coverPainted()` takes it down: at once if nothing locked, otherwise after the lock screen has painted. A release that arrives in the background is ignored, and the host removes the background by itself 3 seconds after the return, so a page that crashed can't leave the app covered.

A negotiation that fails as a whole (every operation `host-rejected`) is not an answer. The Electron adapter does not keep it, and startup stops with Retry. A reader that starts before startup negotiates and lives on after it (lock requests, lifecycle events, the title bar colours) uses `HostCapabilitiesService.answered()`, which waits through such a failure for the answer the Retry gets and never asks again itself. A reader that already settled on the failure listens to `recovered` (App lock re-reads presence support). `not-supported` and `protocol-mismatch` are answers and stay final.

Until a negotiation has succeeded, nothing reads "no grant" as "the host has none". `SecureStorageService` rejects instead of choosing the unprotected web store, in flight or failed, and chooses again on the next call. While the negotiation is failing, the Electron user-presence adapter reports the PIN store as unreadable, so an App lock whose setting cannot be read either locks, and its `clearPin()` reports a failure. The full reset asks the host once more and, if it still has no answer, refuses before deleting anything and reports that it could not erase; the next attempt is a whole reset again. Once the keychain is reachable, a reset whose registry clear failed holds back one Preferences entry on the desktop keychain only: the account registry, because there it is the only map to the keychain entries. Everything else in Preferences is wiped, the App lock setting included. The reset first marks that registry, so it names its accounts for the next reset but restores none of them: the next start reads it as corrupt local state and offers the reset. When the mark cannot be written, the App lock setting, its PIN and the rest of Preferences stay too, and the reset reports both stores as unfinished, so no account opens without its App lock. A registry that cannot be read, has the wrong shape or names no account never holds the wipe back, and on the web, on mobile and on a desktop without a keyring Preferences is always wiped whole; where crypto is native an empty registry is then written back, so the next start sweeps the crypto stores a failed native wipe left. A keychain delete that could not read its store file rejects, so that reset stays unfinished; a store file that is not a JSON map is emptied by the delete.

Unsupported and disabled behavior is an expected state. Do not infer support from the user agent, a global object, screen size, or the presence of one unrelated plugin.

## Keep operations narrow {#narrow-operations}

Each operation has its own interface and Observable outcome. This prevents one broad bridge from exposing platform internals to product code and lets a host support only the operations it implements.

An outcome is `completed`, `unavailable` or `rejected`. File export adds `cancelled`: the host reported the native share sheet as dismissed, so it may not have saved anything. On Android this also covers a share target that kept Trinity Chat in the foreground, such as Copy. Consumers report neither success nor failure for it. Browser and desktop downloads cannot observe a cancel, so they never return it. The phone apps pass the file to the host in 3 MiB parts, because the host holds each plugin call in memory several times over; do the same for any other large file.

Electron renderer code crosses a validated preload bridge. Capacitor adapters wrap native plugins. The Web adapter supplies browser behavior or an explicit unavailable result. Application Runtime combines these results into startup and recovery state without leaking raw host errors.

## Preserve semantic inputs {#semantic-inputs}

Pass a semantic destination to deep-link, notification, and Back flows. Treat values received from a host as untrusted input and validate them before applying them to Workspace or a Matrix operation. A host diagnostic contains a stable code, never a URL, token, file content, account ID, or native exception payload.

Removing an account or erasing the device takes back the notifications the running app showed: `PushHandoffService.forget()` calls the presentation operation's `withdraw`, for one account or for all, and the removal calls it once more after the client has stopped, for a message that arrived meanwhile. The phones' closed-app renderers clear their own when the handoff entry goes. The desktop shell reaches only what it showed since it started, except on macOS, where an erase clears the app's whole Notification Center list.

The app opens a room from `dev.trinityproject.trinity://matrix.to/#/<room id or alias>[/<event id>][?via=...]`, which is a matrix.to link behind the app scheme. The host navigation adapter validates it with `parseTrinityRoomLink` and leaves it in `InboundRoomLinkService`; the Rooms shell then opens it as it opens a tapped matrix.to link, with the `deep-link` origin. A link that arrives while signed out waits for the Rooms shell. Android cannot route https `matrix.to` links to the app, because App Link verification needs assetlinks on that domain. On desktop, Trinity Chat Next registers `dev.trinityproject.trinity.next` instead: the Electron host adapter moves its links back onto `dev.trinityproject.trinity:` before the host navigation adapter parses them, drops links on stable's scheme, and sends sign-in callbacks to the app's own scheme (see [release channels](../../platforms/electron/#release-channels)).

## Sign-in callbacks {#sign-in-callbacks}

Sign-in returns to `/sso-callback`: on the web as a page of the app, in the apps on the app scheme (`dev.trinityproject.trinity:/sso-callback` for OAuth 2.0, `dev.trinityproject.trinity://sso-callback` for legacy SSO). OAuth 2.0 opens the provider in the in-app browser (Custom Tabs, the Safari View Controller) and its callback arrives as a deep link. Legacy SSO asks the authentication handoff for a private callback, one that comes back to Trinity Chat alone. On iOS the Capacitor adapter opens the homeserver's page in an ephemeral `ASWebAuthenticationSession` (`@trinity/capacitor-auth-session`), which returns the callback to the adapter rather than through the system's URL routing, and the adapter passes it on as a received link. That the callback reaches no other app relies on Apple's documented `ASWebAuthenticationSession` behaviour, which only a device can confirm. Android has no such session, so `privateCallbackSupported()` is false there, the adapter rejects the request, and the sign-in page hides **Continue with SSO** and explains that the server's single sign-on isn't supported in the Android app yet. The web and desktop are unchanged. On every host the handoff opens web addresses only (`isSafeExternalUrl` in `@trinity/runtime/host`: `https:`, and `http:` for a homeserver in development), the rule `ExternalBrowserService` applies to every other page; anything else is refused and the sign-in page says it couldn't open. A callback link that no waiting sign-in expects is dropped, except on the sign-in page, which explains an answer that came too late.

## Add or change an operation {#change-operation}

Update the shared contract first, then each host adapter and its contract tests. Keep the application consumer host-neutral. Run the host architecture guards in addition to the affected unit and launched-host checks:

```bash
pnpm architecture:check
```

Static checks can prove contract shape and adapter selection; only the actual browser, Electron process, emulator, simulator, or device proves host behavior.

Read [system overview](../system-overview/) for composition and [workspace and navigation](../workspace-and-navigation/) for deep-link ownership.
