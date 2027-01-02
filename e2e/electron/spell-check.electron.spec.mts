import { readdirSync } from 'node:fs';
import path from 'node:path';
import type { ElectronApplication } from '@playwright/test';
import { expect, test } from './fixtures.mts';
import { createElectronProfile, launchApp } from './support/launch.mts';

const spellCheck = (app: ElectronApplication) =>
  app.evaluate(({ Menu, session }) => ({
    ticked:
      Menu.getApplicationMenu()?.getMenuItemById('check-spelling')?.checked ??
      null,
    enabled: session.defaultSession.isSpellCheckerEnabled(),
    // A language is what makes Chromium download a dictionary.
    hasLanguage: session.defaultSession.getSpellCheckerLanguages().length > 0,
  }));

test('checks spelling only once it is switched on, also after a restart', async () => {
  test.skip(process.platform === 'darwin', 'macOS has its own spell checker');
  const profile = createElectronProfile();
  let app = await launchApp(profile);
  try {
    const page = await app.firstWindow();
    await page.getByRole('textbox').first().fill('helllo');
    expect(await spellCheck(app)).toEqual({
      ticked: false,
      enabled: false,
      hasLanguage: false,
    });
    expect(
      readdirSync(path.join(profile, 'Dictionaries')).filter((name) =>
        name.endsWith('.bdic'),
      ),
    ).toEqual([]);

    await app.evaluate(({ Menu }) => {
      Menu.getApplicationMenu()?.getMenuItemById('check-spelling')?.click();
    });
    const on = { ticked: true, enabled: true, hasLanguage: true };
    expect(await spellCheck(app)).toEqual(on);

    await app.close();
    app = await launchApp(profile);
    await app.firstWindow();
    expect(await spellCheck(app)).toEqual(on);
  } finally {
    await app.close();
  }
});
