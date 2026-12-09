import { testResourceId, test, expect, type Page } from '../../../fixtures.mts';
import { login, homeserverSession } from '../../../support/app.mts';
import { registerUser } from '../../../support/account.mts';
import { openSettingsSection } from '../../../support/journeys/navigation.mts';

// A language switch applies in place: no reload, no navigation. The development build ships
// the generated pseudo-locale beside English, which is what makes both controls appear.
// Needs a homeserver (Docker); self-skips.
const session = homeserverSession();

/** `en-XA`'s endonym, as `apps/trinity/src/environments/environment.ts` lists it. */
const PSEUDO = '[Ƥşḗḗŭŭḓǿǿ]';
const BRACKETED = /^\s*\[.*\]\s*$/;

async function choose(page: Page, select: string, option: string) {
  await page.getByTestId(select).getByRole('combobox').click();
  await page.getByRole('option', { name: option, exact: true }).click();
}

/** Marks the current document, so a later check can prove it was not replaced. */
async function markDocument(page: Page): Promise<() => Promise<void>> {
  const url = page.url();
  await page.evaluate(() => {
    (window as { languageSwitchMarker?: boolean }).languageSwitchMarker = true;
  });
  return async () => {
    expect(
      await page.evaluate(
        () =>
          (window as { languageSwitchMarker?: boolean }).languageSwitchMarker,
      ),
    ).toBe(true);
    expect(page.url()).toBe(url);
  };
}

test.describe('Language switch', () => {
  test.skip(!session.available, 'needs a homeserver (Docker)');

  test('applies without a reload on the sign-in screen and in Settings', async ({
    page,
    request,
  }) => {
    const user = `lang-${testResourceId('run')}`;
    const pass = `${user}-pass`;
    await registerUser(request, user, pass);

    await page.goto('/login');
    const loginSelect = page
      .getByTestId('login-language-select')
      .getByRole('combobox');
    await expect(loginSelect).toBeVisible();
    const unchanged = await markDocument(page);
    await choose(page, 'login-language-select', PSEUDO);
    // The sign-in form is not translated yet; the picker's own label is.
    await expect(loginSelect).toHaveAccessibleName(BRACKETED);
    await expect(loginSelect).toHaveText(PSEUDO);
    await unchanged();

    await login(page, { ...session, user, pass });
    await openSettingsSection(page, 'appearance');
    const settingsSelect = page
      .getByTestId('language-select')
      .getByRole('combobox');
    await expect(settingsSelect).toHaveText(PSEUDO);

    const label = page.locator('#appearance-language-heading');
    await expect(label).toHaveText(BRACKETED);
    const settingsUnchanged = await markDocument(page);
    await choose(page, 'language-select', 'English');
    await expect(label).toHaveText('Language');
    await settingsUnchanged();

    await choose(page, 'language-select', PSEUDO);
    await expect(label).toHaveText(BRACKETED);
    await page.reload();
    await openSettingsSection(page, 'appearance');
    await expect(page.locator('html')).toHaveAttribute('lang', 'en-XA');
    await expect(page.locator('#appearance-language-heading')).toHaveText(
      BRACKETED,
    );
  });
});
