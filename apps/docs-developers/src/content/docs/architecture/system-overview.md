---
title: System overview
description: Understand how Trinity Chat shares one Angular application across web, desktop, Android, and iOS hosts.
audience: developer
contentChannel: develop
canonicalTopic: architecture-system-overview
pageType: explanation
platforms: [web, desktop, android, ios]
---

Trinity Chat is one end-to-end encrypted Matrix client delivered through four host environments. The Angular application and its libraries are shared; the Web/PWA runs the bundle directly, while Capacitor and Electron package the same root `www/` output.

## Runtime shape {#runtime-shape}

The main parts have distinct responsibilities:

| Part                  | Responsibility                                                                                    |
| --------------------- | ------------------------------------------------------------------------------------------------- |
| `apps/trinity`        | Select routes, environment values, lazy features, and application providers                       |
| Application libraries | Coordinate startup, workspace navigation, appearance, search, and badge state across capabilities |
| Data-access libraries | Own product capability state and isolate Matrix SDK access                                        |
| Feature libraries     | Present workflows and connect UI to capability APIs                                               |
| Component libraries   | Provide reusable, domain-neutral Trinity controls and layouts                                     |
| Runtime libraries     | Supply policy-free projection, preference, and host primitives                                    |
| Host adapters         | Translate browser, Capacitor, and Electron behavior into shared host contracts                    |

`provideTrinityApplication()` is the host-neutral composition boundary. It installs zoneless Angular change detection, the router, capability providers, shared UI providers, host capabilities, and the Application Runtime adapter. The application entrypoint supplies routes, environment configuration, build information, and lazy dialog loaders.

## Startup and steady state {#startup-steady-state}

Application Runtime owns ordered startup: negotiate the host, take the session lock (web and PWA), hydrate preferences, restore accounts, prepare session capabilities, restore Workspace, then open readiness and ongoing session streams. A feature does not start a parallel application lifetime.

The startup watchdog allows the sum of each stage's longest producer budget, which is minutes. So the startup screen does not wait that long in silence: after 15 seconds without a stage advancing, it shows "Still starting…" with "Retry startup", "Remove account" (once an account is restored) and "System status". Both recoveries end the current attempt the way the watchdog would and run the ordinary blocked-startup recovery, so no second attempt runs beside it. A removal starts again from account restoration, so nothing of the removed account carries over.

After startup, capability services project authoritative Matrix or host events into read-only signals. Feature components render those signals and invoke finite commands. The result of a command normally returns through the same event projection rather than a second hand-maintained application store.

### One running tab on the web {#session-lock}

Every tab of one origin shares the same IndexedDB sync and crypto stores, and two tabs running their own Matrix clients on them can duplicate one-time keys, lose room keys and race the sync token. The `session-lock` stage therefore runs after host negotiation and before anything opens a Matrix client, a crypto store or account data: the tab takes the `trinity-session` Web Lock through `SessionLockService` (`@trinity/platform-native`).

- A tab that gets the lock continues startup and keeps the lock for the life of the page.
- A tab that finds it taken queues for the lock (runtime phase `waiting-for-session`). It keeps the startup spinner for 500 ms, so a reloaded tab that is granted its old page's lock a moment later never flashes the notice, and then shows "Trinity Chat is open in another tab". When the holder closes or crashes, the first tab in the queue continues startup by itself from preference hydration; the wait is outside the startup watchdog.
- "Use here" asks the holder on the `trinity-session` `BroadcastChannel`. The holder's `SessionHandoverWorkflow` first waits for a sign-out, erase, account restore, encryption setup or identity reset running there, and for a new recovery key on screen to be confirmed as saved (`TrustUnfinishedWorkService`); if that takes longer than 15 seconds it keeps the session. It then stops syncing, gives messages and uploads already on their way up to five seconds, stops its clients without wiping anything, closes dialogs, keeps text messages that still have not reached the server (`UnsentDraftsWriter`: a room message stays held by its transaction id and comes back on the room's timeline, [waiting to send](../matrix-integration/#waiting-messages) under the same transaction id if it was on its way or failed only for now, and otherwise as a failed message with Retry and Delete; a thread reply goes back into its thread draft, without its quote, a spoiler as `/spoiler`) and reloads its page in place (`AppRestartService.reload()`). It never releases the lock itself: the browser frees it as the old document unloads, after its clients have stopped. The fresh document waits like any other tab and, when it takes the lock again, lands on the route it showed. Unfinished uploads are dropped. The requesting tab offers "Try again" after 15 seconds and stays queued; if the browser drops a queued request, the tab offers "Try again" too, which queues again.
- Without the Web Locks API (plain HTTP on a LAN address is not a secure context) startup blocks with `session-lock-unavailable` and shows "Trinity Chat needs a secure connection". Trinity Chat never starts without the lock.

The desktop and mobile apps take no lock. Electron allows one instance (`app.requestSingleInstanceLock()`) with one main window and denies new windows. Android runs one `singleTask` activity, and iOS turns multiple scenes off; its `NotificationService` extension is a second process, but it runs no `matrix-js-sdk` client and reaches the native crypto store only under the store's lease (see [the notification extension](../../platforms/native-crypto/#ios-push)). Whether `capacitor://localhost` is a secure context for Web Locks is unverified, so taking the lock there could block the app.

## How requests move {#request-flow}

A typical room action moves through these boundaries:

1. A feature component invokes a public data-access command.
2. The data-access adapter calls `matrix-js-sdk` for the exact active account and room.
3. SDK events invalidate or reconcile the owned projection.
4. Read-only signals update the `OnPush` UI.
5. Workspace remains responsible for the canonical destination and browser history.

Use [capability ownership](../capability-ownership/) to select the owner, [dependency boundaries](../dependency-boundaries/) before adding an import, and [host capabilities](../host-capabilities/) before branching on an environment.
