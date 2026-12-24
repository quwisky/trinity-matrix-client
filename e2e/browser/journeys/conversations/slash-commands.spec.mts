import { testResourceId, test, expect } from '../../../fixtures.mts';
import {
  login,
  homeserverSession,
  type HomeserverSession,
} from '../../../support/app.mts';
import { registerUser } from '../../../support/account.mts';
import { openNamedRoom as openRoom } from '../../../support/message-composer.mts';
import { createRoom } from '../../support/space-journey.mts';

// Covers composer slash commands (TimelineService.send → slashCommandContent):
// /shrug and the other text art append their art, /plain sends its argument literally (no
// markdown), and a reply applies the text art but no other command.
// Needs a Synapse homeserver (Docker); self-skips otherwise.
const session = homeserverSession();

test.describe('Slash commands', () => {
  test.skip(!session.available, 'needs a Synapse homeserver (Docker)');

  test('/shrug appends the kaomoji, /plain keeps markdown literal, and a reply takes the text art', async ({
    page,
    request,
  }) => {
    const hs = session.hs as string;
    const runId = `${testResourceId('run')}sc`;
    const user = `slash-${runId}`;
    const pass = `${user}-pass`;
    const roomName = `Slash ${runId}`;

    await registerUser(request, user, pass);
    const token = await request
      .post(`${hs}/_matrix/client/v3/login`, {
        data: {
          type: 'm.login.password',
          identifier: { type: 'm.id.user', user },
          password: pass,
        },
      })
      .then((r) => r.json())
      .then((j) => j.access_token as string);
    await createRoom(request, hs, { accessToken: token }, roomName);

    await login(page, { available: true, hs, user, pass } as HomeserverSession);
    await openRoom(page, roomName);
    const composer = page.getByTestId('composer-input');
    const sendDraft = async () => {
      await expect(page.getByTestId('composer-send')).toBeEnabled({
        timeout: 20_000,
      });
      await composer.press('Enter');
    };

    // /shrug appends the kaomoji.
    await composer.fill('/shrug oh well');
    await sendDraft();
    await expect(
      page.locator('.msg__text', { hasText: 'oh well ¯\\_(ツ)_/¯' }),
    ).toBeVisible({ timeout: 20_000 });

    // /plain sends its argument literally — the `**` are not rendered as bold.
    await composer.fill('/plain **not bold**');
    await sendDraft();
    await expect(
      page.locator('.msg__text', { hasText: '**not bold**' }),
    ).toBeVisible({ timeout: 20_000 });

    await composer.fill('/tableflip enough');
    await sendDraft();
    const flipped = page.locator('.msg', {
      has: page.locator('.msg__text', { hasText: 'enough (╯°□°）╯︵ ┻━┻' }),
    });
    await expect(flipped).toBeVisible({ timeout: 20_000 });

    // A reply applies the text art and offers only those commands. Its message has
    // formatting, so the reply is rich: the shrug's `\_` and `_` must stay literal there.
    await expect(async () => {
      await flipped.hover();
      await flipped.getByRole('button', { name: 'Reply', exact: true }).click({
        timeout: 2_000,
      });
    }).toPass({ timeout: 20_000 });
    await expect(page.locator('.composer__banner')).toContainText(
      'Replying to',
    );
    await composer.fill('/');
    const replyMenu = page.getByTestId('slash-autocomplete');
    // The four text-art commands and the two that act on the room.
    await expect(replyMenu.getByRole('option')).toHaveCount(6);
    await composer.fill('/shrug **calm** down');
    await sendDraft();
    await expect(
      page.locator('.msg__text', { hasText: 'calm down ¯\\_(ツ)_/¯' }),
    ).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('.composer__banner')).toBeHidden();

    // The autocomplete: a bare `/` offers every command, typing narrows it, and Enter
    // completes the name instead of sending — the message only goes once the argument is
    // there. Driven by the keyboard because that is the path the menu exists to serve.
    const menu = page.getByTestId('slash-autocomplete');
    await composer.fill('/');
    await expect(menu).toBeVisible();
    const all = await menu.getByRole('option').count();
    expect(all).toBeGreaterThan(1);

    await composer.fill('/m');
    await expect(menu.getByRole('option')).toHaveCount(3);
    await composer.fill('/me');
    await expect(menu.getByRole('option')).toHaveCount(1);
    await expect(menu.getByRole('option').first()).toContainText('/me');

    await composer.press('Enter');
    await expect(menu).toBeHidden();
    await expect(composer).toHaveValue('/me ');

    await composer.pressSequentially('waves');
    await sendDraft();
    // An emote renders as ordinary message text, so what this proves is that the completed
    // command sent at all — and sent as `/me waves`, not as the literal string.
    await expect(
      page.locator('.msg__text', { hasText: 'waves' }).first(),
    ).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('.msg__text', { hasText: '/me' })).toHaveCount(0);
  });
});
