import { testResourceId, test, expect } from '../../../fixtures.mts';
import {
  login,
  homeserverSession,
  type HomeserverSession,
} from '../../../support/app.mts';
import { registerUser } from '../../../support/account.mts';
import { openSettingsSection } from '../../../support/journeys/navigation.mts';

// Covers message key files (Settings → Security → Message keys):
// saving prompts for a passphrase and downloads a megolm `.txt`; loading that file
// with the same passphrase round-trips through TrustService.export/importRoomKeys. A fresh
// account saves an empty key set, which still exercises the file format + UI plumbing
// end-to-end. Needs a Synapse homeserver (Docker); self-skips otherwise.
const session = homeserverSession();

const PASSPHRASE = 'test-export-passphrase';

test.describe('Message key files', () => {
  test.skip(!session.available, 'needs a Synapse homeserver (Docker)');

  test('saves message keys to a file and loads them again', async ({
    page,
    request,
  }) => {
    const hs = session.hs as string;
    const runId = `${testResourceId('run')}ke`;
    const user = `keyexp-${runId}`;
    const pass = `${user}-pass`;

    await registerUser(request, user, pass);
    await login(page, { available: true, hs, user, pass } as HomeserverSession);

    await openSettingsSection(page, 'security');
    await expect(page.getByTestId('security-key-export')).toBeVisible({
      timeout: 15_000,
    });

    // Save: enter a passphrase, repeat it, and capture the downloaded file.
    await page.getByTestId('security-export-keys').click();
    const dialog = page.locator('trn-alert-dialog');
    await dialog.getByLabel('Passphrase', { exact: true }).fill(PASSPHRASE);
    await page.getByTestId('alert-confirm').click();
    await dialog.getByLabel('Repeat passphrase').fill(PASSPHRASE);
    const downloadPromise = page.waitForEvent('download');
    await page.getByTestId('alert-confirm').click();
    const inputFile = await downloadPromise.then((download) => download.path());
    await expect(
      page
        .getByLabel('Notifications alt+T')
        .getByText('Message keys saved for @'),
    ).toBeVisible({
      timeout: 20_000,
    });

    // Load the same file with the same passphrase.
    await page
      .locator('[data-testid=security-key-export] input[type=file]')
      .setInputFiles(inputFile);
    const loadDialog = page.locator('trn-alert-dialog');
    await loadDialog.locator('input').fill(PASSPHRASE);
    await page.getByTestId('alert-confirm').click();

    await expect(
      page
        .getByLabel('Notifications alt+T')
        .getByText('Message keys loaded for @'),
    ).toBeVisible({
      timeout: 20_000,
    });
  });
});
