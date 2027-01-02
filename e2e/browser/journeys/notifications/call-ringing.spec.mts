import {
  testResourceId,
  test,
  expect,
  type APIRequestContext,
} from '../../../fixtures.mts';
import { login, homeserverSession } from '../../../support/app.mts';
import {
  apiLogin,
  registerUser,
  type ApiUser,
} from '../../../support/account.mts';
import { settleOpenedRoom } from '../../../support/message-composer.mts';
import { sendWithRetry } from '../../support/cs-api.mts';
import {
  postMessageForId,
  waitForSyncedPushRules,
} from '../../support/notification-journey.mts';

// The caller is only an API client: a call rings from its two events, without the call stack
// that conversations/call.spec.mts needs to join one.
const session = homeserverSession();

const CALL_RULE = '.m.rule.call';

test.describe('Call ringing', () => {
  test.skip(!session.available, 'needs a Matrix homeserver');

  test('a call rings with calls on and stays silent with calls off', async ({
    page,
    request,
  }) => {
    const hs = session.hs as string;
    const runId = testResourceId('run');
    const readerUser = `ring-reader-${runId}`;
    const readerPass = `${readerUser}-pass`;
    const bobUser = `ring-bob-${runId}`;
    const bobPass = `${bobUser}-pass`;
    const bobName = `Bob ${runId}`;
    await registerUser(request, readerUser, readerPass);
    await registerUser(request, bobUser, bobPass);
    const reader = await apiLogin(request, hs, readerUser, readerPass);
    const bob = await apiLogin(request, hs, bobUser, bobPass);
    await setDisplayName(request, hs, bob, bobName);
    const roomId = await openDirectChat(request, hs, bob, reader);

    await login(page, {
      available: true,
      hs,
      user: readerUser,
      pass: readerPass,
    });
    await page.getByRole('button', { name: /^Direct messages/ }).click();
    await page.locator('.channel', { hasText: bobName }).click();
    await expect(page.getByTestId('composer-input')).toBeVisible();
    await settleOpenedRoom(page);

    const ring = page.getByRole('alertdialog', { name: 'Incoming call' });
    const callLines = page
      .locator('.scroll')
      .getByText(`${bobName} started a video call`);

    await startCall(request, hs, bob, roomId, 'first-call');
    await expect(ring).toContainText(`${bobName} is calling`, {
      timeout: 30_000,
    });
    await ring.getByRole('button', { name: 'Decline' }).click();
    await expect(ring).toBeHidden();
    await expect(callLines).toHaveCount(1);

    const callsOff = waitForSyncedPushRules(page, (rules) =>
      rules.underride?.some(
        (rule) => rule.rule_id === CALL_RULE && rule.enabled === false,
      ),
    );
    await sendWithRetry('switch calls off', () =>
      request.put(
        `${hs}/_matrix/client/v3/pushrules/global/underride/${CALL_RULE}/enabled`,
        { headers: reader.headers, data: { enabled: false } },
      ),
    );
    await callsOff;

    await startCall(request, hs, bob, roomId, 'second-call');
    await expect(callLines).toHaveCount(2, { timeout: 30_000 });
    // A ring shows a moment after its line, once the room's encryption is looked up, so a
    // later message has to arrive before its absence means anything.
    const message = `After the call ${runId}`;
    await postMessageForId(request, hs, bob, roomId, runId, message);
    await expect(page.locator('.scroll').getByText(message)).toBeVisible({
      timeout: 30_000,
    });
    await expect(ring).toBeHidden();
  });
});

async function setDisplayName(
  request: APIRequestContext,
  hs: string,
  user: ApiUser,
  name: string,
): Promise<void> {
  await sendWithRetry('set display name', () =>
    request.put(
      `${hs}/_matrix/client/v3/profile/${encodeURIComponent(user.userId)}/displayname`,
      { headers: user.headers, data: { displayname: name } },
    ),
  );
}

/** An unencrypted chat `caller` opens with `callee`, who joins and has it as a direct chat. */
async function openDirectChat(
  request: APIRequestContext,
  hs: string,
  caller: ApiUser,
  callee: ApiUser,
): Promise<string> {
  const created = await sendWithRetry('create direct chat', () =>
    request.post(`${hs}/_matrix/client/v3/createRoom`, {
      headers: caller.headers,
      data: {
        preset: 'trusted_private_chat',
        is_direct: true,
        invite: [callee.userId],
      },
    }),
  );
  const { room_id: roomId } = (await created.json()) as { room_id: string };
  await sendWithRetry('join direct chat', () =>
    request.post(`${hs}/_matrix/client/v3/join/${encodeURIComponent(roomId)}`, {
      headers: callee.headers,
      data: {},
    }),
  );
  await sendWithRetry('mark as direct chat', () =>
    request.put(
      `${hs}/_matrix/client/v3/user/${encodeURIComponent(callee.userId)}/account_data/m.direct`,
      { headers: callee.headers, data: { [caller.userId]: [roomId] } },
    ),
  );
  return roomId;
}

/** Join the room's call as `caller` and ring the others, as Element Call does. */
async function startCall(
  request: APIRequestContext,
  hs: string,
  caller: ApiUser,
  roomId: string,
  txnId: string,
): Promise<void> {
  const room = `${hs}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}`;
  const member = encodeURIComponent(`_${caller.userId}_DEVICE_m.call`);
  await sendWithRetry('join the call', () =>
    request.put(`${room}/state/org.matrix.msc3401.call.member/${member}`, {
      headers: caller.headers,
      data: {
        application: 'm.call',
        call_id: '',
        device_id: 'DEVICE',
        focus_active: { type: 'livekit' },
      },
    }),
  );
  await sendWithRetry('ring', () =>
    request.put(`${room}/send/org.matrix.msc4075.rtc.notification/${txnId}`, {
      headers: caller.headers,
      data: {
        notification_type: 'ring',
        sender_ts: Date.now(),
        lifetime: 30_000,
        'm.call.intent': 'video',
      },
    }),
  );
}
