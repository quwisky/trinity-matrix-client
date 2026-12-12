import { testResourceId, test, expect, type Page } from '../../../fixtures.mts';
import { homeserverSession, settleSignIn } from '../../../support/app.mts';
import { registerUser } from '../../../support/account.mts';
import { openSettingsSection } from '../../../support/journeys/navigation.mts';

// A language switch applies in place: no reload, no navigation. The development build ships
// the generated pseudo-locale beside English, which is what makes both controls appear.
// Needs a homeserver (Docker); self-skips.
const session = homeserverSession();

/** `en-XA`'s endonym, as `apps/trinity/src/environments/environment.ts` lists it. */
const PSEUDO = '[Ƥşḗḗŭŭḓǿǿ]';
const BRACKETED = /^\s*\[.*\]\s*$/;
/**
 * Visible text on the sign-in page that stays unbracketed in `en-XA`: the app name. The
 * homeserver field holds its value, not text, and no server has been asked anything yet.
 * The shell's notices around the page are not part of it and are converted with the shell.
 */
const UNTRANSLATED = ['Trinity'];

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
    await expect(loginSelect).toHaveAccessibleName(BRACKETED);
    await expect(loginSelect).toHaveText(PSEUDO);
    const submit = page.locator('button.login-card__submit');
    await expect(submit).toHaveAccessibleName(BRACKETED);
    // Accented letters do not match, so only text left in English does.
    await expect(
      page
        .getByRole('main')
        .getByText(/[A-Za-z]{4,}/)
        .filter({ visible: true }),
    ).toHaveText(UNTRANSLATED);
    await unchanged();

    // Signs in still in `en-XA`, by element ids: the shared helper finds the form by its
    // English names, and the choice made here must survive the sign-in.
    await page.locator('#homeserver').fill(session.hs as string);
    await submit.click();
    await page.locator('#username').fill(user);
    await page.locator('#password').fill(pass);
    await expect(submit).toHaveAccessibleName(BRACKETED);
    await submit.click();
    await settleSignIn(page);

    await openSettingsSection(page, 'appearance', BRACKETED);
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
    await settingsUnchanged();
    await page.reload();
    await openSettingsSection(page, 'appearance', BRACKETED);
    await expect(page.locator('html')).toHaveAttribute('lang', 'en-XA');
    await expect(page.locator('#appearance-language-heading')).toHaveText(
      BRACKETED,
    );
  });
});
