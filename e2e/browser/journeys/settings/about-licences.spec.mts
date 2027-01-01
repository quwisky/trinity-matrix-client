import { expect, test } from '../../../fixtures.mts';
import {
  configureSettingsSuite,
  openSection,
} from '../../support/settings-journey.mts';

// Settings › About: the running build, and the licences of what Trinity ships. The journeys
// run a development build. It has the committed native licence data but not the file of the
// app's own packages (the dev server answers that path with the app shell), so the first
// journey feeds the list the file a production build writes, in its format.
const DASHES = '-'.repeat(80);
const LICENCE_FILE = `
${DASHES}
Package: rxjs
License: "Apache-2.0"

                               Apache License
                         Version 2.0, January 2004

${DASHES}
Package: @angular/core
License: "MIT"

The MIT License

Permission is hereby granted, free of charge, to any person…
`;

test.describe('Settings About', () => {
  configureSettingsSuite();

  test('shows the build, and a searchable list of third-party licences', async ({
    page,
  }) => {
    await page.route('**/3rdpartylicenses.txt', (route) =>
      route.fulfill({ contentType: 'text/plain', body: LICENCE_FILE }),
    );
    await openSection(page, 'about');

    await expect(page.getByTestId('about-version')).toHaveText(
      /^\s*Version \d/,
    );
    // The two packages of the file above, and the emoji data from the committed list.
    await expect(
      page.locator('[data-testid="licence-group"][data-group="app"]'),
    ).toContainText(/App\s+3/);
    await expect(page.getByTestId('licence-row')).toHaveCount(0);
    await expect(page.getByTestId('licences-app-missing')).toHaveCount(0);

    await page.getByTestId('about-trinity-licence').click();
    await expect(page.getByTestId('about-trinity-licence-text')).toHaveText(
      /^MIT License/,
    );

    await page.getByTestId('licences-search').fill('rxjs');
    const row = page.getByTestId('licence-row');
    await expect(row).toHaveCount(1);
    await expect(row).toContainText('Apache-2.0');
    await expect(row).toHaveAttribute('aria-expanded', 'false');

    await row.click();
    await expect(row).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByTestId('licence-text')).toContainText(
      'Apache License',
    );
    await test.info().attach('about-licences', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });

    // Escape collapses the open row first; Settings itself stays open.
    await row.press('Escape');
    await expect(row).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByTestId('about-version')).toBeVisible();
  });

  test('lists the Rust crates with their version and a source link', async ({
    page,
  }) => {
    await openSection(page, 'about');

    await expect(page.getByTestId('licences-app-missing')).toHaveText(
      /not included in this build/,
    );
    await page.getByTestId('licences-search').fill('matrix-sdk-crypto');
    await expect(
      page.getByRole('heading', { name: 'Encryption library' }),
    ).toBeVisible();
    const row = page.locator(
      '[data-testid="licence-row"][data-name="matrix-sdk-crypto"]',
    );
    await expect(row).toContainText(/matrix-sdk-crypto\s+\d+\.\d+\.\d+/);
    await expect(row).toContainText('Apache-2.0');

    await row.click();
    await expect(page.getByTestId('licence-source')).toHaveAttribute(
      'href',
      /^https:\/\/github\.com\/matrix-org\//,
    );
    await expect(page.getByTestId('licence-text')).toContainText(
      'Apache License',
    );
    await test.info().attach('about-rust-crate', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
  });

  test('says so in a build without licence data', async ({ page }) => {
    await page.route('**/assets/licences/native.json', (route) =>
      route.fulfill({ status: 404, body: '' }),
    );
    await page.route('**/3rdpartylicenses.txt', (route) =>
      route.fulfill({ status: 404, body: '' }),
    );
    await openSection(page, 'about');

    await expect(page.getByTestId('licences-absent')).toHaveText(
      /Licence information is not included in this build\./,
    );
  });

  test('settings search finds the licences part', async ({ page }) => {
    await page
      .getByRole('searchbox', { name: 'Search settings' })
      .fill('licences');
    await page
      .getByRole('button', {
        name: 'About › Third-party licences',
        exact: true,
      })
      .click();

    await expect(page.getByTestId('settings-nav-about')).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(
      page.getByRole('heading', { name: 'Third-party licences' }),
    ).toBeVisible();
  });
});
