import { browser, expect } from '@wdio/globals';
import { SERVER_NAME } from '../../support/homeserver/start.mjs';
import { login, signInPageShown, tap, waitForRooms } from '../support/app.mts';
import { startEncryptingUser } from '../support/encrypting-user.mts';
import {
  accessToken,
  createRoom,
  inviteUser,
  joinRoom,
  pendingToDeviceSync,
  registerUser,
  roomEvent,
  roomWithSender,
  sendMessage,
  uniqueId,
} from '../support/matrix.mts';
import { nativeCryptoBuild, REGISTRY_KEY } from '../support/mas.mts';
import {
  APP_PACKAGE,
  native,
  resetApp,
  restartApp,
  shell,
  webview,
} from '../support/session.mts';
import { onlyOn } from '../support/platform.mts';
import {
  passwordAccountToken,
  pluginCall,
  type PushStub,
  startPushStub,
  storeExpiredOAuthAccount,
  storeExpiredPushAccount,
  storeStubPushAccount,
  tokenAnswersForUnknownAccount,
  tokenRoundTrip,
} from '../support/push-handoff.mts';

const PROBE = `${APP_PACKAGE}/dev.trinityproject.trinity.push.PushRenderProbeReceiver`;

const uiSelector = (selector: string) => $(`android=${selector}`);

/** Unpadded base64url of the room id: the Rooms route segment. */
const roomSegment = (roomId: string): string =>
  Buffer.from(roomId).toString('base64url');

/** `mobile: shell` goes through the device shell: quote values carrying `$` or `!`. */
const quoted = (value: string): string => `'${value}'`;

const roomButton = (name: string) =>
  $(`//button[contains(@class,"channel")][contains(.,"${name}")]`);

type MatrixEventJson = Readonly<Record<string, unknown>>;

/** The message row (class token `msg`) showing `text` in the open room's timeline. */
const messageRow = (text: string) =>
  $(
    `//*[contains(@class,"scroll")]//*[contains(concat(" ",normalize-space(@class)," ")," msg ")][contains(.,"${text}")]`,
  );

async function openRoom(name: string): Promise<void> {
  await tap('[data-testid="rail-rooms"]');
  await expect(roomButton(name)).toBeDisplayed({ wait: 30_000 });
  await roomButton(name).click();
}

/**
 * The store's keys are plain text (its values are Keystore-encrypted), so the account's rooms
 * key shows the first room batch landed; debug builds allow run-as.
 */
async function handoffHoldsRooms(userId: string): Promise<void> {
  await browser.waitUntil(
    async () =>
      (
        await shell('run-as', [
          APP_PACKAGE,
          'cat',
          'shared_prefs/trinity_push_handoff.xml',
        ])
      ).includes(`rooms:${userId}`),
    {
      timeout: 30_000,
      timeoutMsg: 'the app never wrote the room to the push handoff store',
    },
  );
}

/** Hand the renderer a push for the event through its probe receiver, as FCM would. */
async function deliverPush(
  userId: string,
  roomId: string,
  eventId: string,
): Promise<void> {
  const sent = await shell('am', [
    'broadcast',
    '--include-stopped-packages',
    '-n',
    PROBE,
    '--es',
    'trinity_user_id',
    quoted(userId),
    '--es',
    'room_id',
    quoted(roomId),
    '--es',
    'event_id',
    quoted(eventId),
  ]);
  expect(sent).toContain('Broadcast completed');
}

/** Skips the test on a build without native crypto. Run once the sign-in page shows. */
async function skipWithoutNativeCrypto(test: Mocha.Context): Promise<void> {
  if (await nativeCryptoBuild()) return;
  console.log(
    `[mobile] skipped: ${test.test?.fullTitle() ?? ''} — the build has no native crypto, so a push decrypts nothing`,
  );
  test.skip();
}

/** The signed-in account, whose device must keep its crypto store in the native crate. */
async function nativeAccount(): Promise<{ userId: string; deviceId: string }> {
  const { value } = (await pluginCall('Preferences', 'get', {
    key: REGISTRY_KEY,
  })) as { value: string };
  const account = (
    JSON.parse(value) as {
      accounts: { userId: string; deviceId: string; cryptoBackend?: string }[];
    }
  ).accounts[0];
  if (!account) throw new Error('the app has no stored account');
  expect(account.cryptoBackend).toBe('native');
  return account;
}

type EncryptingUser = Awaited<ReturnType<typeof startEncryptingUser>>;

interface LateKeyRoom {
  readonly client: EncryptingUser;
  readonly crypto: NonNullable<ReturnType<EncryptingUser['getCrypto']>>;
  readonly account: { userId: string; deviceId: string };
  /** The app device's own token: only it reads that device's to-device messages. */
  readonly token: string;
  readonly roomId: string;
  readonly roomName: string;
  readonly sender: string;
  /** A message the app showed before the body ran. */
  readonly first: string;
}

/**
 * Signs the app in next to a sender on its own client in one encrypted room, waits until the
 * sender's first message shows in the app, and runs `body`. Skips the test on a build without
 * native crypto.
 */
async function withSenderInEncryptedRoom(
  test: Mocha.Context,
  prefix: string,
  body: (room: LateKeyRoom) => Promise<void>,
): Promise<void> {
  await signInPageShown();
  await skipWithoutNativeCrypto(test);
  const user = uniqueId(prefix);
  const pass = `${user}-pass`;
  const sender = uniqueId(`${prefix}-sender`);
  const senderPass = `${sender}-pass`;
  const roomName = `Room ${user}`;
  await registerUser(user, pass);
  await registerUser(sender, senderPass);
  const senderToken = await accessToken(sender, senderPass);
  const roomId = await createRoom(senderToken, roomName, true);
  await inviteUser(senderToken, roomId, `@${user}:${SERVER_NAME}`);
  await joinRoom(await accessToken(user, pass), roomId);

  // The app's user is in the room before either client starts, so both first syncs hold it.
  const client = await startEncryptingUser(senderToken);
  try {
    await login(user, pass);
    await openRoom(roomName);
    const account = await nativeAccount();
    const token = await passwordAccountToken(account.userId);
    await handoffHoldsRooms(account.userId);

    const crypto = client.getCrypto();
    if (!crypto) throw new Error('the sender has no crypto');
    // A message sent before the sender knows the app's device carries no room key for it.
    await browser.waitUntil(
      async () =>
        client.getRoom(roomId)?.getMember(account.userId)?.membership ===
          'join' &&
        (await crypto.isEncryptionEnabledInRoom(roomId)) &&
        ((await crypto.getUserDeviceInfo([account.userId], true))
          .get(account.userId)
          ?.has(account.deviceId) ??
          false),
      {
        timeout: 30_000,
        timeoutMsg: 'the sender never saw the app user joined with its device',
      },
    );
    const first = `before you left ${uniqueId('msg')}`;
    await client.sendTextMessage(roomId, first);
    await expect(messageRow(first)).toBeDisplayed({ wait: 30_000 });

    await body({
      client,
      crypto,
      account,
      token,
      roomId,
      roomName,
      sender,
      first,
    });
  } finally {
    client.stopClient();
  }
}

/**
 * Makes the stub answer with the event and the device's pending to-device messages as the
 * homeserver holds them now, and returns those messages.
 */
async function serveFromHomeserver(
  stub: PushStub,
  token: string,
  roomId: string,
  eventId: string,
): Promise<unknown[]> {
  const event = await roomEvent(token, roomId, eventId);
  expect(event['type']).toBe('m.room.encrypted');
  const pending = await pendingToDeviceSync(token);
  const toDevice =
    (pending['to_device'] as { events?: unknown[] } | undefined)?.events ?? [];
  stub.serve(event, {
    toDevice,
    oneTimeKeyCounts: pending['device_one_time_keys_count'] ?? {},
  });
  return toDevice;
}

/**
 * Send `text` from the app into a new encrypted room, close the app, and deliver a push for
 * that event, which the stub homeserver answers with `served(event)`. Expects `shown` in the
 * notification. Skips the test on a build without native crypto.
 */
async function closedAppPushShows(
  test: Mocha.Context,
  text: string,
  served: (event: MatrixEventJson) => MatrixEventJson,
  shown: string,
): Promise<void> {
  await signInPageShown();
  await skipWithoutNativeCrypto(test);
  const user = uniqueId('android-push-e2ee');
  const pass = `${user}-pass`;
  const roomName = `Room ${user}`;
  await registerUser(user, pass);
  const token = await accessToken(user, pass);
  const roomId = await createRoom(token, roomName, true);

  await login(user, pass);
  await openRoom(roomName);
  // The app's own message is the pushed event: sending it leaves the room key in the device's
  // native store.
  const composer = $('[data-testid="composer-input"]');
  await expect(composer).toBeDisplayed();
  await composer.click();
  await browser.keys(text);
  await $('[data-testid="composer-send"]').click();
  const row = messageRow(text);
  await expect(row).toBeDisplayed({ wait: 20_000 });
  let eventId = '';
  await browser.waitUntil(
    async () => {
      eventId = (await row.getAttribute('data-mid')) ?? '';
      return eventId.startsWith('$');
    },
    { timeout: 20_000, timeoutMsg: 'message never reached the homeserver' },
  );
  const event = await roomEvent(token, roomId, eventId);
  expect(event['type']).toBe('m.room.encrypted');

  const account = await nativeAccount();
  await handoffHoldsRooms(account.userId);

  const stub = await startPushStub(served(event), user);
  try {
    await storeStubPushAccount(stub, account.userId, account.deviceId);
    await native();
    await browser.terminateApp(APP_PACKAGE);
    await deliverPush(account.userId, roomId, eventId);

    await browser.execute('mobile: openNotifications');
    await expect(
      uiSelector(`new UiSelector().textContains("${shown}")`),
    ).toBeDisplayed({ wait: 30_000 });
    expect(stub.counts()).toEqual({
      grants: 0,
      spentSends: 0,
      staleBearers: 0,
    });
  } finally {
    await stub.close();
  }
}

describe('device-rendered push on Android', () => {
  before(
    onlyOn(
      'android',
      'drives the Android renderer through its debug-only probe receiver and reads the notification shade',
    ),
  );
  beforeEach(resetApp);

  it('posts the room notification from the handoff store with the app closed and opens the room when tapped', async () => {
    const room = await roomWithSender('android-push');

    await login(room.user, room.pass);
    await tap('[data-testid="rail-rooms"]');
    await expect(roomButton(room.roomName)).toBeDisplayed({ wait: 30_000 });
    await handoffHoldsRooms(room.userId);

    await native();
    await browser.terminateApp(APP_PACKAGE);
    const eventId = await sendMessage(
      room.senderToken,
      room.roomId,
      `closed ${uniqueId('msg')}`,
    );
    await deliverPush(room.userId, room.roomId, eventId);

    await browser.execute('mobile: openNotifications');
    // Native code does not trust this run's Caddy CA, so the fetch fails and the renderer
    // shows the stored room name with its fetch-failure text. The message text is proven by
    // the shared render fixture (JUnit) and the iOS spec. The room name shows twice in a
    // conversation notification (header and title), so take its first node.
    await expect(
      uiSelector(
        `new UiSelector().textContains("${room.roomName}").instance(0)`,
      ),
    ).toBeDisplayed({ wait: 30_000 });
    // Tap the message text, as the local-notification spec taps its body. The room name
    // resolves to the conversation header (`header_text_secondary`, not clickable); a tap
    // there left the notification in the shade and started nothing in CI.
    const notification = uiSelector(
      'new UiSelector().textContains("New message")',
    );
    await expect(notification).toBeDisplayed();
    await notification.click();

    await webview();
    await browser.waitUntil(
      async () =>
        new URL(await browser.getUrl()).pathname ===
        `/rooms/${roomSegment(room.roomId)}`,
      {
        timeout: 30_000,
        timeoutMsg: `the tap never opened room ${room.roomId}`,
      },
    );
  });

  it('posts the open-Trinity text without reading anything once the stored token has expired', async () => {
    const room = await roomWithSender('android-push-expired');

    await login(room.user, room.pass);
    await tap('[data-testid="rail-rooms"]');
    await expect(roomButton(room.roomName)).toBeDisplayed({ wait: 30_000 });
    await handoffHoldsRooms(room.userId);
    await storeExpiredPushAccount(room.userId);

    await native();
    await browser.terminateApp(APP_PACKAGE);
    const eventId = await sendMessage(
      room.senderToken,
      room.roomId,
      `expired ${uniqueId('msg')}`,
    );
    await deliverPush(room.userId, room.roomId, eventId);

    await browser.execute('mobile: openNotifications');
    // No network is involved, so unlike the test above this needs no trusted CA. The title
    // is the stored room name, shown in the header and the title: take its first node.
    await expect(
      uiSelector(
        `new UiSelector().textContains("${room.roomName}").instance(0)`,
      ),
    ).toBeDisplayed({ wait: 30_000 });
    await expect(
      uiSelector(
        'new UiSelector().textContains("Open Trinity to read this message")',
      ),
    ).toBeDisplayed({ wait: 30_000 });
  });

  // The case above has no vault record, so it reads the same with no refresher at all: only this
  // one shows that the service's own wiring refreshes.
  it('refreshes an expired OAuth token with the app closed and posts the message text', async () => {
    const text = `refreshed ${uniqueId('msg')}`;
    const stub = await startPushStub(text, 'Stub Sender');
    try {
      const userId = `@${uniqueId('oauth')}:unknown.invalid`;
      const room = {
        roomId: `!${uniqueId('room')}:unknown.invalid`,
        name: `OAuth ${uniqueId('room')}`,
      };
      await signInPageShown();
      await storeExpiredOAuthAccount(stub, userId, room);

      await native();
      await browser.terminateApp(APP_PACKAGE);
      await deliverPush(userId, room.roomId, '$stub-event');

      await browser.execute('mobile: openNotifications');
      await expect(
        uiSelector(`new UiSelector().textContains("${text}")`),
      ).toBeDisplayed({ wait: 30_000 });
      expect(stub.counts()).toEqual({
        grants: 1,
        spentSends: 0,
        staleBearers: 0,
      });
    } finally {
      await stub.close();
    }
  });

  it('shows the text of an encrypted message with the app closed', async function (this: Mocha.Context) {
    const text = `see you at 8 ${uniqueId('msg')}`;
    await closedAppPushShows(this, text, (event) => event, text);
  });

  it('an encrypted message the device has no key for stays Encrypted message', async function (this: Mocha.Context) {
    await closedAppPushShows(
      this,
      `no key ${uniqueId('msg')}`,
      (event) => ({
        ...event,
        content: {
          ...(event['content'] as MatrixEventJson),
          session_id: 'no-such-session',
        },
      }),
      'Encrypted message',
    );
  });

  it('shows the text of a message whose key arrived after the app closed', async function (this: Mocha.Context) {
    // A second sign-in device, a relaunch and the room read again: past the default budget on
    // a slow emulator.
    this.timeout(300_000);
    await withSenderInEncryptedRoom(
      this,
      'android-push-late-key',
      async ({
        client,
        crypto,
        account,
        token,
        roomId,
        roomName,
        sender,
        first,
      }) => {
        const text = `after you left ${uniqueId('msg')}`;
        // The handoff entry is written from the running app, before the pushed event exists.
        const stub = await startPushStub('not the pushed event', sender);
        try {
          await storeStubPushAccount(stub, account.userId, account.deviceId);
          await native();
          await browser.terminateApp(APP_PACKAGE);

          // A new session: its key waits on the homeserver as a to-device message for the app.
          await crypto.forceDiscardSession(roomId);
          const { event_id: eventId } = await client.sendTextMessage(
            roomId,
            text,
          );
          const toDevice = await serveFromHomeserver(
            stub,
            token,
            roomId,
            eventId,
          );
          expect(toDevice.length).toBeGreaterThan(0);
          await deliverPush(account.userId, roomId, eventId);

          await browser.execute('mobile: openNotifications');
          await expect(
            uiSelector(`new UiSelector().textContains("${text}")`),
          ).toBeDisplayed({ wait: 30_000 });
          expect(stub.counts()).toEqual({
            grants: 0,
            spentSends: 0,
            staleBearers: 0,
          });
          const syncs = stub.syncQueries();
          expect(syncs).toHaveLength(1);
          expect(syncs[0]?.has('since')).toBe(false);
          expect(syncs[0]?.get('timeout')).toBe('0');
          expect(syncs[0]?.get('set_presence')).toBe('offline');
          // A read of that shape acknowledged nothing: the homeserver still holds the messages.
          const still = await pendingToDeviceSync(token);
          expect(
            (still['to_device'] as { events?: unknown[] } | undefined)?.events
              ?.length ?? 0,
          ).toBeGreaterThanOrEqual(toDevice.length);
          // Back closes the notification shade.
          await browser.pressKeyCode(4);
        } finally {
          await stub.close();
        }

        // The app's own sync now delivers the same to-device messages a second time.
        await restartApp();
        await waitForRooms();
        await openRoom(roomName);
        await expect(messageRow(first)).toBeDisplayed({ wait: 30_000 });
        await expect(messageRow(text)).toBeDisplayed({ wait: 30_000 });
      },
    );
  });

  // The gate of push decryption: no room key is lost in any of these states.
  it('keeps every message readable across pushes with the app closed, in the background and restarted', async function (this: Mocha.Context) {
    // Six pushes, each with a wait for its notification, and two app starts.
    this.timeout(600_000);
    await withSenderInEncryptedRoom(
      this,
      'android-push-soak',
      async ({
        client,
        crypto,
        account,
        token,
        roomId,
        roomName,
        sender,
        first,
      }) => {
        const stub = await startPushStub('not the pushed event', sender);
        const texts: string[] = [];
        try {
          await storeStubPushAccount(stub, account.userId, account.deviceId);
          // Two pushes in a row with no app start between, a start, two with the app behind
          // Home (its client may sync the same key at the same moment), and two closed again.
          let running = true;
          for (const state of [
            'closed',
            'closed',
            'home',
            'home',
            'closed',
            'closed',
          ]) {
            if (state === 'home') {
              if (!running) {
                await browser.activateApp(APP_PACKAGE);
                await webview();
                await waitForRooms(90_000);
                // Each app start mirrors the real homeserver into the entry again.
                await storeStubPushAccount(
                  stub,
                  account.userId,
                  account.deviceId,
                );
                running = true;
              }
              await native();
              await browser.pressKeyCode(3);
            } else {
              await native();
              await browser.terminateApp(APP_PACKAGE);
              running = false;
            }

            // A new session each time: its key reaches the app's device as a to-device message.
            await crypto.forceDiscardSession(roomId);
            const text = `soak ${texts.length} ${uniqueId('msg')}`;
            const { event_id: eventId } = await client.sendTextMessage(
              roomId,
              text,
            );
            await serveFromHomeserver(stub, token, roomId, eventId);
            await deliverPush(account.userId, roomId, eventId);

            await browser.execute('mobile: openNotifications');
            await expect(
              // The renderer's conversation layout: behind Home the app, which has no push
              // registration here, posts a plain notification with the same text too.
              uiSelector(
                `new UiSelector().resourceId("android:id/message_text").textContains("${text}")`,
              ),
            ).toBeDisplayed({ wait: 30_000 });
            // Clearing closes the shade, and keeps the next round's notifications few enough
            // that Android does not fold them into a group, which hides the text.
            await uiSelector('new UiSelector().text("Clear all")').click();
            texts.push(text);
          }
          const syncs = stub.syncQueries();
          // Each of the four pushes that found the app closed had to catch up.
          expect(syncs.length).toBeGreaterThanOrEqual(4);
          expect(syncs.every((query) => !query.has('since'))).toBe(true);
        } finally {
          await stub.close();
        }

        await restartApp();
        await waitForRooms(90_000);
        await openRoom(roomName);
        for (const text of [first, ...texts]) {
          await expect(messageRow(text)).toBeDisplayed({ wait: 30_000 });
        }
      },
    );
  });

  it('answers the token calls for an account with no tokens through the installed plugin', async () => {
    const answers = await tokenAnswersForUnknownAccount(
      `@${uniqueId('nobody')}:unknown.invalid`,
    );

    expect(answers.current).toEqual({ kind: 'gone' });
    expect(answers.refresh).toEqual({ kind: 'gone' });
    expect(answers.malformedRemovals).toEqual(
      Array.from({ length: 6 }, () =>
        expect.stringContaining('Must provide a userId or all: true'),
      ),
    );
    expect(answers.malformedSweeps).toEqual(
      Array.from({ length: 4 }, () =>
        expect.stringContaining('Must provide userIds'),
      ),
    );
  });

  it('stores, reads and removes tokens through the installed plugin, with no network', async () => {
    // The launch sweep removes any record with no account, so it must have finished first.
    await signInPageShown();
    const accessTokenExpiresAt = 4_102_444_800_000;
    const answers = await tokenRoundTrip(
      `@${uniqueId('vault')}:unknown.invalid`,
      `@${uniqueId('nobody')}:unknown.invalid`,
      {
        lineage: 'L',
        accessToken: 'synthetic-access',
        refreshToken: 'synthetic-refresh',
        accessTokenExpiresAt,
        tokenEndpoint: 'https://unreachable.invalid/token',
        revocationEndpoint: 'https://unreachable.invalid/revoke',
        clientId: 'synthetic-client',
        deviceId: 'SYNTHETIC',
      },
    );

    expect(answers.stored).toEqual({ stored: true });
    expect(answers.current).toEqual({
      kind: 'current',
      accessToken: 'synthetic-access',
      accessTokenExpiresAt,
    });
    expect(answers.current).not.toHaveProperty('refreshToken');
    expect(answers.revokedUnknown).toEqual({ kind: 'gone' });
    expect(answers.sweepKeeping).toEqual({ removed: expect.any(Number) });
    expect(answers.currentKept).toEqual(answers.current);
    expect(answers.currentAfter).toEqual({ kind: 'gone' });
    expect(answers.sweepOfAll).toEqual({ removed: 1 });
    expect(answers.currentSwept).toEqual({ kind: 'gone' });
    expect(answers.currentAfterAll).toEqual({ kind: 'gone' });
  });
});
