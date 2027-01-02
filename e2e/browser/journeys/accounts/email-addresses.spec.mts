import {
  expect,
  test,
  testResourceId,
  type APIRequestContext,
  type Locator,
  type Page,
} from '../../../fixtures.mts';
import {
  homeserverSession,
  login,
  type HomeserverSession,
} from '../../../support/app.mts';
import { passwordLogin, registerUser } from '../../../support/account.mts';
import { openSettingsSection } from '../../../support/journeys/navigation.mts';
import { latestLink } from '../../../support/mailbox.mts';
import { settleSurface } from '../../../support/surface-settle.mts';
import {
  cardOverflow,
  sidewaysScroll,
  textOverrun,
} from '../../support/settings-layout.mts';

// Adding and removing an email address from Settings › Account. Synapse mails the
// validation link to the harness Mailpit; the spec opens it the way a mail client would.
// Synapse asks for the password before it checks the link, so an early Continue goes
// through the password step and then reports the link unopened; the next Continue
// reuses that accepted session and adds the address without asking again.
const session = homeserverSession();

interface Account {
  readonly user: string;
  readonly pass: string;
  readonly address: string;
}

async function signedInAccount(
  page: Page,
  request: APIRequestContext,
  label: string,
): Promise<Account> {
  const user = `${label}-${testResourceId('run')}`;
  const pass = `${user}-pass`;
  await registerUser(request, user, pass);
  await login(page, { ...session, user, pass } as HomeserverSession);
  await openSettingsSection(page, 'account');
  return { user, pass, address: `${user}@example.test` };
}

/** The address's row on the page, which opens its sheet. */
const addressRow = (page: Page, address: string): Locator =>
  page.getByRole('button', { name: address });

const addressSheet = (page: Page, address: string): Locator =>
  page.getByRole('dialog', { name: address, exact: true });

const removeQuestion = (page: Page, address: string): Locator =>
  page.locator('trn-alert-dialog', { hasText: `Remove ${address}?` });

async function sendLink(page: Page, address: string): Promise<void> {
  await page.getByRole('button', { name: 'Add email address' }).click();
  await page.getByTestId('add-email-input').fill(address);
  await page.getByTestId('add-email-submit').click();
  await expect(page.getByTestId('add-email-sent')).toContainText(address, {
    timeout: 20_000,
  });
}

async function continueWithPassword(page: Page, pass: string): Promise<void> {
  await page.getByTestId('add-email-continue').click();
  await expect(page.getByTestId('add-email-password')).toBeFocused({
    timeout: 20_000,
  });
  await page.getByTestId('add-email-password').fill(pass);
  await page.getByTestId('add-email-password-submit').click();
}

async function openLink(
  request: APIRequestContext,
  address: string,
): Promise<void> {
  const res = await request.get(
    await latestLink(request, address, session.hs as string),
  );
  expect(res.ok(), await res.text()).toBe(true);
}

async function addEmail(
  page: Page,
  request: APIRequestContext,
  account: Account,
): Promise<void> {
  await sendLink(page, account.address);
  await openLink(request, account.address);
  await continueWithPassword(page, account.pass);
  await expect(addressRow(page, account.address)).toBeVisible({
    timeout: 20_000,
  });
}

test.describe('Email addresses', () => {
  test.skip(
    !session.available || (session.unavailable ?? []).includes('mail'),
    'needs a homeserver that sends email, with the harness Mailpit (Synapse on Docker, or native with mailpit on PATH)',
  );

  test('adds an email after opening the link', async ({ page, request }) => {
    const account = await signedInAccount(page, request, 'email-add');

    await sendLink(page, account.address);
    await continueWithPassword(page, account.pass);
    await expect(page.getByTestId('add-email-not-verified')).toHaveText(
      'That link hasn’t been opened yet.',
      { timeout: 20_000 },
    );

    await openLink(request, account.address);
    await page.getByTestId('add-email-continue').click();
    await expect(addressRow(page, account.address)).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByTestId('add-email-password')).toHaveCount(0);
    await expect(
      page
        .getByLabel('Notifications alt+T')
        .getByText(`${account.address} was added.`),
    ).toBeVisible();
  });

  test('removes an email', async ({ page, request }) => {
    const account = await signedInAccount(page, request, 'email-remove');
    await addEmail(page, request, account);

    await addressRow(page, account.address).click();
    await page.getByTestId('address-remove').click();
    await page.getByTestId('alert-confirm').click();
    await expect(addressRow(page, account.address)).toHaveCount(0, {
      timeout: 20_000,
    });
    await expect(
      page.getByRole('heading', { name: 'Account', level: 1 }),
    ).toBeFocused();

    const hs = session.hs as string;
    const { accessToken } = await passwordLogin(
      request,
      hs,
      account.user,
      account.pass,
    );
    const res = await request.get(`${hs}/_matrix/client/v3/account/3pid`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    const { threepids } = (await res.json()) as {
      threepids: { address: string }[];
    };
    expect(threepids.map((threepid) => threepid.address)).not.toContain(
      account.address,
    );
  });

  test("Escape in an address's sheet closes only the sheet", async ({
    page,
    request,
  }) => {
    const account = await signedInAccount(page, request, 'email-escape');
    await addEmail(page, request, account);
    const row = addressRow(page, account.address);
    const sheet = addressSheet(page, account.address);

    await row.press('Enter');
    await expect(sheet).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
    await expect(page.getByTestId('settings-dialog')).toBeVisible();
    await expect(row).toBeFocused();

    // The question asked from the sheet gives focus back to the row as well.
    await row.press('Enter');
    await sheet.getByTestId('address-remove').press('Enter');
    const question = removeQuestion(page, account.address);
    await expect(question).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(question).toHaveCount(0);
    await expect(page.getByTestId('settings-dialog')).toBeVisible();
    await expect(row).toBeFocused();
  });

  test('a long address wraps at 320 px and the largest text', async ({
    page,
    request,
  }) => {
    const account = await signedInAccount(page, request, 'email-wrap');
    // No dot or hyphen, where a browser could break the line by itself.
    const localPart = account.user
      .replaceAll('-', '')
      .padEnd(60, 'x')
      .slice(0, 60);
    const address = `${localPart}@example.test`;
    await addEmail(page, request, { ...account, address });

    await page.setViewportSize({ width: 320, height: 568 });
    // The page, not the web dialog: what a phone app shows.
    await page.goto('/settings/account');
    const row = addressRow(page, address);
    // The app sets its own text size while it starts.
    await expect(row).toBeVisible({ timeout: 30_000 });
    // The most that the device's text size and the app's own reach together.
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '250%';
    });
    await expect(page.locator('html')).toHaveCSS('font-size', '40px');

    const pane = page.getByTestId('settings-detail');
    await settleSurface(row);
    expect(await sidewaysScroll(pane)).toBeLessThanOrEqual(1);
    expect(await cardOverflow(pane)).toBeLessThanOrEqual(1);
    expect(await textOverrun(row, pane)).toBeLessThan(1);

    await row.click();
    const sheet = addressSheet(page, address);
    const remove = sheet.getByTestId('address-remove');
    await settleSurface(remove);
    const title = sheet.getByRole('heading', { name: address });
    await expect(title).toBeInViewport();
    expect(await sidewaysScroll(sheet)).toBeLessThanOrEqual(1);
    expect(await cardOverflow(sheet)).toBeLessThanOrEqual(1);
    expect(
      await textOverrun(title, sheet.getByTestId('dialog-surface')),
    ).toBeLessThan(1);

    await remove.click();
    const question = removeQuestion(page, address);
    const confirm = question.getByTestId('alert-confirm');
    await settleSurface(confirm);
    expect(await sidewaysScroll(question)).toBeLessThanOrEqual(1);
    expect(
      await textOverrun(
        question.getByText(address),
        question.getByTestId('dialog-surface'),
      ),
    ).toBeLessThan(1);
    await confirm.scrollIntoViewIfNeeded();
    await expect(confirm).toBeInViewport({ ratio: 1 });
  });
});
