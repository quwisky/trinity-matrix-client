import { existsSync, lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { ElectronApplication } from '@playwright/test';
import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from './fixtures.mts';
import {
  homeserverSession,
  login,
  waitForRooms,
  waitForSent,
} from '../support/app.mts';
import { passwordLogin, registerUser } from '../support/account.mts';
import {
  openNamedRoom,
  sendComposerLines,
} from '../support/message-composer.mts';
import {
  createElectronProfile,
  launchApp,
  launchAppMovingData,
  startCopyThatQuits,
} from './support/launch.mts';

// The data folder's move to the name Trinity Chat, against the launched shell. An unpackaged
// run moves nothing by itself, so launchAppMovingData sets TRINITY_E2E_MOVE_DATA. Windows and
// macOS lock differently; electron/src/data-folder.spec.ts covers their order of steps.
const session = homeserverSession();
const shellVersion = (
  JSON.parse(
    readFileSync(
      new URL('../../electron/package.json', import.meta.url),
      'utf8',
    ),
  ) as { version: string }
).version;
const [OLD_FOLDER, NEW_FOLDER] = shellVersion.includes('-next.')
  ? ['Trinity Next', 'Trinity Chat Next']
  : ['Trinity', 'Trinity Chat'];

test.skip(
  process.platform !== 'linux',
  'only Linux lets a test choose where the app keeps its data',
);

function hasData(configHome: string, folder: string): boolean {
  return ['Local Storage', 'IndexedDB', 'trinity-secure-store.json'].some(
    (entry) => existsSync(path.join(configHome, folder, entry)),
  );
}

function isLocked(configHome: string): boolean {
  return [OLD_FOLDER, NEW_FOLDER].some((folder) =>
    // A dangling link, which existsSync would report as missing.
    lstatSync(path.join(configHome, folder, 'SingletonLock'), {
      throwIfNoEntry: false,
    }),
  );
}

/** Run the app on the old folder until its window has loaded, so the folder holds data. */
async function launchOnOldFolder(
  configHome: string,
): Promise<ElectronApplication> {
  const app = await launchApp(path.join(configHome, OLD_FOLDER));
  const page = await app.firstWindow();
  await expect(page.getByLabel('Homeserver', { exact: true })).toBeVisible();
  await expect.poll(() => hasData(configHome, OLD_FOLDER)).toBe(true);
  return app;
}

async function countSecondStarts(
  app: ElectronApplication,
): Promise<() => Promise<number>> {
  await app.evaluate(({ app: electronApp }) => {
    const counter = globalThis as { secondStarts?: number };
    counter.secondStarts = 0;
    electronApp.on('second-instance', () => {
      counter.secondStarts = (counter.secondStarts ?? 0) + 1;
    });
  });
  return () =>
    app.evaluate(
      () => (globalThis as { secondStarts?: number }).secondStarts ?? 0,
    );
}

async function createEncryptedRoom(
  request: APIRequestContext,
  homeserver: string,
  accessToken: string,
  name: string,
): Promise<void> {
  const created = await request.post(
    `${homeserver}/_matrix/client/v3/createRoom`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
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
    },
  );
  expect(created.ok()).toBe(true);
}

async function expectReadableMessage(
  page: Page,
  roomName: string,
  body: string,
): Promise<void> {
  await openNamedRoom(page, roomName);
  await expect(page.locator('.msg__text', { hasText: body })).toBeVisible({
    timeout: 30_000,
  });
}

test('keeps the sign-in and an encrypted message, and still starts only once', async ({
  request,
  matrixResources,
}) => {
  test.skip(!session.available, 'needs a homeserver (Docker)');
  const homeserver = session.hs as string;
  const username = matrixResources.userLocalpart('data-move');
  const password = `${username}-pass`;
  await registerUser(request, username, password);
  const api = await passwordLogin(request, homeserver, username, password);
  const roomName = matrixResources.roomName('data move');
  await createEncryptedRoom(request, homeserver, api.accessToken, roomName);
  const body = `sent before the move ${matrixResources.namespace.role('message')}`;

  const configHome = createElectronProfile();
  let app = await launchApp(path.join(configHome, OLD_FOLDER));
  try {
    const page = await app.firstWindow();
    await login(
      page,
      { ...session, user: username, pass: password },
      async (target, route) => {
        await target.goto(new URL(route, 'trinity://app/').href, {
          waitUntil: 'domcontentloaded',
        });
      },
    );
    const account = new URL(page.url()).searchParams.get('account');
    await openNamedRoom(page, roomName);
    await sendComposerLines(page, [body]);
    await waitForSent(page.locator('.scroll .msg', { hasText: body }));
    await app.close();

    app = await launchAppMovingData(configHome);
    const moved = await app.firstWindow();
    await waitForRooms(moved);
    expect(new URL(moved.url()).searchParams.get('account')).toBe(account);
    await expectReadableMessage(moved, roomName, body);
    expect(hasData(configHome, NEW_FOLDER)).toBe(true);
    expect(existsSync(path.join(configHome, OLD_FOLDER))).toBe(false);

    const secondStarts = await countSecondStarts(app);
    expect(await startCopyThatQuits(configHome)).toBe(0);
    await expect.poll(secondStarts).toBe(1);
    expect(isLocked(configHome)).toBe(true);
    await app.close();
    expect(isLocked(configHome)).toBe(false);

    app = await launchAppMovingData(configHome);
    const restarted = await app.firstWindow();
    await waitForRooms(restarted);
    expect(new URL(restarted.url()).searchParams.get('account')).toBe(account);
    await expectReadableMessage(restarted, roomName, body);
  } finally {
    await app.close();
  }
});

test('opens one app with the data when a second start comes during the first', async () => {
  const configHome = createElectronProfile();
  const before = await launchOnOldFolder(configHome);
  await before.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].webContents.executeJavaScript(
      `localStorage.setItem('data-move-marker', 'kept')`,
    ),
  );
  await before.close();

  // Not at the very same moment: Electron itself then sometimes gives both starts the lock.
  const secondStart = expect
    .poll(() => isLocked(configHome), { intervals: [5] })
    .toBe(true)
    .then(() => startCopyThatQuits(configHome));
  const app = await launchAppMovingData(configHome);
  try {
    expect(await secondStart).toBe(0);
    const page = await app.firstWindow();
    await expect(page.getByLabel('Homeserver', { exact: true })).toBeVisible();
    expect(
      await page.evaluate(() => localStorage.getItem('data-move-marker')),
    ).toBe('kept');
    expect(hasData(configHome, NEW_FOLDER)).toBe(true);
    // The start that quit may have made the old folder again, without accounts or keys.
    expect(hasData(configHome, OLD_FOLDER)).toBe(false);
  } finally {
    await app.close();
  }
});

test('quits and moves nothing while a copy runs on the old folder', async () => {
  const configHome = createElectronProfile();
  const app = await launchOnOldFolder(configHome);
  try {
    const secondStarts = await countSecondStarts(app);
    expect(await startCopyThatQuits(configHome)).toBe(0);
    await expect.poll(secondStarts).toBe(1);
    expect(hasData(configHome, OLD_FOLDER)).toBe(true);
    expect(existsSync(path.join(configHome, NEW_FOLDER))).toBe(false);
  } finally {
    await app.close();
  }
});
