import { expect, test, testResourceId } from '../../../fixtures.mts';
import {
  homeserverSession,
  login,
  type HomeserverSession,
} from '../../../support/app.mts';
import { registerUser } from '../../../support/account.mts';
import { openSettingsSection } from '../../../support/journeys/navigation.mts';

// The harness Synapse has no SMS provider, so it turns a phone number down before any
// text is sent. Adding a number for real needs a provider and is not covered here.
const session = homeserverSession();

test.describe('Phone numbers', () => {
  test.skip(
    !session.available || session.kind !== 'synapse',
    'checks the answer of a Synapse without an SMS provider',
  );

  test('says so when the server cannot verify phone numbers', async ({
    page,
    request,
  }) => {
    const user = `phone-${testResourceId('run')}`;
    const pass = `${user}-pass`;
    await registerUser(request, user, pass);
    await login(page, { ...session, user, pass } as HomeserverSession);
    await openSettingsSection(page, 'account');

    await page.getByRole('button', { name: 'Add phone number' }).click();
    await page.getByTestId('add-phone-input').fill('7700 900123');
    const answered = page.waitForResponse((response) =>
      response.url().endsWith('/account/3pid/msisdn/requestToken'),
    );
    await page.getByTestId('add-phone-submit').click();

    const response = await answered;
    expect(response.status()).toBe(400);
    expect(await response.json()).toMatchObject({
      errcode: 'M_THREEPID_MEDIUM_NOT_SUPPORTED',
    });

    await expect(page.getByTestId('add-phone-error')).toContainText(
      'can’t verify phone numbers, so you can’t add one here.',
      { timeout: 20_000 },
    );
  });
});
