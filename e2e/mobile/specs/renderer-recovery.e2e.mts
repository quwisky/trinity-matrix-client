import { browser, expect } from '@wdio/globals';
import {
  login,
  signInPageShown,
  tap,
  waitForDurableActiveAccount,
  waitForRooms,
} from '../support/app.mts';
import {
  accessToken,
  createRoom,
  registerUser,
  uniqueId,
} from '../support/matrix.mts';
import { onlyOn } from '../support/platform.mts';
import {
  APP_PACKAGE,
  crashRenderer,
  goBack,
  native,
  resetApp,
  shell,
  webview,
} from '../support/session.mts';

// Appium's queryAppState: 4 is running in the foreground, 1 is not running.
const RUNNING_IN_FOREGROUND = 4;
const NOT_RUNNING = 1;

const appState = async (): Promise<number> =>
  Number(await browser.queryAppState(APP_PACKAGE));

const pathname = async (): Promise<string> =>
  new URL(await browser.getUrl()).pathname;

const roomSegment = (roomId: string): string =>
  Buffer.from(roomId).toString('base64url');

/** Crash the renderer and return to the WebView MainActivity recreated. */
async function crashAndRecover(): Promise<void> {
  await crashRenderer();
  await native();
  await browser.waitUntil(
    async () => (await appState()) === RUNNING_IN_FOREGROUND,
    { timeout: 30_000, timeoutMsg: 'the app did not stay in the foreground' },
  );
  await webview();
}

async function signedInAccount(): Promise<string> {
  const accountId = new URL(await browser.getUrl()).searchParams.get('account');
  if (!accountId) throw new Error('no active account');
  // The reload must find the session on disk, as after a restart.
  await waitForDurableActiveAccount(accountId);
  return accountId;
}

describe('WebView renderer recovery', () => {
  before(onlyOn('android', 'iOS has no onRenderProcessGone'));
  beforeEach(resetApp);

  it('reloads the app, still signed in, when the renderer crashes', async () => {
    const user = uniqueId('renderer');
    const pass = `${user}-pass`;
    await registerUser(user, pass);
    await login(user, pass);
    await waitForRooms();
    await signedInAccount();

    await crashAndRecover();

    // /rooms?account=… is reached only with a restored session.
    await waitForRooms(60_000);
  });

  it('lets Android end the app after three recoveries within five minutes', async () => {
    for (let recovery = 1; recovery <= 3; recovery += 1) {
      await crashAndRecover();
      await signInPageShown();
    }

    await crashRenderer();
    await native();
    await browser.waitUntil(async () => (await appState()) === NOT_RUNNING, {
      timeout: 30_000,
      timeoutMsg: 'the app kept running after a fourth renderer death',
    });
  });

  it('does not open the launch link again after recovering', async () => {
    const user = uniqueId('renderer-link');
    const pass = `${user}-pass`;
    await registerUser(user, pass);
    const token = await accessToken(user, pass);
    const linked = { name: `Linked ${user}`, id: '' };
    const other = { name: `Other ${user}`, id: '' };
    linked.id = await createRoom(token, linked.name);
    other.id = await createRoom(token, other.name);
    await login(user, pass);
    await waitForRooms();
    await signedInAccount();

    // Cold-start from the link, so it is the activity's launch intent.
    await native();
    await shell('am', ['force-stop', APP_PACKAGE]);
    await shell('am', [
      'start',
      '-a',
      'android.intent.action.VIEW',
      '-d',
      `dev.trinityproject.trinity://matrix.to/#/${encodeURIComponent(linked.id)}`,
      APP_PACKAGE,
    ]);
    await webview();
    await expect($('[data-testid="room-link-preview"]')).toBeDisplayed({
      wait: 90_000,
    });
    await tap('[data-testid="room-link-primary"]');
    await browser.waitUntil(
      async () => (await pathname()) === `/rooms/${roomSegment(linked.id)}`,
      { timeout: 30_000, timeoutMsg: 'the linked room never opened' },
    );
    // On a phone the rail is hidden while a room is open; Back returns to the list.
    await goBack();
    await tap(
      `//button[contains(@class,"channel")][contains(.,"${other.name}")]`,
    );
    await browser.waitUntil(
      async () => (await pathname()) === `/rooms/${roomSegment(other.id)}`,
      { timeout: 20_000, timeoutMsg: 'the other room never opened' },
    );

    await crashAndRecover();

    await browser.waitUntil(
      async () => new URL(await browser.getUrl()).searchParams.has('account'),
      { timeout: 60_000, timeoutMsg: 'the reload never restored the account' },
    );
    // Long enough for a replayed launch link to raise its preview.
    await browser.pause(10_000);
    await expect($('[data-testid="room-link-preview"]')).not.toBeDisplayed();
    expect(await pathname()).not.toBe(`/rooms/${roomSegment(linked.id)}`);
  });
});
