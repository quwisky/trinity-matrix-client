# Push notifications

Use this private reference when changing, operating, or diagnosing Trinity's
notification pipeline. Public host prerequisites live in the developer site.

## Choose the layer that owns the task

| Need                                               | Owner and boundary                                                                                                     |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Decide whether a Matrix event is eligible          | Server-side Matrix push rules, stored per account and shared with that account's other clients.                        |
| Present an alert while Trinity Chat is connected   | The Notifications capability and the selected web, desktop, or native host presentation adapter.                       |
| Wake a suspended iOS or Android installation       | A Matrix pusher registered for the device token and the build's push gateway.                                          |
| Open an account, room, or event from an activation | Application Runtime submits a typed intent; Workspace owns the account transition, room readiness, and URL projection. |

Keep those paths separate. A successful pusher registration does not prove FCM or
APNs delivery, and a local alert does not require mobile-push infrastructure.

## Change Matrix push rules

Room modes map to Matrix rules in [`room-push-rules.ts`](../../libs/data-access/notifications/src/lib/room-push-rules.ts), which [`RoomNotificationsService`](../../libs/data-access/notifications/src/lib/room-notifications.service.ts) calls.
`all` has no enabled room-specific mute rule; `mentions` leaves highlight rules
available; `mute` uses an override rule so it wins before highlights. Existing
standard rules are disabled rather than deleted, and legacy action shapes remain
readable for interoperability.

A rule write is a compensating transaction. It refreshes the server rules before
snapshotting affected rules, serializes writes that replace the shared rules
cache, verifies the requested postcondition, and restores exact prior bodies and
enabled states after a partial failure. Restoration does not overwrite a newer
remote edit; an unconfirmed restoration remains visible as an error. A merged
room row applies the operation to its contributing accounts and reports a mixed
result when their modes differ.

Account toggles map to predefined rule aliases, because homeservers can expose
both legacy and current intentional-mention rules. A toggle reads on only when its rule
is enabled and its actions notify, because other clients can silence a rule by emptying
its actions; switching such a toggle on writes the spec's predefined actions back.
Keyword rules address their
rule ID, preserve server-defined rules, and reject `*` and `?`: those characters
would create a cross-client wildcard notification rule rather than a literal
keyword.

## Deliver and activate local notifications

Notifications are projected from each live account after its first successful
sync. The policy suppresses historical/backfilled events, self-sent events, an
already focused active room, events whose account rules do not notify, and
previously delivered events. Encrypted events wait for their decrypted form so
rule scoring and previews do not use ciphertext; pending and delivered state is
each capped at 500 entries.

A message that arrives after an interrupted sync gets only its unread badge when it is more
than two minutes old. An interruption is more than two minutes since the last completed sync,
measured on the wall clock because a wake need not pass through `Reconnecting` or `Error`. It
lasts through the batch after the one that ended the gap, since a long-poll held through the
sleep can answer before the catch-up. Age is the server's `unsigned.age`; without one the message
notifies. The check runs when the timeline event arrives, so it covers messages awaiting
decryption and reactions. A slow federated message still notifies outside an interruption.

The gap runs from the last completed sync, which can be up to 30 s before a drop starts, and the
SDK waits 2-7 s before its first keepalive. So after a drop of about 85 s or more, a slow federated
message gets only its badge. A recent message notifies after a drop of any length.

Two cases still notify: a response held through the sleep carries the age from when the server
answered, so its messages read as recent, and a message queued for decryption before the sleep
notifies when its key arrives afterwards.

Three cases lose notifications:

- Web delivery is page-driven, so a browser that freezes a hidden tab and thaws it periodically
  leaves every message over two minutes old at each thaw with only its badge.
- A stall on an awake machine can pass two minutes: the 110 s `/sync` abort, the keepalive delay
  and one failed `/versions` retry are enough. Messages stuck for over two minutes then get only
  their badge.
- A first sync over two minutes counts as a gap even on an awake machine, such as a large account
  signing in. A message sent four minutes earlier that arrives in the second batch gets only its
  badge, a recent one notifies, and the third batch is clear.

Host presentation is a separate capability. Electron requests native display
through its main-process bridge, Capacitor uses the native presentation adapter,
and the web adapter uses the browser or controlling service worker. A host result
can be unavailable, denied, timed out, or failed without changing Matrix read
state or Workspace ownership.

A notification shown by the service worker outlives the page. It carries the URL Angular's worker
opens when no window is left: the room at the message, or the room list for an invitation.

Application Runtime therefore displays Room-rule and presentation health separately. A failed
Room-rule projection means its last known setting may be stale, not that alerts stopped. A denied
permission is disabled and an unsupported host is expected. A browser permission nobody decided is
recoverable health of its own: Trinity Chat does not ask at launch, because Firefox and Safari only
prompt from a click, so the **Allow notifications** button in System status asks. A lost presentation/activation owner
is recoverable health. Failure to show one alert or open one activation is a contextual incident,
so it does not leave a permanent outage banner or expose its title, body or destination.

An accepted activation is an immutable account, room, and event destination.
[`NotificationSessionService`](../../libs/application/runtime/src/lib/composition/notification-session.service.ts)
forwards it to Workspace. Workspace performs the account switch and room-ready
transition, repairs an unavailable room to a safe destination, and projects the
location. Do not derive activation authority from a Room component, route
parameter, or shell store.

An inactive account restores in the background after a start, so a tap that starts Trinity Chat can name
an account that is not live yet. `NotificationSessionService` holds the tap until that account has
restored. When the restore fails, or the account leaves the device meanwhile, the tap reports that
the message could not be opened; it never opens the room as another account. A push whose tag
matches no account on this device only opens the app.

A click on a web notification with no window left starts Trinity Chat at a URL instead. Workspace waits
for the account in it in the same way, on a reload or a shared address too, and gives up when the
person opens something else meanwhile, Settings over the rooms included.

A room the account is only invited to can't be opened, so its tap shows the room list. When the
cache does not hold the tapped room yet, the tap waits up to ten seconds for the first sync to tell.
A waiting tap is dropped once the person has opened something else.

### Reaction notifications while connected

`ReactionNotificationSettingsService` stores the opt-in as
`dev.trinityproject.trinity.reaction_notifications` account data (`{ enabled: boolean }`, default `false`).
Accounts that still hold the retired `eu.qwky.trinity.reaction_notifications` event are read from it, and `NotificationService` copies it to the new name once for every signed-in account.
It does not alter server push rules or pusher registration. Each account's notification lifetime
owns a `ReactionNotificationBatch` for live `m.reaction` annotation events. The original message
must belong to that account; own reactions, ignored senders, redactions, history and backfill are
excluded. The master disable and room mute are checked again before delivery; mentions-only room
mode still permits opted-in reaction alerts. Existing sound and visibility policy applies.

Batches are keyed by room and original message within the owning account. A two-second quiet
window has a ten-second maximum burst duration. Each batch counts distinct people and reaction
keys, with at most 100 pending batches, 100 reactions per batch and 500 deduplicated event IDs.
Missing targets are fetched through the exact owning client and decrypted before previewing;
lookup has a ten-second deadline and unavailable targets are suppressed. Detaching an account or
presentation owner releases timers and subscriptions so late lookup results cannot present.

The presentation tag distinguishes reactions from messages and includes the original target.
Activation carries that original message ID through the existing Workspace contract. This is
the running-app scope of [issue #486](https://github.com/quwisky/trinity-matrix-client/issues/486);
closed-app reaction push and gateway/iOS filtering remain deferred.

## Configure and register mobile push

Mobile push needs a gateway that can deliver to the platform service. Trinity Chat
registers one pusher per signed-in account using the installation's device token
as the shared `pushkey`. It uses `event_id_only`, so the gateway receives event
and room identifiers, unread counts, priority, and pusher metadata rather than
message text. Each pusher also sends `trinity_render: "device"`: Android receives a
data-only message and iOS an alert with `mutable-content: 1`, both rendered on the
device (below).

### Provision the gateway and native build

1. The gateway is the [Trinity push gateway](https://github.com/quwisky/trinity-push-gateway),
   deployed and credentialed outside this repository; platform credentials belong on the
   gateway, not in Trinity's `PushConfig`.
2. The gateway is build configuration. Both
   [`environment.ts`](../../apps/trinity/src/environments/environment.ts) and
   [`environment.prod.ts`](../../apps/trinity/src/environments/environment.prod.ts) point
   at it:

   ```ts
   push: { gatewayUrl: 'https://push.trinityproject.dev/_matrix/push/v1/notify' },
   ```

   A fork sets its own URL there, or `null` to build without native push. There is no
   device override: the former Settings → Notifications → Push gateway setting is gone, a
   saved override from an earlier build is deleted at startup
   ([`retired-push-gateway.ts`](../../libs/data-access/notifications/src/lib/retired-push-gateway.ts)),
   and an imported settings file (export format version 4) that still carries `push.gateway`
   imports with that entry ignored and a warning.

   [`PushConfig`](../../libs/data-access/notifications/src/lib/push-config.ts)
   accepts `gatewayUrl` and an optional base `appId`. Omitting `appId` uses
   `dev.trinityproject.trinity`. `PushService` appends the platform suffix, so the gateway's
   entries are `dev.trinityproject.trinity.android` and `dev.trinityproject.trinity.ios`, or the
   equivalent suffixed names for a custom base ID. The gateway's app key is
   distinct from the native bundle/package ID, which has no platform suffix.

3. For Android, register package `dev.trinityproject.trinity` in the matching Firebase
   project and place its downloaded configuration at
   `android/app/google-services.json` (git-ignored), following [Firebase's Android setup](https://firebase.google.com/docs/android/setup).
   [`build.gradle`](../../android/app/build.gradle) applies Google Services only
   when this nonempty file exists. Without it the build still runs and push stays
   unsupported: Android registers only when Firebase is initialized
   (`PushHandoff.registrationAvailable()`), so a missing configuration never crashes the
   app. The manifest already declares `POST_NOTIFICATIONS` and the `messages` channel;
   runtime permission and a correctly configured gateway are still required for delivery.
4. For iOS, register both App IDs, `dev.trinityproject.trinity` and
   `dev.trinityproject.trinity.NotificationService`, with Push Notifications, App Groups
   (`group.dev.trinityproject.trinity`) and Keychain Sharing; the checked-in
   [`App.entitlements`](../../ios/App/App/App.entitlements) and
   [`NotificationService.entitlements`](../../ios/App/NotificationService/NotificationService.entitlements)
   request them. Add the iOS app to the Firebase project, upload the APNs `.p8` key there
   (the gateway sends through FCM, which relays to APNs), and place `GoogleService-Info.plist`
   at `ios/App/App/GoogleService-Info.plist` (git-ignored; a build phase copies it when
   present). [`AppDelegate.swift`](../../ios/App/App/AppDelegate.swift) then configures
   Firebase, hands the APNs token to Firebase Messaging and reports the FCM token as the
   pushkey; `FirebaseAppDelegateProxyEnabled` is `NO`, so the delegate does this itself.
   Without the plist the APNs token is reported, which the gateway cannot deliver to.
   The [TestFlight upload](ci-and-releases.md#testflight-upload) workflow writes the plist from
   the `GOOGLE_SERVICE_INFO_PLIST` secret of its `release-mobile` environment.
   Firebase is pinned to 12.17.0, the last version whose FCM-token API is not deprecated.
   Do not infer silent background handling from notification registration: the
   [Capacitor plugin does not implement iOS silent push](https://capacitorjs.com/docs/apis/push-notifications#silent-push-notifications--data-only-notifications).
   The out-of-repo setup is tracked in [#1152](https://github.com/quwisky/trinity-matrix-client/issues/1152).
5. Rebuild, sync and install the native host with `pnpm android:run`, or
   `pnpm ios:run` on macOS with Xcode and signing configured. These commands own
   the web build and Capacitor sync; see the public developer
   [Android](../../apps/docs-developers/src/content/docs/platforms/android.md) and
   [iOS](../../apps/docs-developers/src/content/docs/platforms/ios.md) guides.
   Verify delivery with an installed native build, a device token and the deployed
   gateway. Browser tests and successful registration do not exercise that path.

### Preserve account attribution

Each phone pusher includes `data.trinity_user_id`. Despite its name it holds the
account's push tag, not its Matrix user ID: the random ID storage gives each sign-in
(`pushTag`), so a new sign-in changes it. A web session from before those IDs existed sends
no tag until the account signs in again. The gateway must forward that exact field into
the delivered payload's `data` alongside the destination identifiers.

The app hands each account's tag to the renderers with `PushHandoff.setAccount`. They
look the account up by it, and the app does so again when the notification is tapped. A
push whose tag no account has shows "New message" and only opens the app, as does one from
before the account signed in again. The iOS extension writes the user ID it found into the
notification's `userInfo` as `trinity_account_id`, which only clearing notifications reads:
a room's, or a removed account's. That field is the device's own, so the gateway must never
forward one of that name. A gateway that drops the tag prevents account attribution. Check
the gateway's forwarding behavior explicitly rather than assuming arbitrary pusher metadata
survives delivery.

### Registration lifetime

`NativePushLifetime` owns runtime health around `PushService` registration:

1. Its cold `run()` lifetime listens for native events only while Application
   Runtime subscribes to it. `NativePushRegistrationService.listen()` supplies
   the platform callbacks.
2. `register()` is best-effort and idempotent. When a token is already known, a
   repeat call reapplies pushers for every current account. An unavailable
   platform, plugin, or gateway remains a no-op; denied permission and native
   registration errors are reported in the registration state.
   When the set of live accounts changes while `NativePushLifetime` owns the
   listener, it calls `registerNewAccounts()`, so an account that becomes live
   after the token arrived gets its pusher. That call posts only pushers not
   yet applied with the current token in this process, reads back only those,
   and never asks the OS: with no token it does nothing, so a denied
   permission is not prompted again.
3. Each pusher uses `append: true`, so accounts on the same homeserver do not
   remove each other's pusher.
4. `unregister(userId)` removes that account's pushers. `unregister()` removes
   pushers for every account and clears local token/registration state; the
   listener ends with the runtime `run()` subscription, rather than during
   unregister. Remove pushers before invalidating credentials.
   Both wait for a pusher round in flight, then remove. The clients they cover
   are skipped by every later round while they stay live, so an account that
   is signing out cannot get its pusher back. A single account's sign-out is
   final for that client. After a full teardown only `register()` takes the
   surviving clients back.
5. Listener preparation and recovery observation are bounded, but a healthy retained listener has
   no idle timeout. Targeted retry reuses retained ownership for registration failures and
   reattaches only the push listener when ownership was released. Diagnostics include stable
   registration codes, never tokens, Account IDs, gateway responses or notification payloads.

Treat the gateway as a metadata boundary. Its shared device token can correlate
the installation's account pushers, and the pusher owner tag can identify an
account when forwarded for activation. `event_id_only` excludes message text,
but it does not make room/event identifiers, unread counts, priority, or account
metadata private from the gateway operator.

## Web Push for the installed web app

Not available yet: the client side exists ([#2582](https://github.com/quwisky/trinity-matrix-client/issues/2582)),
but the gateway does not send Web Push and no build carries a VAPID key. Until
`PushConfig.vapidPublicKey` is set, the web app registers Angular's plain
`ngsw-worker.js`, Settings shows nothing, and `WebPushService` does nothing. No real
push has been delivered end to end.

### What the client does

- `main.ts` registers [`push-worker.js`](../../apps/trinity/src/push-worker.js) instead
  of `ngsw-worker.js` when the build has a VAPID key. It adds a `push` listener, then
  `importScripts('./ngsw-worker.js')`, so Angular's caching and updates are unchanged.
  Native and Electron hosts register no service worker at all.
- [`WebPushSubscriptionService`](../../libs/platform-native/src/lib/web-push-subscription.service.ts)
  is the browser boundary: `PushManager.subscribe({ userVisibleOnly: true, applicationServerKey })`,
  permission, and the stored pushkey (`localStorage`, `trinity.web-push.pushkey`).
- [`WebPushService`](../../libs/data-access/notifications/src/lib/web-push.service.ts)
  registers one pusher per account when Settings → Notifications → "Notify me when
  Trinity Chat is closed" is switched on, removes it on sign-out, and removes all of them and
  unsubscribes when switched off or on a full sign-out. At each start and account change
  it subscribes again without prompting; if the browser replaced an expired subscription,
  the old pusher is removed and a new one set. A withdrawn permission switches it off. A
  deployment that drops the VAPID key removes the pushers and the subscription an earlier
  one left, at the next start.
  The worker's `pushsubscriptionchange` is not used: the worker has no token to move a
  pusher with.

### What the worker shows

Option A of the plan: the worker has no access token, no keys and makes no request. Every
push shows one notification titled "New message" (tag `trinity-web-push`, so a later push
replaces it), with "N unread" as its body when the payload has a positive integer `unread`.
The two strings are translated by the page, which writes them to the Cache API
(`trinity-web-push` / `/trinity-web-push-settings`) at each start; the worker falls back to
English. The notification's `data` holds only the room and event ids and the push tag, for
the tap.

- **Duplicates:** the worker shows nothing while any window of the app is visible, since
  that window notifies by itself. A hidden but running tab also notifies by itself. When
  its notification for the same event is already showing, the worker shows that same
  notification again in its place, silently, so no second one appears and every push
  still shows a notification (browsers do not document alike whether an existing one
  counts). When the push arrives first, the page closes the generic notification as it
  shows its own. The generic one is also closed whenever the app is in front. On WebKit
  the worker notifies even beside a visible window, because Safari ends a subscription
  whose pushes show nothing; whether it exempts a visible window is not documented and
  was not tested.
- **Known limit:** all generic notifications share one tag, and `unread` is the count of
  the account the push was for, so with several accounts the latest push's count shows.
- **Taps:** left to Angular's `notificationclick` handler through `data.onActionClick`
  (`focusLastFocusedOrOpen`). A running window is focused and receives the ids through
  `SwPush.notificationClicks`, the same path as the app's own notifications, whose adapter
  finds the account by the tag. Otherwise the app opens at
  `rooms/<base64url room id>?push=<push tag>`, or at its start page when the payload lacks
  `room_id` or the tag. `pushAccountGuard` replaces that address with the account's own
  (`?account=`), which Workspace opens. The worker can't read the accounts, so it never
  resolves the tag. A tag no account has only opens the app, never the room in another
  account.
- **Removing an account:** its generic notification goes too, as does one whose tag no
  account has any more.
- Angular's own `push` handler is stopped (`stopImmediatePropagation`), because it would
  show a payload's `notification` object as sent.

### What the gateway must implement

The shape is Sygnal's `webpush` pushkin, so it can be mirrored:

| Pusher field           | Value                                                                     |
| ---------------------- | ------------------------------------------------------------------------- |
| `kind`                 | `http`                                                                    |
| `app_id`               | `<appId>.web`, by default `dev.trinityproject.trinity.web`                |
| `pushkey`              | the subscription's `p256dh` key, base64url without padding                |
| `data.url`             | the gateway's notify URL (`PushConfig.gatewayUrl`)                        |
| `data.format`          | `event_id_only`                                                           |
| `data.endpoint`        | the subscription's endpoint URL                                           |
| `data.auth`            | the subscription's `auth` secret, base64url without padding               |
| `data.events_only`     | `true`: send nothing for a notify without an `event_id`                   |
| `data.default_payload` | `{ "trinity_user_id": "<the account's push tag>" }`, copied into the push |

For each `POST /_matrix/push/v1/notify` device with that `app_id`, the gateway sends one
Web Push message (RFC 8291 `aes128gcm`, VAPID-signed with the private key matching
`vapidPublicKey`) to `data.endpoint`, encrypted for `pushkey` and `data.auth`. Its JSON
payload is `data.default_payload` plus, when present, `room_id`, `event_id` and `unread`
(`notification.counts.unread`); a notification field overwrites a `default_payload` key
of the same name. With `data.events_only`, the gateway must send nothing for a notify
without an `event_id`: the homeserver sends those when an unread count only changes, and
the worker would have to show "New message" for one. The worker reads only `room_id`, `event_id`,
`trinity_user_id` and `unread`, and ignores everything else. The gateway should reject
the pushkey (`rejected` in its response) when the push service answers 404 or 410, and
should allow only known push-service hosts as endpoints, since `data.endpoint` is a URL
the client chose.

A fork needs its own VAPID key pair: the public key in `environment.push.vapidPublicKey`,
the private key only on its gateway.

## Render pushes on the device

The device turns `event_id_only` pushes into readable notifications; #1152 tracks the
out-of-repo setup and the device checks, and #1211 (part B) the checks for OAuth accounts.

**The iOS extension sends nothing but reads.** The iOS `NotificationService` extension and the
`TrinityPush` package it links fetch one `event_id_only` event (and the room's name and sender's
member state) with the account's token. They never call `/keys/` or `sendToDevice`, and `/sync`
only as the one fixed request of the catch-up below. The sync store and the to-device stream stay
with the app's single `MatrixClient`. An
account keeps its crypto store in the App Group container with the store's key in the shared
keychain group, and for an `m.room.encrypted` event of such an account the extension opens that
store as a second process (holder `nse`, under the store's lease) and decrypts that one event
with the room keys already in it, by Android's rules below: only an existing store whose key the
Keychain holds, room key requests switched off, no text for a red or grey shield, nothing under Always
hide, and neither the key nor the text in a log or an error. `PushDecryption` in
`TrinityCryptoCore` holds those rules and `TrinityCryptoHost` calls the crate; the
[native crypto guide](../../apps/docs-developers/src/content/docs/platforms/native-crypto.md)
describes both. For an event whose key the store lacks the extension runs Android's to-device
catch-up (below) once: the same `/sync` without `since`, an answer of 1 MB at most, and the
messages given to the machine unless the app's process ran in the last 15 seconds (its
`crypto-app-running` mark, written every five seconds), because iOS has no foreground service to
keep a call's media keys from the push; no `/sync` is made then either. A message whose key
arrives in the 15 seconds after the app was suspended therefore
shows "Encrypted message" until the app has synced. So does a read that waited 3 s for the app to give
up the store's lease. The state the two processes share and both write is an OAuth account's
token vault record and its lease, and now the crypto store: a read writes the lease and whatever
the machine saves when it opens. [`scripts/push-extension-boundary.spec.mjs`](../../scripts/push-extension-boundary.spec.mjs)
fails if the extension or `TrinityPush` imports anything beyond Foundation, Security, CryptoKit
(for the lease's file-name hash) and UserNotifications (the extension alone may also import
`TrinityCryptoHost`), if `TrinityCryptoHost` or `TrinityCryptoCore` imports anything beyond those
system modules, each other and the crate, if the extension links a package other than
`TrinityPush` and `TrinityCryptoHost`, if `TrinityPush` gains a package dependency or linker
settings, if the extension target's build phases (by type) or `OTHER_LDFLAGS` link anything else,
or if any of the four reaches `/keys/`, `/room_keys/`, `sendToDevice` or a `/sync` other than the
catch-up's exact string; comments are not
scanned. It scans Swift only: nothing scans the Android renderer or the crate.

**Android decrypts on the account's machine.** Android's renderer is
`TrinityMessagingService`, in the app's own process. For an `m.room.encrypted` event of an account
on the [native crypto
backend](../../apps/docs-developers/src/content/docs/platforms/native-crypto.md) it asks the crypto
plugin's module (`PushDecryption` in `:trinity-capacitor-crypto`) to decrypt that one event on the
account's machine, with the room keys in that device's crypto store. The call runs on the
plugin's per-machine executors, so the WebView's plugin and the push are never in one machine at the
same time. When the app has not opened the machine, the push opens it with `init`, and only for a
store whose wrapped key file and database are both on disk: it never creates a store or a key, and
it never closes a machine, so one the push opened stays open for the life of the process. The push
path never calls `/keys/`, `/room_keys/` or `sendToDevice` and sends none of the machine's outgoing
requests. It calls `/sync` in one form only, which reads and acknowledges nothing: the to-device
catch-up of the next paragraph, for a message whose room key arrived after the app was closed. Such
a message shows "Encrypted message" when the catch-up does not run or does not bring its key. So
does a store that is absent or being deleted, a store
key that does not unwrap, and a decryption that does not finish in what is left of the 8 s budget.
Nothing is decrypted under Always hide. A message that decrypts with
a red shield (a device this phone does not know, a device its cross-signing owner did not sign, a
sender its session does not belong to, an identity that changed after it was verified; not a device
of an owner for whom this phone holds no cross-signing identity, which has nothing to be signed
with) shows "Encrypted message" too: the app shows a warning there, and a notification has none. So
does one with a grey shield, whose room key was imported (from the key backup for one) and so says
nothing about its sender; it counts as a missing key, and the catch-up may bring the sender's own
copy. The machine's room key requests are switched off first, so a missing key asks nothing of the user's
other devices. Neither the key nor the decrypted text reaches a log or an error message.

**Android's to-device catch-up reads once and acknowledges nothing.** The room key of a message sent
after the app closed waits on the homeserver as a to-device message. When the machine answers that
it lacks the key (`PushDecryption.read` reports `missingKey`: a `MegolmDecryptionError` with code 0,
`MissingRoomKey`, or 1, `UnknownMessageIndex`), the push makes one request with the account's token:
`GET /_matrix/client/v3/sync` with the query `timeout=0`, `set_presence=offline` (a sync without it
marks the user online) and
`filter={"room":{"rooms":[],"not_rooms":["!<random UUID>:x"]},"presence":{"types":[]},"account_data":{"types":[]}}`
(URL-encoded), and no `since` (`HttpMatrixApi.pendingToDevice`; no caller passes anything into the
query, so none can add one). Synapse repeats its answer to an identical sync for two minutes; the
made-up room makes each request differ, so a second push in that time gets a key that has arrived
since. iOS does the same.
It gives the answer's `to_device.events` and `device_one_time_keys_count` to the machine as text it
does not read (`PushDecryption.receiveToDevice`: one batch of `init`, `roomKeyRequestsEnabled` with
`enabled: false` and `receiveSyncChanges`, with no changed devices) and reads the event once more
(`PushResolver.caughtUp`). A request without `since` acknowledges nothing, so the app's own sync
still receives every one of those messages. One kind is lost to the app all the same: an
Olm-encrypted to-device message that only the app's client reads, not the machine. The machine
decrypts it during the catch-up, and the client's own copy is then a replay it cannot read. The
known case is a call's media key (`io.element.call.encryption_keys`, or `m.rtc.encryption_key`
for a member who joined with `m.rtc.member`); room keys, forwarded keys,
withheld codes and sent secrets are the machine's own and are stored by the first delivery. So is
the key bundle an inviter shares, but only matrix-js-sdk fetches its file: the repository's patch
looks for a stored bundle whenever a message from the inviter comes back undecryptable. The
loss costs nothing outside a call: keys are sent again when the app's device joins one. While a
call's foreground service runs there is no catch-up, because `processInForeground()` is true for it.
Who shows the push is a separate question: `pagesOnScreen` counts Trinity Chat's started activities, the
push goes to the plugin only while there is one, and `DevicePushHandler` shows it otherwise, also
during a call in the background. A call without the service (`CallSession.begin` answered `started: false`, or the 15 s
hang-up fallback stopped it) is not covered: a media key caught up then stays unreadable to the app
until the next rotation. A backgrounded app with a live WebView is caught up like a closed one. The
machine refuses the second copy as a replay: it answers "unable to decrypt" for it, queues no
request, and the Olm session keeps working, which the crate test
`a_room_key_delivered_again_changes_nothing` pins. The catch-up runs at most once per push, only
after a missing-key answer (not after another decryption error, a red shield or a call that did not
answer), only with at least 2 s of the 8 s budget left (`CATCH_UP_FLOOR_MILLIS`), and never under
Always hide. Its answer may be 2 MiB (`MAX_SYNC_BODY_BYTES`), where every other read ends at 256
KiB. The push sends nothing: no `since`, no `/keys/`, no `/room_keys/`, no `sendToDevice` and none
of the machine's outgoing requests, so a one-time-key upload the machine may want after the catch-up
waits for the app. The to-device messages are not written to the handoff store, and
`PendingToDevice` prints as its name only, so they reach no log. The message stays "Encrypted
message" when the read fails (anything but a 200 with a JSON body inside the cap and the deadline; a
401 starts no token refresh here), when the answer holds no to-device events, when the machine does
not take the batch, and when the key is still missing afterwards. It reads one page only: a server
returns about 100 pending to-device messages per sync, and a second page would need a `since`, which
would acknowledge the first, so with more pending the newest key may not be reached and the push
shows "Encrypted message". Measured once, in a spike on local servers with an account in 150 rooms:
the request took 23 ms and 139 bytes on Synapse 1.164.1 and 2 ms and 5 KB on Tuwunel 1.9.4, returned
the same pending messages twice in a row, and the app's sync from its own token returned them again
afterwards. Synapse deletes acknowledged to-device messages at once; Tuwunel keeps them until the
device's next sync that sees a newer one, so on such a server a push can read again the last batch
the app already processed, which is only a replay. Not measured: an account with thousands of rooms,
a remote server, more than one page of pending messages, and a real FCM push on a phone.

**Where the code lives.** The native half is one local Capacitor plugin, the pnpm workspace
package `@trinity/capacitor-push` in [`libs/native/capacitor-push`](../../libs/native/capacitor-push/package.json):
the `PushHandoffBridge` TypeScript API, the Android module `:trinity-capacitor-push`
(`PushHandoffPlugin`, `TrinityMessagingService`, the renderer, its JVM tests and the debug probe
receiver; it depends on `:trinity-capacitor-crypto` for the decryption above) and the Swift package `TrinityCapacitorPush` (`PushHandoffPlugin`, depending on
`TrinityPush` in `libs/native/capacitor-push/ios/TrinityPush`, which the `NotificationService` extension links too, and on
the crypto package's `TrinityCryptoHost` for the debug render probe). `cap sync`
registers it in both hosts; neither registers it by hand, and the native host contract fails when
the wiring drifts. The hosts keep the Firebase and APNs setup, the entitlements, the extension
target, the manifest `tools:node="remove"` of the push plugin's `MessagingService` and the
app-owned `push_notification_appearance.xml` notification icon and accent.

**Push handoff store.** `PushHandoffService` (data-access/notifications) keeps a native
store current through the `PushHandoff` plugin (`setAccount`, `setRooms`, `setUnread`, `removeAccount`,
`clear`, `clearRoom`, `setNotificationText`, `clearDelivered`). Per signed-in account it holds
the homeserver URL, the access token (rewritten when the SDK refreshes it; an OAuth account's lives in the token vault instead, below), the token's expiry when the account signed in through
OAuth 2.0 and its server gave the token a lifetime (MAS defaults to five minutes;
`MatrixClientService.accessTokenExpiry` hands it over only with the token it belongs to), the
notification-sound choice and, only for an account on the native crypto backend, its Matrix
device ID (`cryptoDeviceId`, from `MatrixClientService.nativeDevice`), which names that
account's native crypto store: both platforms store it. Both renderers decrypt only for an entry that
has one. The store also holds App lock's effective Notification text (`setNotificationText`;
iOS app-group `push-handoff/settings.json`, Android `settings:notification-text`; missing reads as
Show and unreadable as Always hide), room display names, the contact of each direct chat of two (whose messages show no sender; anyone
else's there show the sender's Matrix ID) and whether each room counts
as encrypted (`RoomEncryptionFlags`; unknown until the crypto store answers, which counts as
encrypted) written in one batch per sync or rename. An OAuth account moved to the vault has an entry holding only its homeserver URL, sound choice and that device ID. Its tokens are in the token
vault beside the store (iOS keychain service `dev.trinityproject.trinity.push-tokens`, Android the
preferences file `trinity_push_tokens`), readable after first unlock, and native code overlays
them on the entry at every read. The entry never holds a refresh token: the vault does. Neither holds crypto
keys or message history: the device ID is an identifier the homeserver already knows, and a
native crypto store's key stays wrapped under the crypto plugin's own Keystore key, in that
store's directory (iOS: a Keychain item of the crypto plugin's own service). An account's
entry is removed as the first step of its sign-out, together with that account's delivered
pushes; a push still rendering for it checks the entry again at hand-over and shows the
generic "New message" notification. Its vault record goes later, at the registry step of the sign-out, after the token
revocation has resolved or been given up, and also when the server ends the session. The store is emptied, with
every delivered push, by clear-all-data. A handoff failure
never blocks sign-in or sign-out. On iOS the accounts live in the shared keychain
access group `$(AppIdentifierPrefix)dev.trinityproject.trinity.shared` with
`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`, so the tokens stay off other phones restored
from an encrypted backup (items written with the older `kSecAttrAccessibleAfterFirstUnlock`
class move over when the app next writes them, at its next start), and the rooms in the
app-group file
`push-handoff/rooms.json`. On Android each value is AES-GCM encrypted with a non-exportable
Android Keystore key and stored in the private preferences file `trinity_push_handoff`
(`EncryptedSharedPreferences` is deprecated). The vault record is a second Keystore-encrypted
file, `trinity_push_tokens`; a record that fails its GCM tag check (sealed under a key the
alias no longer holds) is removed and reads as absent, so the account gets the ordinary soft
logout instead of a refresh that can never succeed. On iOS the lease files that serialize a refresh are in the app
group under `push-handoff/leases/`. Android's lease is held in the process's memory, with no file.

**Refresh before the background.** Each time the app goes to the background,
`NotificationSessionService` asks `PushHandoffService.refreshBeforeBackground` to refresh
every bound account whose token has an expiry and that holds a refresh token
(`MatrixClientService.canRefreshAccessToken`), unless that token rotated within the last
minute, so the copy in the store lives one full lifetime from then. The refresh starts in the
SDK's own token manager (`client.http.refreshOAuthTokens()`, added by
`patches/matrix-js-sdk@45.4.0.patch`), so it joins a refresh already in flight and reaches the
store as an ordinary rotation. On iOS and Android it then runs through
`PushHandoff.refreshTokens`: native code reads the record, makes the grant and writes the
result, and the SDK adopts the answer (`NativeTokenBridge.host`, the client's `tokenHost`).
JavaScript holds a non-secret marker in place of the refresh token, and its copy of the access
token is best effort, given 3 s. An account not yet moved to native, like every account on web
and Electron, stays on the SDK's own grant, which persists the pair before the SDK adopts it.
Each return to the
foreground also adopts the pair native holds (`PushHandoffService.adoptOnResume`). A refused
refresh signs nothing out at that moment; the account's next request meets the refusal and
takes the usual path.

A refresh is attributed to the sign-in and the client it came from
([#1207](https://github.com/quwisky/trinity-matrix-client/issues/1207)). Every saved session
carries a lineage id that storage mints on each save and a refresh never changes. The stored
write is a compare-and-swap on it, checked in the same serialized turn as the write. A late
refresh is therefore saved while its sign-in is still the stored one, even from a client that
was retired, rolled back or stopped, because with refresh-token rotation those are the only
valid next tokens. It never overwrites a newer sign-in of the same account, even one saved
while the refresh waited, and does nothing once the account was signed out. A record saved
before lineages existed accepts any refresh. Separately, the tracked token and its expiry
belong to the client that started with them. Only a refresh from that client, while it is the
account's live or starting client, moves them and publishes a rotation. A refresh from any
other client never reaches the push store. Native code adds its own compare before it writes:
a grant's answer lands only while the stored pair and lineage are the ones the grant started
from. A late answer is discarded, and the SDK ignores one that arrives after it adopted a newer
pair.

The run is bounded. Native code bounds a migrated account's grant at 8 s itself.
`BACKGROUND_REFRESH_GRANT_TIMEOUT_MS` (8 s) bounds the token grant of each refresh the run
starts for an account still on the SDK's grant, counted from the start of that refresh
(`refreshOAuthTokens({ timeoutMs })`); past it the patched SDK aborts the grant, or does not
send it at all. A `tokenHost` ignores `timeoutMs`. The run itself exists only on iOS and
Android; on web and Electron the SDK's 30 s grant bound applies.
`BACKGROUND_REFRESH_TIMEOUT_MS` (15 s) caps each account's refresh, and then
the wait for the store writes it queued; past it the run completes without that account, so
the next background event refreshes again. `BACKGROUND_RUN_DEADLINE_MS` (25 s) cuts off the
whole run, asking for background time included, so the worst case is about 25 s. While any
account is due, the run holds iOS background time (`PushHandoff.beginBackgroundWork`,
`UIApplication.beginBackgroundTask`) from before the refreshes until the rotation's native
write has landed or a bound has passed. It completes only once the release has landed, and
still releases on error, unsubscription or a late grant; the task ends itself if iOS ends the
granted time first. Android holds nothing, and a run with no account due asks for nothing.
The refresh is still not proven to finish before the OS suspends the app: iOS can end
background time early, and Android can freeze or stop a backgrounded app. An interrupted
refresh can leave three things behind, and a refresh that outlasts a lock a fourth.

- Interrupted native write. If the server rotated but the native store write never ran,
  the store still holds the previous token with its previous expiry. The forced refresh
  revoked that token, so pushes for the account read "New message" only until that old
  expiry passes: at most one token lifetime, about 5 minutes on MAS defaults. After that
  they read "Open Trinity Chat to read this message". Holding iOS background time until the write
  lands narrows this window but does not close it. A migrated account's vault write is native's
  own, before it answers: one that fails answers `rotated` with `unsaved: true`, so the app uses
  the new pair and that process holds it in memory until a later refresh writes it.
- Spent refresh token. This does not need the process to die. If the refresh grant's
  response is lost, for example because the connection is cut as the OS suspends the app,
  the app keeps the spent refresh token in memory and in storage, and the next refresh
  reuses it. A provider that rejects reused refresh tokens answers `invalid_grant`, and the
  SDK reports the session as refused, which is a soft logout on every platform: the keys
  stay and the `reauth` flow is offered. A refusal alone leaves the device and its keys on the
  server, so that sign-in keeps them; a session ended at the provider has deleted them, and
  the sign-in moves the account to a new device. MAS deployments that
  include its idempotent refresh-token grant (matrix-authentication-service PR #3650)
  accept the reuse while neither the new access token nor the new refresh token has been
  used, which is the lost-response case. Other providers may not; the device check in
  [#1211](https://github.com/quwisky/trinity-matrix-client/issues/1211) (part B) confirms
  the behaviour for the deployment in use. The grant bounds below abort a request the server
  may already have answered, which is the same case.
- Suspended refresh request. The patch aborts every refresh-token grant after 30 s, the
  same bound `localTimeoutMs` puts on every other Matrix request, and the background run's
  grants after 8 s. An aborted grant fails like a network error: nothing signs out, the
  SDK's shared refresh settles, and the next request refreshes again. A request suspended
  mid-flight therefore holds the account's requests for at most the rest of its bound of run
  time once the app resumes, and the 15 s run bound frees the background refresh sooner.
  The device check (#1211, step B4) includes "go to the background mid-refresh, come back,
  confirm sync resumes".
- Lock during a refresh. Locking the phone is the most common way to send the app to the
  background. A migrated account's native write runs under
  `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`, which a lock does not take away. Only
  JavaScript's copy of the access token can fail then, and the refreshed token is still used.
  The rest of this case is an account not yet moved to native. Its tokens are stored with
  `KeychainAccess.whenUnlockedThisDeviceOnly`, and iOS discards the key for those items
  about 10 s after the lock. A forced refresh whose grant answers after that cannot save the
  rotated pair: `onTokenRefresh` rejects, the server has already rotated, and the SDK keeps
  the spent pair, which is the spent-refresh-token case above. Two things guard against it,
  and both stay for that account. They cover the whole run, so a migrated account also waits
  for the next background event.
  `beginBackgroundWork` reports whether protected data is available
  (`isProtectedDataAvailable`) and whether the device is locking (iOS posted
  `protectedDataWillBecomeUnavailableNotification` within the last 10 s and has not posted
  `protectedDataDidBecomeAvailableNotification` since); the run refreshes nothing in either
  case, still ends the background task, and the next background event with the phone
  unlocked refreshes. Otherwise every refresh starts at once as background time is granted,
  so a lock that arrives mid-run finds none left to start, and each grant must answer within
  8 s of the refresh call. The keychain write that saves the answer is not covered by that
  bound, so it has about 2 s of the 10 s left after a lock that came as the run started.
  What remains: a grant aborted at the 8 s bound after the server processed it spends the
  refresh token (the spent-refresh-token case), and a refresh the run joined because it was
  already in flight keeps the SDK's 30 s bound. The device check (#1211, step B4) should
  include locking the phone with the side button mid-refresh, then unlocking and confirming
  the account is still signed in and syncs.

**Rendering.** iOS runs the `NotificationService` extension; Android replaces the push
plugin's messaging service with `TrinityMessagingService`, which leaves
the notification to the app while Trinity Chat's page is started. Both
fetch the event, the sender's member state and, for a room the store does not know, its
`m.room.name` state, without retries. iOS gives the reads 5 s, and a refresh 8 s of its own (the
lease wait and the grant together), but never past 13 s after the push arrived: a refresh that
starts later gets what is left, and with under 3 s left it sends no grant. A sent grant's answer
may take its 3 s grace and a lapsed lease a 1 s retake, so the vault write is done by about 17 s;
the read that follows gets a fresh 5 s, so the worst case is about 22 s against the extension's
roughly 30 s limit. The 8 s leaves room for a provider's ordinary answer, and the 8 s margin is
there because a grant cut off after it was sent costs the session, while a `transient` answer
costs one push's text. Both are reasoned, not measured on a device. When time does run out,
`serviceExtensionTimeWillExpire` delivers what the push holds: the fallback applied at once (room
name and "New message", or the expired-token text). Android gives the refresh, the reads, the
decryption and the to-device catch-up (its `/sync` read, the batch for the machine and the second
decryption) 8 s together; the catch-up starts only with at least 2 s of them left. Android enforces
the budget with a watchdog that falls back without the network; a decryption still running then is
left to finish and its answer is dropped. iOS shares one deadline across each set of reads and also
answers `serviceExtensionTimeWillExpire`. Android also ends a Matrix read that passes 256 KiB (2 MiB
for the catch-up's `/sync` answer) or its deadline and treats it as failed.
Swift ends a Matrix read that passes 256 KiB (1 MiB for the catch-up's `/sync` answer) the same
way, and sets URLSession's timeouts from the deadline. Redirects are refused, so the
token never follows one. Both apply the shared text rules (including the 200 code point
limit and Unicode `White_Space` trimming) pinned by
[`push-render-cases.json`](../../native/push-render/push-render-cases.json), which JUnit and
XCTest both run. The rules hide a spoiler as the app does (`spoilerSafeText` in
`libs/util/matrix`): the text of a `data-mx-spoiler` element in `formatted_body` (that of
`m.new_content` for an edit) reads "Spoiler" or "Spoiler: reason", the text around it stays, and
the plain-text fallback quote of a reply (an event with `m.in_reply_to`, or an edit, which does
not say whether it replaces a reply) is left out. `PushSpoilerText` (Kotlin and Swift, kept line
for line) reads the HTML without a parser, in one pass. Once a `formatted_body` names
`data-mx-spoiler`, the plain body is never shown: HTML longer than 16,384 UTF-16 units, markup the scan cannot follow (an element outside
the Matrix list, a tag closed out of order, a `>` inside an attribute value, an unknown character
reference, a bare `<`), or no element it can read as a spoiler, shows the label alone. An edit
(`m.relates_to.rel_type` `m.replace`) is read from `m.new_content` only; on any other event
`m.new_content` is not read. A custom emoji in a spoiler message is left out.
A push for an account the store does not know keeps the gateway's
"Trinity" / "New message". For an OAuth account the renderers refresh the token themselves
when they need one, through the native refresher the app uses, and the table below says what
each answer shows. A message that arrived unencrypted shows "New message" unless the store holds
its room as not encrypted: a room missing from the store, or stored without the flag, counts as
encrypted. An `m.room.encrypted` event shows "Encrypted message" unless the account's machine decrypted
it, at once or after the one to-device catch-up (the cases
that stay "Encrypted message" are listed under "Render pushes on the device"). The renderer then shows the decrypted type and
content by the rules for an unencrypted room, whatever the room's stored flag, with the sender
of the outer event, the one the homeserver named. Only an event the machine decrypted counts:
clear text sent into a room held as encrypted still shows "New message". The fixture's
`decrypted` key carries this. iOS's read of the store has no budget of its own and is not measured: it comes on top of
the 22 s, waits up to 3 s for the store's lease, and has no limit after that. Password and SSO tokens carry no expiry and are always read. The renderers
never log tokens, expiries, IDs, room names or message text. Android posts
one `MessagingStyle` notification per room on `messages`. A push without `event_id` says that
something was read. The push names no room, so Trinity Chat asks the account's homeserver which rooms
are read: one sync without `since` that answers for the rooms shown only, though Synapse still works
through every joined room for it (roughly 1.3 s at 400 rooms), so it gets about 3 s. The rooms the
answer calls read lose their notification. Without an answer (no network, or an expired token it
may not refresh) every notification stays, and so does one for a room the answer leaves out, such as
a room the account has left: it goes when it is tapped or swiped away, or with the account's
sign-out. The sync's filter leaves out a random, made-up room, because Synapse repeats its answer to
an identical sync for two minutes. The notification carries the IDs of its last 50 events in its
extras, so a push the homeserver sends twice shows and sounds once. What shows depends on App lock's
Notification text, which
only applies while App lock is on. Show leaves the lock screen to the system's preview settings.
Hide on the lock screen adds the `trinity.message.private` category on iOS, which shows "New
message" while Show Previews hides previews, and `VISIBILITY_PRIVATE` with a generic public
version on Android, which is used where the lock-screen setting hides sensitive content. Always
hide renders only "New message" with no title (the system shows the app's name) and the account's
sound choice; on iOS without
reading the event or making any network request, while on Android the renderer still fetches it,
decrypts nothing and drops the text before posting. Neither platform refreshes a token under Always hide. Both
renderers read the mode just before posting (iOS a second time); with no store, iOS hides everything.

A refresh takes the account's lease first and reads the vault again under it, so the app and
a renderer that need a token at the same time make one grant, and the second takes the pair the
first stored. iOS's lease is numbered files in the app group, each claimed once with
`RENAME_EXCL` and never moved, expiring on the system's continuous clock: no file lock is held
(a process suspended holding one is killed with `0xdead10cc`), a wall-clock change can't hand a
live lease over, and a taker killed at any step strands nothing (the next winner removes a
candidate file older than 30 s). A holder checks it still holds the lease right before it sends a
grant, so one suspended past the lease's expiry starts again under a new lease instead of sending a
token another process may have spent. The refresh's budget runs on the same continuous clock as
the lease, so a wall clock stepped back can't stretch a grant past the lease that covers it. The
window that stays open runs from that check until the
answer is written: a holder suspended while its grant is in flight lets the lease lapse, and another
process can read the unchanged vault and send the same refresh token. Compare-before-write keeps the
vault consistent, but the provider sees the token twice, and only the provider can fence that. A
check after the answer would not help: the token is spent by then, and dropping the answer loses
the only valid pair. The app narrows it by starting a grant only with background time
(`mayStartAppGrant`); iOS ends the extension rather than suspending it, which is the lost answer
instead. Android's is a table in the process with a
21 s expiry (twice the 8 s budget plus a 5 s margin), so it can lapse while its holder is
frozen and is not a plain mutex. On both platforms, once the compare under the lease finds a
grant is needed, a refresh with under 3 s of its budget left answers `transient` and sends
nothing: the answer could be lost after the provider spends the token, and the app's next refresh
would then be refused. An app refresh that waits most of its 8 s on the lease ends this way too.
Only the app marks a record refused: a refusal in a renderer may come from another process's
overlap, so the vault keeps the record and the app's next refresh decides. A
refresh is tried once per push: a 401 on the second read
does not refresh again. These are the results, shared by both renderers through the
`tokenFlows` rows of `push-render-cases.json`:

| Situation                                      | Refresh answers                                                             | Shows                                                                                   |
| ---------------------------------------------- | --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Token not expired, read succeeds               | none                                                                        | The message text                                                                        |
| Stored expiry passed                           | `rotated`, `rotated` but unsaved, or `current` (another process rotated it) | The text, read once with the new token; "New message" if that read fails or answers 401 |
| Stored expiry passed                           | `busy`, `transient`, `unavailable`, `refused` or `gone`                     | Room name (or "Trinity Chat") with "Open Trinity Chat to read this message", no read    |
| Read answers 401                               | `rotated`                                                                   | The text from one more read; "New message" if that read fails or answers 401            |
| Read answers 401                               | `busy`, `transient`, `unavailable`, `refused` or `gone`                     | "New message"                                                                           |
| Any other failed read                          | none                                                                        | "New message", no refresh                                                               |
| Entry with no token (signed-out OAuth account) | none                                                                        | "Open Trinity Chat to read this message", no read                                       |
| Before first unlock (iOS)                      | none                                                                        | The gateway's alert as delivered: the keychain can't be read yet                        |

**Who presents in the background.** Once an account's pusher carries the device
token, `PushService.backgroundDeliveryFor(userId)` is `push` for it, and the notification
policy stops the running app presenting that account's message notifications while the page
is hidden (`document.visibilityState === 'hidden'`, not merely unfocused), so
`TrinityMessagingService`, or the iOS extension while a call keeps the app running, is the
only source. An account whose homeserver refused or dropped
its pusher stays with the app. So does a message whose ciphertext the rules do not notify for, such
as a mention in an encrypted "mentions only" room: the server pushed nothing, and only the decrypted
text notifies. What counts is the page as the message arrived, not as it decrypts. Opted-in reaction notifications are exempt, because no push carries
them. A visible app, and web and desktop, present as before.

**On the return to the foreground** the first sync brings what push already showed. The app
raises no second notification for a message or invitation in that batch when it was sent
before the return, the account's pusher carries the token, and the rules notify for the event
as it arrived. An encrypted message is judged on its ciphertext, as the server judged it, so a
mention only the device can read still notifies. A push that never arrived leaves only the
unread badge.

**The app icon badge on iOS** is the total of all accounts. While the app runs,
`BadgeCoordinator` sets it from `UnreadAggregatorService` through the Badge plugin. A push's
`aps.badge` and `unread` hold only `counts.unread` of the account it was for, so the extension
keeps each account's last count in the App Group (`push-handoff/unread`, a file each) and shows
their sum (`PushHandoffStore.badge`). A push without a count, or of an account it can't find,
leaves the icon and the counts as they are. `NotificationSessionService` writes the app's own
counts with `PushHandoff.setUnread` on each change, once an account has caught up after a start
or a resume, and as the app leaves. `BadgeCoordinator` sets the total on each change, and again
once an account has caught up. Removing an
account removes its count, and one that must sign in again counts as 0. Android's renderer sets
no badge. Two limits:

- A push for a count that only changed (a room read on another device) has no alert, so iOS
  applies its badge without running the extension: the icon shows that one account's count until
  the next message or until Trinity Chat is opened. Only the gateway can change that.
- The homeserver decides what `counts.unread` counts. Synapse counts rooms unless
  `push.group_unread_count_by_room` is off, while the app counts messages, so a push can lower
  the total until Trinity Chat is opened.

**Opening a room** clears that account's delivered notifications for it:
`NotificationSessionService` calls `PushHandoff.clearRoom` once each time a room becomes the
focused Conversation, and again for the focused room when the app returns to the foreground
(pushes for it were shown natively while the app was hidden). Android cancels the notification
tagged with the room ID for that account, and the one posted without an account; iOS removes
notifications whose `threadIdentifier` is the room and whose `trinity_account_id` is that
account, or absent.

## Device checks for refreshing in the renderers

Nothing here has run on a device or against matrix.org; the suites above use local stand-ins.
#1211 (part C) tracks these checks, which need a real phone ([#1152](https://github.com/quwisky/trinity-matrix-client/issues/1152)):

- The notification process launches for a real push and refreshes an expired token.
- Suspension mid-refresh and `0xdead10cc` on iOS.
- Memory under a refresh in the iOS extension, and with a crypto store open: nothing has measured
  what a machine takes there, and iOS ends an extension that passes its limit.
- An encrypted message read by the iOS extension at all: with the app closed, suspended and in
  the foreground (two processes on one store), and with no `0xdead10cc` kill of either.
- Keychain availability around a lock.
- Doze and FCM priority on Android.
- Real token lifetimes and reuse on matrix.org.
- The 22 s worst case against the extension's real limit, measured on a device.
- That the continuous clock the iOS lease expires on reads the same in the app and the extension.
- An FCM burst behind a stalled 8 s refresh, since a queued push waits its turn.
- Android's freezer lapsing the 21 s lease mid-grant: the app's late grant and a push's grant
  can both reach the provider, and one send uses a spent token.
- A frozen app with N pushes: each push past the lapsed lease sends the spent refresh token, so
  N pushes make N spent sends, not one. A provider that revokes the session on reuse ends it.
- `keepUnsaved`: when a grant worked and the vault write failed, the vault keeps the spent
  pair and pushes can spend it for as long as the app holds the unsaved one. In the extension the
  unsaved pair lives only in its process's memory, which dies with the process: the vault keeps the
  spent pair and the next refresh, in either process, is refused.
- Overlapping pushes in one iOS extension instance (a known limit, unchanged here):
  `serviceExtensionTimeWillExpire` delivers every pending request of the instance, so the first
  request's expiry ends a later request's run early, possibly while its grant is in flight. That
  answer is then lost, the token is spent, and the next refresh is refused. Whether iOS calls the
  expiry per request or per instance is unverified.
- A grant in flight after Android's fallback fires keeps running without an interrupt; if the
  process dies before it stores the answer, the token is spent and the next refresh is refused.

## Device checks for encrypted pushes on iOS

Nothing of the extension's decryption has run on an iPhone, and the Simulator never starts the
extension. These need a signed build, an account in an
encrypted room, and a second account to send from. Watch the device in Console.app (filter
`NotificationService`) and read Settings, Privacy & Security, Analytics Data for new reports
after each step.

1. **App closed** (swiped away): send a message. The notification shows its text. No report
   named `NotificationService` (a `jetsam` report or `EXC_RESOURCE` is the memory limit).
2. **Memory**: attach Xcode to the `NotificationService` process (Debug, Attach to Process by
   Name, then send a push) and read its peak in the memory gauge, once for a message whose key
   the store holds and once for step 4. The limit is about 24 MB.
3. **App suspended**: leave the app with the Home gesture, wait two minutes, send a message. Text
   shown; no report with the code `0xdead10cc` for the app or the extension.
4. **Catch-up**: with the app suspended for two minutes or closed, send from a device of the
   sender that has never sent in the room (a new session), so the key arrives after the app last
   ran. Text shown. Open the app: the message reads there too, and a verification started
   afterwards completes.
5. **App in the foreground**: send a message while the app is open in another room. The app's own
   notification shows the text and none reads "Encrypted message".
6. **Call in the background**: join a call with a third participant ready, leave the app with the
   Home gesture and wait a minute, so that iOS has had time to slow the app's timers. Have the
   third participant join, then have a message sent to an encrypted room from a device that has
   never sent there (step 4), so that its key is missing. The audio of the participant who joined
   stays audible: the push took no media key. Lost audio means the `crypto-app-running` mark went
   stale while the app ran (a beat more than 10 seconds late); the notification itself reads
   "Encrypted message" either way.
7. **Verification in progress**: start a device verification, leave the app for a few seconds
   while a message arrives, come back. The extension read the message, so the app's machine is
   rebuilt and the verification may be gone (a known limit): it must fail cleanly and a new one
   must complete. Repeat without leaving the app: the verification completes.
8. **Locked phone after a restart**: restart the phone, do not unlock, send a message. "Encrypted
   message" or the gateway's text is expected (the store's key is not readable before the first
   unlock); no crash report.

## Verify the boundary you changed

- Use notification and push-service unit tests for rule translation,
  transactions, account attribution, and error states.
- Use the browser journey for web notification policy and activation rendering.
  It cannot prove FCM, APNs, operating-system delivery, or a deployed gateway.
- Use a real native host, token, gateway, and credentials before claiming mobile
  delivery. Record unavailable platform or operator prerequisites plainly.
- Run `pnpm nx run trinity-ios:test-push` and `pnpm nx run trinity-android:verify-native` (the
  Android unit tests; CI runs them) for the text rules and the bounded reads. They also run the
  `TokenRefresher*` suites (`TokenRefresherTests`, `TokenProcessRaceTests`; `TokenRefresherTest`,
  `TokenRefresherRaceTest`, `TokenPushRaceTest`) and the `tokenFlows` rows of
  `native/push-render/push-render-cases.json`. The race suites stand in for the keychain and the
  Keystore, so neither is covered across processes.
- The Android unit tests also cover decryption in a push: `PushResolverTest` (text shown for an
  event the device read, the outer sender kept, "Encrypted message" when it could not, nothing
  decrypted without a crypto device ID or under Always hide, injected clear text still hidden),
  the `decrypted` cases of `push-render-cases.json` (XCTest runs them too) and, in the crypto
  module, `PushDecryptionTest` (no store or a store being deleted is never opened or made, the
  call runs on the machine's own executor, the timeout, the wiped key, a library that
  did not load). `PushDecryptionTest` stands in for the crate, so these tests decrypt no real event.
  `push-render-android.e2e.mts` does, on the emulator through the debug probe: the app sends a
  message into an encrypted room and is terminated, a stub homeserver serves that event, and the
  notification must show its text; served under a session ID the device has no key for, it must
  stay "Encrypted message".
- iOS's decryption in a push has the same kinds of test and no more. `PushContentResolverTests`
  (`trinity-ios:test-push`) repeats the `PushResolverTest` cases above with a stand-in decryptor,
  and `PushDecryptionTests` (`trinity-ios:test-crypto`) the `PushDecryptionTest` cases for `read`
  with a stand-in for the crate: the batch, the shield rule, `missingKey`, no store or no key
  never opened or made. Neither decrypts a real event, and neither
  can see the key wiped. `push-render-ios.e2e.mts` (nightly)
  does decrypt one: the app sends a message into an encrypted room and the debug probe
  must show its text. The probe runs in the app's process on the app's own machine, so it shows
  the rules and the crate, not the extension: `NotificationService.swift`, the extension's link
  of the crate, the second holder `nse` and the lease between two processes are compiled by CI
  and run by nothing.
  iOS's catch-up has unit tests only, the Swift twins of the Android ones in the next item
  (`PushContentResolverTests`, `URLSessionMatrixPushAPITests`, `PushDecryptionTests`), and
  `AppPresenceTests` for the running mark. No installed-app case: the probe needs a running app,
  whose own sync has the key first.
- The to-device catch-up has its own Android unit tests. `PushResolverTest`: a missing key is
  caught up and the event read; an event read the first time, and another failure, ask for no
  to-device messages; nothing pending means no second read; a failed `/sync` read or a batch the
  machine did not take stays "Encrypted message"; a key still missing afterwards is not tried
  again; no catch-up with less than 2 s left or under Always hide. `HttpMatrixApiTest`, the
  `pendingToDevice…` cases: the URL has `timeout=0`, `set_presence=offline`, the filter above and no `since`, and two
  reads never send the same query; the events
  and the key counts come back as text; an answer without events is empty; an error status, a body
  over 2 MiB or bad JSON is a failed read. `PushDecryptionTest`: `read` reports a missing key only
  for those two error codes; `receiveToDevice` passes the events to `receiveSyncChanges` as text,
  refuses without a store, on an error answer and for key counts that are not an object, and obeys
  its timeout. These stand in for the homeserver and the crate. The crate test
  `a_room_key_delivered_again_changes_nothing` (`native/crypto`, real `matrix-sdk-crypto`, a
  stand-in homeserver) feeds a machine the same room key message four times: the first decrypts,
  each repeat answers "unable to decrypt" with no outgoing request and no missing session, a room
  event still decrypts, and a later key on the same Olm session arrives.
  `push-render-android.e2e.mts` gains the emulator case "shows the text of a message whose key
  arrived after the app closed": a second user with
  WASM crypto, run in the test's Node process, sends into an encrypted room once while the app is
  open, then, with the app terminated, discards its session and sends again; a stub homeserver
  serves that event and, for `/sync`, the app user's pending to-device messages, which the test
  read with the same request without `since`; the notification must show the second message's
  text, and the app, started again, must read both messages after its own sync delivers the same
  to-device messages a second time. No test covers more than one page of pending messages or many
  pushes and app starts interleaved.
- Not checked on a device: a real FCM push for an encrypted message on a phone, Doze and
  background limits, a phone before its first unlock, and the memory an open machine holds.
- `pnpm nx test scripts` runs `native-token-logging`, which fails when a token source logs or
  `NativeTokenResult` gains a `refreshToken`. It does not see a logging call hidden in a
  dependency.
- `e2e/mobile/specs/push-render-ios.e2e.mts` and `push-render-android.e2e.mts` drive the
  renderers through debug-only probes; the Android spec also taps the notification it posted
  with the app terminated and checks that the room opens. Both also store an already expired
  token and check for the expired-token text. They do not show a real FCM token,
  the extension launching, locked-phone rendering or closed-app delivery through
  `push.trinityproject.dev`, and nothing covers tap-to-open on iOS; check those on a device
  ([#1152](https://github.com/quwisky/trinity-matrix-client/issues/1152)).

The source of truth is
[`push.service.ts`](../../libs/data-access/notifications/src/lib/push.service.ts),
[`push-handoff.service.ts`](../../libs/data-access/notifications/src/lib/push-handoff.service.ts),
[`native-push-registration.service.ts`](../../libs/platform-native/src/lib/native-push-registration.service.ts),
[`push-handoff.bridge.ts`](../../libs/native/capacitor-push/src/lib/push-handoff.bridge.ts),
[`NotificationService.swift`](../../ios/App/NotificationService/NotificationService.swift),
[`PushHandoffPlugin.swift`](../../libs/native/capacitor-push/ios/Sources/PushHandoffPlugin/PushHandoffPlugin.swift) and
[`TrinityMessagingService.kt`](../../libs/native/capacitor-push/android/src/main/kotlin/dev/trinityproject/trinity/push/TrinityMessagingService.kt).
