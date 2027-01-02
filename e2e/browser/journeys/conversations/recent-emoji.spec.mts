import {
  testResourceId,
  test,
  expect,
  type APIRequestContext,
  type Locator,
  type Page,
} from '../../../fixtures.mts';
import {
  login,
  homeserverSession,
  type HomeserverSession,
} from '../../../support/app.mts';
import { registerUser } from '../../../support/account.mts';
import { openNamedRoom as openRoom } from '../../../support/message-composer.mts';
import { solidPng } from '../../support/png.mts';
import { createRoom } from '../../support/space-journey.mts';

// Recent emoji sync through MSC4356 `m.recent_emoji` account data: a pick, of a standard or a
// custom emoji, is saved to the account, and after a reload the picker starts with it. The
// skin tone is this device's own.
const session = homeserverSession();

async function seedRoom(
  request: APIRequestContext,
  hs: string,
  runId: string,
): Promise<{
  user: HomeserverSession;
  userId: string;
  roomName: string;
  headers: { Authorization: string };
}> {
  const username = `recent-emoji-${runId}`;
  const password = `${username}-pass`;
  const roomName = `Recent emoji E2E ${runId}`;
  await registerUser(request, username, password);
  const { access_token, user_id } = await request
    .post(`${hs}/_matrix/client/v3/login`, {
      data: {
        type: 'm.login.password',
        identifier: { type: 'm.id.user', user: username },
        password,
      },
    })
    .then((response) => response.json());
  const headers = { Authorization: `Bearer ${access_token}` };
  await createRoom(request, hs, { accessToken: access_token }, roomName);
  return {
    user: { available: true, hs, user: username, pass: password },
    userId: user_id as string,
    roomName,
    headers,
  };
}

/** Puts a custom emoji in the account's own pack and returns its address. */
async function addOwnEmoji(
  request: APIRequestContext,
  hs: string,
  userId: string,
  headers: { Authorization: string },
  shortcode: string,
): Promise<string> {
  const uploaded = await request.post(
    `${hs}/_matrix/media/v3/upload?filename=${shortcode}.png`,
    {
      headers: { ...headers, 'Content-Type': 'image/png' },
      data: solidPng(32, 32, [230, 120, 30]),
    },
  );
  expect(uploaded.ok()).toBe(true);
  const { content_uri: url } = (await uploaded.json()) as {
    content_uri: string;
  };
  const saved = await request.put(
    `${hs}/_matrix/client/v3/user/${encodeURIComponent(userId)}/account_data/m.image_pack`,
    {
      headers,
      data: { images: { [shortcode]: { url, usage: ['emoticon'] } } },
    },
  );
  expect(saved.ok()).toBe(true);
  return url;
}

async function openPicker(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'Emoji, GIFs and stickers' }).click();
  const picker = page.getByTestId('emoji-picker');
  await expect(picker.getByTestId('picker-grid')).toBeVisible({
    timeout: 20_000,
  });
  return picker;
}

const emojiIn = (picker: Locator, group: string, name?: string) =>
  picker
    .getByRole('group', { name: group, exact: true })
    .getByRole('button', { name, exact: true });

test.describe('Recent emoji', () => {
  test.skip(!session.available, 'needs a Synapse homeserver');

  test('picks are saved to the account and come first after a reload', async ({
    page,
    request,
  }) => {
    const hs = session.hs as string;
    const { user, userId, roomName, headers } = await seedRoom(
      request,
      hs,
      `${testResourceId('run')}e`,
    );
    const fox = await addOwnEmoji(request, hs, userId, headers, 'fox');
    await login(page, user);
    await openRoom(page, roomName);
    const composer = page.getByTestId('composer-input');
    const savedEmoji = async () => {
      const response = await request.get(
        `${hs}/_matrix/client/v3/user/${encodeURIComponent(userId)}/account_data/m.recent_emoji`,
        { headers },
      );
      return response.ok() ? await response.json() : null;
    };

    let picker = await openPicker(page);
    await picker.getByRole('searchbox').fill('rocket');
    await emojiIn(picker, 'Search results', 'rocket').click();
    await expect(composer).toHaveValue(/🚀/);
    await expect
      .poll(savedEmoji, { timeout: 15_000 })
      .toEqual({ recent_emoji: [{ emoji: '🚀', total: 1 }] });

    picker = await openPicker(page);
    await emojiIn(picker, 'Your emoji', ':fox:').click();
    await expect(composer).toHaveValue(/:fox:/);
    await expect.poll(savedEmoji, { timeout: 15_000 }).toEqual({
      recent_emoji: [
        { emoji: fox, total: 1 },
        { emoji: '🚀', total: 1 },
      ],
    });

    await page.reload();
    await openRoom(page, roomName);
    picker = await openPicker(page);

    const recent = emojiIn(picker, 'Frequently Used');
    await expect(recent).toHaveCount(2);
    await expect(recent.first()).toHaveAccessibleName(':fox:');
    await expect(recent.first().locator('img')).toHaveAttribute(
      'src',
      /^blob:/,
    );
    await expect(recent.last()).toHaveAccessibleName('rocket');
    await expect(recent.last()).toHaveText('🚀');
  });

  test('keeps the chosen skin tone over a reload', async ({
    page,
    request,
  }) => {
    const { user, roomName } = await seedRoom(
      request,
      session.hs as string,
      `${testResourceId('run')}t`,
    );
    await login(page, user);
    await openRoom(page, roomName);

    let picker = await openPicker(page);
    await picker.getByRole('button', { name: 'Skin tone: Default' }).click();
    await picker
      .getByRole('menu', { name: 'Skin tone' })
      .getByRole('menuitemradio', { name: 'Medium', exact: true })
      .click();
    await expect(
      picker.getByRole('button', { name: 'Skin tone: Medium', exact: true }),
    ).toBeVisible();

    await page.reload();
    await openRoom(page, roomName);
    picker = await openPicker(page);

    await expect(
      picker.getByRole('button', { name: 'Skin tone: Medium', exact: true }),
    ).toBeVisible();
    await picker.getByRole('searchbox').fill('thumbs up');
    await emojiIn(picker, 'Search results', 'thumbs up').click();
    await expect(page.getByTestId('composer-input')).toHaveValue('👍🏽');
  });
});
