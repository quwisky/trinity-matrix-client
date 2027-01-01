import { browser, expect } from '@wdio/globals';
import { login, tap, waitForRooms } from '../support/app.mts';
import {
  BIOMETRIC_PROMPT_COMMAND,
  FINGERPRINT_COUNTS_COMMAND,
  SECURE_WINDOW_COMMAND,
  parseBiometricPrompt,
  parseFingerprintCounts,
  parseSecureWindow,
} from '../support/android-shell.mts';
import { registerUser, uniqueId } from '../support/matrix.mts';
import { onlyOn } from '../support/platform.mts';
import { native, resetApp, shell } from '../support/session.mts';

// App lock on Android (spec 2026-10-12). The emulator has no screen lock, so App lock runs on
// the Trinity PIN alone (decision 24); the last suite gives it one, and a fingerprint.
// FLAG_SECURE on Trinity's window proves the app-switcher cover (decision 13) follows App lock.
// The PIN is a test value; no failure message carries it.
const PIN = '482913';
const settingsDialog = '[role="dialog"][aria-label="Settings"]';
const pinDialog = '[data-testid="app-lock-pin-dialog"]';
const cover = '[data-testid="app-lock-cover"]';
/** A blocked row stays focusable, so only `aria-disabled` tells it from one that works. */
const changePinOffered =
  '[data-testid="app-lock-change-pin"]:not([aria-disabled])';
const DEVICE_PIN = '1111';
const ENROLLED_FINGER = 1;
const UNKNOWN_FINGER = 2;

/** Type into an input after a touch tap, which focuses it as a person would. */
async function typeInto(selector: string, value: string): Promise<void> {
  await tap(selector);
  await $(selector).setValue(value);
}

/** The cover is set and cleared over the bridge after the setting changes: poll for it. */
async function expectSecureWindow(secure: boolean): Promise<void> {
  await browser.waitUntil(
    async () =>
      parseSecureWindow(await shell(SECURE_WINDOW_COMMAND)) === secure,
    {
      timeout: 15_000,
      interval: 500,
      timeoutMsg: `FLAG_SECURE never became ${String(secure)}`,
    },
  );
}

async function openSecuritySettings(): Promise<void> {
  await tap('[data-testid="open-settings"]');
  await expect($(settingsDialog)).toBeDisplayed({ wait: 20_000 });
  // The sheet is still sliding in: tap waits for the row to hold still.
  await tap('[data-testid="settings-nav-security"]');
  await expect($('#app-lock-switch')).toExist({ wait: 20_000 });
}

async function closeSettings(): Promise<void> {
  await tap('[data-testid="close-settings"]');
  await expect($(settingsDialog)).not.toBeDisplayed({ wait: 20_000 });
}

const coverOpen = (): Promise<boolean> =>
  browser.execute(
    (selector: string) =>
      document.querySelector(selector)?.hasAttribute('open') ?? false,
    cover,
  );

const fingerprintCounts = async () =>
  parseFingerprintCounts(await shell(FINGERPRINT_COUNTS_COMMAND));

const biometricPromptShown = async (): Promise<boolean> =>
  parseBiometricPrompt(await shell(BIOMETRIC_PROMPT_COMMAND));

/** The emulator's sensor reads one of its numbered fingers. */
const touchSensor = (fingerprintId: number): Promise<unknown> =>
  browser.execute('mobile: fingerprint', { fingerprintId });

/**
 * Touch the sensor at the system prompt until `done`. The prompt's window shows before its
 * sensor listens, and a touch in that gap is lost, so one touch is not enough.
 */
async function touchSensorUntil(
  fingerprintId: number,
  done: () => Promise<boolean>,
  timeoutMsg: string,
): Promise<void> {
  await browser.waitUntil(biometricPromptShown, {
    timeout: 20_000,
    interval: 500,
    timeoutMsg: 'the system biometric prompt never showed',
  });
  // Otherwise the wait below passes without a touch.
  expect(await done()).toBe(false);
  await browser.waitUntil(
    async () => {
      if (await done()) return true;
      // Outside a prompt, a touch on the sensor pulls the notification shade down.
      if (await biometricPromptShown()) await touchSensor(fingerprintId);
      return false;
    },
    { timeout: 30_000, interval: 1_500, timeoutMsg },
  );
}

/**
 * Give the emulator a screen lock and one fingerprint through Settings, which asks for the
 * new PIN and then walks its own screens. Leaves the session in the native context.
 */
async function enrolFingerprint(): Promise<void> {
  await shell('locksettings', ['set-pin', DEVICE_PIN]);
  await shell('am', ['start', '-a', 'android.settings.FINGERPRINT_ENROLL']);
  await native();
  const pinEntry = $(
    'android=new UiSelector().className("android.widget.EditText")',
  );
  await pinEntry.waitForDisplayed({ timeout: 30_000 });
  await pinEntry.setValue(DEVICE_PIN);
  await shell('input', ['keyevent', 'KEYCODE_ENTER']);
  const next = 'android=new UiSelector().textMatches("(?i)more|i agree|next")';
  await browser.waitUntil(
    async () => {
      if ((await fingerprintCounts()).enrolled > 0) return true;
      // A touch between Settings' screens pulls the notification shade down over them.
      await shell('cmd', ['statusbar', 'collapse']);
      // Intro screens have a button; the capture screens only want the sensor.
      if (await $(next).isExisting()) await $(next).click();
      else await touchSensor(ENROLLED_FINGER);
      return false;
    },
    {
      timeout: 90_000,
      interval: 1_000,
      timeoutMsg: 'Settings never enrolled the fingerprint',
    },
  );
  // Settings would still open its "Fingerprint added" screen, over the app the test starts.
  await shell('am', ['force-stop', 'com.android.settings']);
}

describe('App lock on Android', () => {
  before(
    onlyOn(
      'android',
      'reads FLAG_SECURE from the window manager; the iOS app-switcher blur is an owner check',
    ),
  );
  beforeEach(resetApp);

  it('turns on with the PIN alone, covers the app switcher, locks, unlocks and turns off', async () => {
    const user = uniqueId('android-app-lock');
    await registerUser(user, `${user}-pass`);
    await login(user, `${user}-pass`);
    await waitForRooms();
    await expectSecureWindow(false);

    await openSecuritySettings();
    await tap('#app-lock-switch');
    await expect($(pinDialog)).toBeDisplayed({ wait: 20_000 });
    await typeInto('#app-lock-pin-input', PIN);
    await typeInto('#app-lock-pin-confirm', PIN);
    await tap(`${pinDialog} [data-testid="app-lock-pin-submit"]`);
    await expect($('[data-testid="app-lock-after"]')).toBeDisplayed({
      wait: 20_000,
    });
    // The new PIN counts at once: Change PIN works and no "no PIN" note shows.
    await expect($(changePinOffered)).toExist();
    await expect($('[data-testid="app-lock-no-pin"]')).not.toExist();
    await expect(
      $('[data-testid="app-lock-screen-lock-hint"]'),
    ).toBeDisplayed();
    await expect($('[data-testid="app-lock-screen-privacy"]')).toHaveText(
      /blocks screenshots and screen recording, and hides its preview in recent apps\.$/u,
    );
    await expectSecureWindow(true);
    await closeSettings();

    // Lock after defaults to 1 minute; lock now from the account menu instead.
    await tap('[data-testid="user-menu-trigger"]');
    await tap('[data-testid="lock-trinity"]');
    await browser.waitUntil(coverOpen, {
      timeout: 20_000,
      timeoutMsg: 'the lock screen never opened',
    });
    await typeInto(`${cover} [data-testid="app-lock-pin"]`, PIN);
    await tap(`${cover} [data-testid="app-lock-pin-submit"]`);
    await browser.waitUntil(async () => !(await coverOpen()), {
      timeout: 20_000,
      timeoutMsg: 'the lock screen stayed open after the PIN',
    });
    // The cover stays on while App lock is on, locked or not.
    await expectSecureWindow(true);

    // Turning App lock off asks for the PIN again, then takes the cover down.
    await openSecuritySettings();
    // Settings reads support again as it opens: wait for it before a guarded change.
    await expect($(changePinOffered)).toExist({
      wait: 20_000,
    });
    await tap('#app-lock-switch');
    await expect($(pinDialog)).toBeDisplayed({ wait: 20_000 });
    await typeInto('#app-lock-pin-input', PIN);
    await tap(`${pinDialog} [data-testid="app-lock-pin-submit"]`);
    await expect($('[data-testid="app-lock-after"]')).not.toExist({
      wait: 20_000,
    });
    await expectSecureWindow(false);
  });

  describe('with a screen lock and a fingerprint', () => {
    // Mocha runs a nested suite's hooks even when the outer `before` skipped it.
    before(async function () {
      if (browser.isIOS) return this.skip();
      await enrolFingerprint();
    });
    // Clearing the screen lock removes its fingerprints, as the other specs expect.
    after(async () => {
      if (browser.isIOS) return;
      await shell('am', ['force-stop', 'com.android.settings']);
      // Fails when enrolment never set the PIN; the wait below is the check either way.
      await shell('locksettings', ['clear', '--old', DEVICE_PIN]).catch(
        () => undefined,
      );
      await browser.waitUntil(
        async () => (await fingerprintCounts()).enrolled === 0,
        { timeout: 15_000, timeoutMsg: 'the screen lock was not cleared' },
      );
    });

    it('turns on after the fingerprint, and unlocks with it but not with an unknown finger', async () => {
      const user = uniqueId('android-app-lock-finger');
      await registerUser(user, `${user}-pass`);
      await login(user, `${user}-pass`);
      await waitForRooms();

      await openSecuritySettings();
      await tap('#app-lock-switch');
      await touchSensorUntil(
        ENROLLED_FINGER,
        () => $(pinDialog).isDisplayed(),
        'the fingerprint never led on to setting the PIN',
      );
      await typeInto('#app-lock-pin-input', PIN);
      await typeInto('#app-lock-pin-confirm', PIN);
      await tap(`${pinDialog} [data-testid="app-lock-pin-submit"]`);
      await expect($('[data-testid="app-lock-after"]')).toBeDisplayed({
        wait: 20_000,
      });
      await expect($(changePinOffered)).toExist({
        wait: 20_000,
      });
      // The device has a screen lock now, so nothing asks for one.
      await expect(
        $('[data-testid="app-lock-screen-lock-hint"]'),
      ).not.toExist();
      await closeSettings();

      await tap('[data-testid="user-menu-trigger"]');
      await tap('[data-testid="lock-trinity"]');
      await browser.waitUntil(coverOpen, {
        timeout: 20_000,
        timeoutMsg: 'the lock screen never opened',
      });
      await tap(`${cover} [data-testid="app-lock-unlock"]`);
      const { rejected } = await fingerprintCounts();
      await touchSensorUntil(
        UNKNOWN_FINGER,
        async () => (await fingerprintCounts()).rejected > rejected,
        'the sensor never rejected the unknown finger',
      );
      // Android keeps its prompt up for another try; Trinity stays locked behind it.
      expect(await biometricPromptShown()).toBe(true);
      expect(await coverOpen()).toBe(true);
      await touchSensorUntil(
        ENROLLED_FINGER,
        async () => !(await coverOpen()),
        'the lock screen stayed open after the fingerprint',
      );
    });
  });
});
