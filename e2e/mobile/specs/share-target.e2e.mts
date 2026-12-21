import { browser, expect } from '@wdio/globals';
import { login, tap, waitForRooms } from '../support/app.mts';
import {
  accessToken,
  createRoom,
  registerUser,
  uniqueId,
} from '../support/matrix.mts';
import { onlyOn } from '../support/platform.mts';
import {
  APP_PACKAGE,
  native,
  resetApp,
  shell,
  webview,
} from '../support/session.mts';

/** Share plain text into the app the way another app's share sheet does. */
async function shareText(text: string): Promise<void> {
  await native();
  // `mobile: shell` goes through the device shell, which would split the text at its spaces.
  const started = await shell('am', [
    'start',
    '-n',
    `${APP_PACKAGE}/.MainActivity`,
    '-a',
    'android.intent.action.SEND',
    '-t',
    'text/plain',
    '--es',
    'android.intent.extra.TEXT',
    `'${text}'`,
  ]);
  if (/error/i.test(started)) throw new Error(`am start failed: ${started}`);
  await webview();
}

/** Pick the conversation in the switcher the share raises. */
async function pickRoom(name: string): Promise<void> {
  const input = $('[data-testid="switcher-input"]');
  // A stopped app restores its session before the share is asked for.
  await expect(input).toBeDisplayed({ wait: 60_000 });
  await input.setValue(name);
  const result = $(
    `//*[@data-testid="switcher-result"][contains(.,"${name}")]`,
  );
  await expect(result).toBeDisplayed({ wait: 30_000 });
  await result.click();
}

describe('sharing into Trinity from another app', () => {
  before(
    onlyOn(
      'android',
      'sends an ACTION_SEND intent; the iOS share extension is not built yet',
    ),
  );
  beforeEach(resetApp);

  it('puts shared text in the draft of the picked room, running or not', async () => {
    const user = uniqueId('android-share');
    const pass = `${user}-pass`;
    const roomName = `Share ${user}`;
    await registerUser(user, pass);
    await createRoom(await accessToken(user, pass), roomName);
    await login(user, pass);
    await waitForRooms();

    await shareText('shared while running');
    await pickRoom(roomName);
    const composer = $('[data-testid="composer-input"]');
    await expect(composer).toHaveValue('shared while running', {
      wait: 30_000,
    });

    // Nothing was sent: the text waits for Send.
    await tap('[data-testid="composer-send"]');
    await expect(
      $(
        '//*[contains(@class,"scroll")]//*[contains(concat(" ",normalize-space(@class)," ")," msg ")][contains(.,"shared while running")]',
      ),
    ).toBeDisplayed({ wait: 30_000 });

    await native();
    await shell('am', ['force-stop', APP_PACKAGE]);
    await shareText('shared from a cold start');
    await pickRoom(roomName);
    await expect($('[data-testid="composer-input"]')).toHaveValue(
      'shared from a cold start',
      { wait: 30_000 },
    );
    // The host sees the launch intent twice; a second picker would follow the first share.
    await browser.pause(2_000);
    await expect($('[data-testid="switcher-input"]')).not.toBeDisplayed();
  });
});
