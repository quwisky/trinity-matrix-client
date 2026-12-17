import {
  expect,
  testResourceId,
  type APIRequestContext,
  type Page,
} from '../../fixtures.mts';
import { waitForRooms, type HomeserverSession } from '../../support/app.mts';
import { registerUser, type AccountSession } from '../../support/account.mts';

// Encryption steps the trust journeys share: a throwaway account, an encrypted room made
// over the API, first-device setup through the app, and opening a room by name. Never logs
// tokens, passwords or recovery keys.

/** A throwaway account registered for one test attempt. */
export interface FreshAccount {
  readonly hs: string;
  readonly user: string;
  readonly pass: string;
  readonly asSession: HomeserverSession;
}

/** Register `<prefix>-<attempt id>`; the same prefix within one attempt is the same user. */
export async function freshAccount(
  request: APIRequestContext,
  hs: string,
  prefix: string,
): Promise<FreshAccount> {
  const user = `${prefix}-${testResourceId('run')}`;
  const pass = `${user}-pass`;
  await registerUser(request, user, pass);
  return {
    hs,
    user,
    pass,
    asSession: { available: true, hs, user, pass } as HomeserverSession,
  };
}

/** Create a private, encrypted room owned by `account`; returns its id. */
export async function createEncryptedRoom(
  request: APIRequestContext,
  hs: string,
  account: AccountSession,
  name: string,
): Promise<string> {
  const res = await request.post(`${hs}/_matrix/client/v3/createRoom`, {
    headers: { Authorization: `Bearer ${account.accessToken}` },
    data: {
      name,
      preset: 'private_chat',
      initial_state: [
        {
          type: 'm.room.encryption',
          state_key: '',
          content: { algorithm: 'm.megolm.v1.aes-sha2' },
        },
      ],
    },
  });
  if (!res.ok()) {
    throw new Error(`createRoom failed with status ${res.status()}`);
  }
  return ((await res.json()) as { room_id: string }).room_id;
}

/** Answer the device-signing password prompt if the server asks for it. */
export async function answerUiaIfAsked(
  page: Page,
  password: string,
  settled: () => Promise<unknown>,
): Promise<void> {
  // Scoped by its own copy, not just the element: the confirmation gate is the same
  // component and may still be detaching when this is called, which would either match
  // the wrong dialog (and time out filling a text input as a password) or trip strict
  // mode with two of them on screen.
  const uia = page.locator('trn-alert-dialog', {
    hasText: 'Confirm your password',
  });
  const outcome = await Promise.race([
    uia
      .waitFor({ state: 'visible', timeout: 30_000 })
      .then(() => 'uia')
      .catch(() => null),
    settled()
      .then(() => 'done')
      .catch(() => null),
  ]);
  if (outcome === 'uia') {
    await uia.locator('input[type="password"]').fill(password);
    await uia.getByRole('button', { name: 'Confirm' }).click();
  }
}

/**
 * Wait until this device has recorded which prompt the Account needs, which Trust writes
 * when the encryption status arrives. A phone holds a card that arrives after the page is
 * on screen until the next page switch, so a journey that wants the prompt after opening a
 * room waits for this first: the switch then shows it, instead of racing the status.
 */
export async function expectForecastStored(
  page: Page,
  kind: string,
): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate((wanted) => {
        for (let index = 0; index < localStorage.length; index += 1) {
          const key = localStorage.key(index) ?? '';
          if (
            key.includes('trinity.trust.slot-forecast') &&
            (localStorage.getItem(key) ?? '').includes(wanted)
          ) {
            return true;
          }
        }
        return false;
      }, kind),
    )
    .toBe(true);
}

/**
 * The room-list encryption card once the live status confirms it. A restart lays out the
 * stored forecast first, hidden but holding the same text.
 */
export const confirmedEncryptionCard = (page: Page) =>
  page.locator('[data-testid="encryption-card"]:not([data-forecast])');

/**
 * Dismiss a fresh account's "Encryption isn’t set up" card, which heads the room-list column
 * once the encryption status arrives, for a journey that measures the column without it.
 */
export async function dismissEncryptionCard(page: Page): Promise<void> {
  await page
    .getByTestId('encryption-card')
    .getByRole('button', { name: 'Dismiss: Encryption isn’t set up' })
    .click({ timeout: 30_000 });
  await expect(page.getByTestId('encryption-card')).toHaveCount(0);
}

/** First-device setup through the app; returns the recovery key it showed once. */
export async function setUpEncryption(
  page: Page,
  password: string,
): Promise<string> {
  await page.goto('/encryption/setup', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Set up encryption' }).click();
  const key = page.getByTestId('recovery-key');
  await answerUiaIfAsked(page, password, () =>
    key.waitFor({ state: 'visible', timeout: 30_000 }),
  );
  await key.waitFor({ state: 'visible', timeout: 60_000 });
  const shown = (await key.innerText()).trim();
  await page
    .getByRole('checkbox', { name: /I’ve saved my recovery key/ })
    .click();
  await page.getByRole('button', { name: 'Continue to Trinity' }).click();
  await waitForRooms(page);
  return shown;
}

// Opening a room by name already has one helper; the trust journeys reuse it.
export { openRoom } from './room-settings-journey.mts';
