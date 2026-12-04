import { expect, test, testResourceId } from '../../../fixtures.mts';
import { homeserverSession, login } from '../../../support/app.mts';
import { passwordLogin, registerUser } from '../../../support/account.mts';

// The rail's "Create a space" button, end to end. The other space journeys create their
// spaces through the API; only space-contents creates one in the app, as a nested space
// from Space settings.
const session = homeserverSession();

test.describe('Creating a space', () => {
  test.skip(!session.available, 'needs a disposable homeserver');

  test('creates a space from the rail and selects it', async ({
    page,
    request,
  }) => {
    const hs = session.hs as string;
    const runId = testResourceId('run');
    const user = `mkspace-${runId}`;
    const pass = `${user}-pass`;
    const spaceName = `Guild ${runId}`;
    await registerUser(request, user, pass);
    const account = await passwordLogin(request, hs, user, pass);

    await login(page, { available: true, hs, user, pass });
    await expect(page.getByTestId('rail-recent')).toHaveAttribute(
      'aria-current',
      'true',
      { timeout: 20_000 },
    );

    await page.getByRole('button', { name: 'Create a space' }).click();
    const prompt = page.locator('trn-alert-dialog', {
      hasText: 'Create a space',
    });
    await prompt.getByPlaceholder('Space name').fill(spaceName);
    const created = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        response.url().endsWith('/createRoom') &&
        response.ok(),
    );
    await prompt.getByRole('button', { name: 'Create', exact: true }).click();
    const spaceId = ((await (await created).json()) as { room_id: string })
      .room_id;

    const pill = page
      .locator('trn-server-rail')
      .getByRole('button', { name: spaceName, exact: true });
    await expect(pill).toHaveAttribute('aria-current', 'true', {
      timeout: 30_000,
    });
    await expect(page.getByTestId('rail-recent')).not.toHaveAttribute(
      'aria-current',
      'true',
    );

    const state = async (type: string): Promise<Record<string, unknown>> => {
      const response = await request.get(
        `${hs}/_matrix/client/v3/rooms/${encodeURIComponent(spaceId)}/state/${type}`,
        { headers: { Authorization: `Bearer ${account.accessToken}` } },
      );
      expect(response.ok()).toBe(true);
      return response.json();
    };
    expect(await state('m.room.create')).toMatchObject({ type: 'm.space' });
    expect(await state('m.room.name')).toMatchObject({ name: spaceName });
  });
});
