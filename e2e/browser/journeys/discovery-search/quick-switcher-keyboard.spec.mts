import { expect, test, testResourceId } from '../../../fixtures.mts';
import { homeserverSession, login } from '../../../support/app.mts';
import { passwordLogin, registerUser } from '../../../support/account.mts';
import { createRoom } from '../../support/space-journey.mts';

// The quick switcher driven by the keyboard alone: its shortcut opens it, typing filters,
// the arrows move the highlight and Enter opens the room. The other journeys open it from
// the sidebar button and pick a result with the pointer.
const session = homeserverSession();

test.describe('Quick switcher by keyboard', () => {
  test.skip(!session.available, 'needs a disposable homeserver');

  test('opens by shortcut, filters, and Enter lands in the highlighted room', async ({
    page,
    request,
  }) => {
    const hs = session.hs as string;
    const runId = testResourceId('run');
    const user = `switcher-${runId}`;
    const pass = `${user}-pass`;
    await registerUser(request, user, pass);
    const account = await passwordLogin(request, hs, user, pass);
    // Two rooms share the query word, so reaching the second takes an arrow key.
    const rooms = [`Zephyr one ${runId}`, `Zephyr two ${runId}`];
    for (const name of rooms) {
      await createRoom(request, hs, account, name);
    }
    const other = `Quartz ${runId}`;
    await createRoom(request, hs, account, other);

    await login(page, { available: true, hs, user, pass });
    for (const name of [...rooms, other]) {
      await expect(page.locator('.channel', { hasText: name })).toBeVisible({
        timeout: 30_000,
      });
    }

    await page.keyboard.press('ControlOrMeta+k');
    const input = page.getByTestId('switcher-input');
    await expect(input).toBeFocused({ timeout: 15_000 });

    await page.keyboard.type('Zephyr');
    const results = page
      .getByTestId('switcher-result')
      .filter({ hasText: runId });
    await expect(results).toHaveCount(2, { timeout: 20_000 });
    await expect(results.first()).toHaveAttribute('aria-selected', 'true');

    await page.keyboard.press('ArrowDown');
    const second = results.nth(1);
    await expect(second).toHaveAttribute('aria-selected', 'true');
    await expect(input).toHaveAttribute('aria-activedescendant', 'qs-result-1');
    // The order of two equal matches is the app's; follow whichever it put second.
    const secondText = (await second.textContent()) ?? '';
    const pickedName = rooms.find((name) => secondText.includes(name));
    expect(
      pickedName,
      'the second result is one of the seeded rooms',
    ).toBeDefined();

    await page.keyboard.press('Enter');
    await expect(input).toBeHidden();
    await expect(
      page.locator('trn-channel-sidebar .channel.channel--selected'),
    ).toContainText(pickedName as string, { timeout: 15_000 });
    await expect(page.getByTestId('composer-input')).toBeVisible({
      timeout: 15_000,
    });
  });
});
