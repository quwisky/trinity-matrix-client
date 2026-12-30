import {
  devices,
  expect,
  test,
  testResourceId,
  type Page,
} from '../../../fixtures.mts';
import {
  deviceKeysPublished,
  homeserverSession,
  login,
  waitForRooms,
} from '../../../support/app.mts';
import { openNamedRoom } from '../../../support/message-composer.mts';
import { freshAccount } from '../../support/encryption-journey.mts';
import {
  addAccountViaUi,
  expectWorkspaceAccount,
} from '../../support/multi-account-journey.mts';
import {
  apiSession,
  isSuspended,
  openServerAdmin,
  registerServerAdmin,
  reportMessage,
  reportPath,
  reportedEventType,
  seedReportedMessage,
  signInWithServerAdminOn,
} from '../../support/server-admin.mts';
import { createRoom, membership } from '../../support/space-journey.mts';

const session = homeserverSession();

const heading = (page: Page) => page.getByRole('heading', { level: 1 });
const reportRow = (page: Page, reason: string) =>
  page.getByTestId('server-admin-report').filter({ hasText: reason });
const suspendedSwitch = (page: Page) =>
  page.getByRole('switch', { name: 'Suspended' });

test.describe('Server administration area', () => {
  test.skip(!session.available, 'needs a homeserver');

  test('opens from Settings and closes to the room beneath it', async ({
    page,
    request,
  }) => {
    const admin = await registerServerAdmin(request, 'close');
    const api = await apiSession(request, admin);
    const roomName = `Beneath ${testResourceId('run')}`;
    await createRoom(request, session.hs!, api, roomName);
    await signInWithServerAdminOn(page, admin);
    await openNamedRoom(page, roomName);
    const roomUrl = page.url();

    await openServerAdmin(page, api.userId);
    await expect(heading(page)).toHaveText('Reports');

    await page.getByTestId('server-admin-close').click();
    await expect(page).toHaveURL(roomUrl);
    await expect(page.getByTestId('composer-input')).toBeVisible();
    await expect(page.getByTestId('settings-dialog')).toBeHidden();
  });

  test('acts as the account it was opened for and leaves the active one alone', async ({
    page,
    request,
  }) => {
    const admin = await registerServerAdmin(request, 'second');
    const { userId: adminId } = await apiSession(request, admin);
    const active = await freshAccount(request, session.hs!, 'active');
    await signInWithServerAdminOn(page, admin);
    await addAccountViaUi(page, active.hs, active.user, active.pass);
    await expectWorkspaceAccount(page, active.user);

    await openServerAdmin(page, adminId);
    await expect(heading(page)).toHaveText('Reports');
    await expect(page.getByTestId('server-admin-account')).toContainText(
      adminId,
    );

    // Close would return to an address that names the active account; this one names none.
    await page.goto('/rooms');
    await waitForRooms(page);
    await expectWorkspaceAccount(page, active.user);
  });
});

test.describe('Reports on a server without report lists', () => {
  test.skip(!session.available, 'needs a homeserver');
  test.skip(session.kind === 'synapse', 'Synapse lists reports');

  test('says that the server does not offer them', async ({
    page,
    request,
  }) => {
    const admin = await registerServerAdmin(request, 'none');
    await signInWithServerAdminOn(page, admin);

    await page.goto('/admin/reports');

    await expect(
      page.getByText("This server doesn't offer reports."),
    ).toBeVisible();
  });
});

test.describe('Reports', () => {
  test.skip(!session.available, 'needs a homeserver');
  test.skip(session.kind !== 'synapse', 'only Synapse lists reports');

  test('reads a report from a room the admin is not in, suspends its sender and dismisses it', async ({
    page,
    request,
  }) => {
    const admin = await registerServerAdmin(request, 'handle');
    const adminApi = await apiSession(request, admin);
    const kept = await seedReportedMessage(request, 'kept');
    const report = await seedReportedMessage(request, 'handled');
    await signInWithServerAdminOn(page, admin);
    await page.goto('/admin/reports');

    await reportRow(page, report.reason).click();
    await expect(heading(page)).toHaveText(report.senderName);
    await expect(page.getByTestId('server-admin-report-content')).toHaveText(
      report.body,
    );
    await expect(
      page.getByTestId('server-admin-report-edit-note'),
    ).toBeVisible();
    await expect(page.getByTestId('server-admin-report-open')).toHaveCount(0);

    await suspendedSwitch(page).click();
    await page.getByRole('button', { name: 'Suspend', exact: true }).click();
    await expect(suspendedSwitch(page)).toBeChecked();
    expect(await isSuspended(request, adminApi, report.sender.userId)).toBe(
      true,
    );

    await page.getByTestId('server-admin-report-dismiss').click();
    // Not by name: the storage notice above the page has a Dismiss button too.
    await page.getByTestId('alert-confirm').click();
    await expect(heading(page)).toHaveText('Reports');
    await expect(reportRow(page, kept.reason)).toBeVisible();
    await expect(reportRow(page, report.reason)).toHaveCount(0);

    await page.reload();
    await expect(reportRow(page, kept.reason)).toBeVisible();
    await expect(reportRow(page, report.reason)).toHaveCount(0);
  });

  test('shows what other apps display when it differs from the plain text', async ({
    page,
    request,
  }) => {
    const admin = await registerServerAdmin(request, 'formatted');
    const report = await seedReportedMessage(
      request,
      'formatted',
      '<p>Nobody <strong>wants</strong> you here.</p>',
    );
    await signInWithServerAdminOn(page, admin);
    await page.goto('/admin/reports');

    await reportRow(page, report.reason).click();
    const content = page.getByTestId('server-admin-report-content');
    await expect(content).toContainText(report.body);
    await expect(content).toContainText('How most apps show it');
    await expect(page.getByTestId('server-admin-report-formatted')).toHaveText(
      'Nobody wants you here.',
    );
  });

  test('goes from a report to its person, and Back returns to that report', async ({
    page,
    request,
  }) => {
    const admin = await registerServerAdmin(request, 'person');
    const report = await seedReportedMessage(request, 'person');
    await signInWithServerAdminOn(page, admin);
    await page.goto('/admin/reports');
    await reportRow(page, report.reason).click();
    await expect(page.getByTestId('server-admin-report-summary')).toBeVisible();
    const reportUrl = page.url();

    await page.getByTestId('server-admin-report-user').click();
    await expect(page.getByTestId('server-admin-item-id')).toHaveText(
      report.sender.userId,
    );
    await expect(page.getByTestId('server-admin-user-reset')).toBeVisible();

    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(page).toHaveURL(reportUrl);
    await expect(page.getByTestId('server-admin-report-summary')).toContainText(
      report.reason,
    );
  });

  test('opens a reported encrypted message in its room, and Back returns to the report', async ({
    page,
    secondaryApp,
    request,
  }) => {
    const hs = session.hs!;
    const run = testResourceId('run');
    const roomName = `Encrypted ${run}`;
    const body = `encrypted message ${run}`;
    const reason = `encrypted reason ${run}`;
    const admin = await registerServerAdmin(request, 'encrypted');
    const adminApi = await apiSession(request, admin);
    const sender = await freshAccount(request, hs, 'encrypted-sender');
    const senderApi = await apiSession(request, sender);
    const roomId = await createRoom(request, hs, senderApi, roomName, {
      invite: [adminApi.userId],
    });
    await membership(request, hs, adminApi, roomId, 'join');
    const encrypted = await request.put(
      `${hs}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/state/m.room.encryption/`,
      {
        headers: senderApi.headers,
        data: { algorithm: 'm.megolm.v1.aes-sha2' },
      },
    );
    expect(encrypted.ok()).toBe(true);

    // The sender encrypts only for the devices that have published their keys.
    const adminKeys = deviceKeysPublished(page);
    await signInWithServerAdminOn(page, admin);
    await adminKeys;
    const senderPage = await secondaryApp.launch();
    await login(senderPage, sender.asSession);
    await openNamedRoom(senderPage, roomName);
    await senderPage.getByTestId('composer-input').fill(body);
    await senderPage.getByTestId('composer-send').click();
    const sent = senderPage.locator('.msg[data-mid^="$"]', { hasText: body });
    await expect(sent).toBeVisible({ timeout: 30_000 });
    const eventId = (await sent.getAttribute('data-mid'))!;
    await reportMessage(request, adminApi, roomId, eventId, reason);
    expect(await reportedEventType(request, adminApi, eventId)).toBe(
      'm.room.encrypted',
    );

    await page.goto('/admin/reports');
    await reportRow(page, reason).click();
    await page.getByTestId('server-admin-report-open').click();
    const opened = page.locator(`.msg[data-mid="${eventId}"]`);
    await expect(opened).toContainText(body, { timeout: 30_000 });
    await expect(opened).toBeInViewport();

    await page.goBack();
    await expect(heading(page)).toHaveText(sender.user);
    await expect(page.getByTestId('server-admin-report-open')).toBeVisible();
    await page.goBack();
    await expect(heading(page)).toHaveText('Reports');
    await expect(reportRow(page, reason)).toBeVisible();
  });

  test('from a link to a report, Back goes to the list and Close to Rooms', async ({
    page,
    request,
  }) => {
    const admin = await registerServerAdmin(request, 'link');
    const report = await seedReportedMessage(request, 'linked');
    const link = await reportPath(
      request,
      await apiSession(request, admin),
      report.eventId,
    );
    await signInWithServerAdminOn(page, admin);

    await page.goto(link);
    await expect(heading(page)).toHaveText(report.senderName);
    await page.getByRole('button', { name: 'Back to Reports' }).click();
    await expect(page).toHaveURL(/\/admin\/reports\?/);
    await expect(reportRow(page, report.reason)).toBeVisible();

    await page.goto(link);
    await expect(heading(page)).toHaveText(report.senderName);
    await page.getByTestId('server-admin-close').click();
    await expect(page).toHaveURL(/\/rooms\?/);
  });

  test('keeps each report about its own person when one is left during a suspension', async ({
    page,
    request,
  }) => {
    const admin = await registerServerAdmin(request, 'moved');
    const adminApi = await apiSession(request, admin);
    const left = await seedReportedMessage(request, 'left');
    const next = await seedReportedMessage(request, 'next');
    const nextPath = await reportPath(request, adminApi, next.eventId);
    await signInWithServerAdminOn(page, admin);
    await page.goto(await reportPath(request, adminApi, left.eventId));
    await expect(heading(page)).toHaveText(left.senderName);

    // Two reports side by side in the browser's history, so Forward moves between them in place.
    // Without the account in its address the second would first close the page.
    await page.evaluate(
      (path) => history.pushState(null, '', path + location.search),
      nextPath,
    );
    await page.goBack();

    let answer!: () => void;
    const answered = new Promise<void>((resolve) => (answer = resolve));
    await page.route(
      (url) =>
        url.pathname.endsWith(
          `/suspend/${encodeURIComponent(left.sender.userId)}`,
        ),
      async (route) => {
        const response = await route.fetch();
        await answered;
        await route.fulfill({ response });
      },
    );
    await suspendedSwitch(page).click();
    await page.getByRole('button', { name: 'Suspend', exact: true }).click();
    await expect
      .poll(() => isSuspended(request, adminApi, left.sender.userId))
      .toBe(true);

    await page.goForward();
    await expect(heading(page)).toHaveText(next.senderName);
    const finished = page.waitForResponse((response) =>
      response.url().includes('/_synapse/admin/v1/suspend/'),
    );
    answer();
    await finished;

    // Suspending here reads this person again, so a late answer about the other has landed.
    await suspendedSwitch(page).click();
    await page.getByRole('button', { name: 'Suspend', exact: true }).click();
    await expect(suspendedSwitch(page)).toBeChecked();
    await expect(heading(page)).toHaveText(next.senderName);
    expect(await isSuspended(request, adminApi, next.sender.userId)).toBe(true);
    expect(await isSuspended(request, adminApi, left.sender.userId)).toBe(true);
  });
});

test.describe('Reports on a phone', () => {
  const { defaultBrowserType: _browser, ...pixel5 } = devices['Pixel 5'];
  test.use({ ...pixel5, viewport: { width: 390, height: 844 } });
  test.skip(!session.available, 'needs a homeserver');
  test.skip(session.kind !== 'synapse', 'only Synapse lists reports');

  test('goes from the sections to a list to a report, and Back retraces each step', async ({
    page,
    request,
  }) => {
    const admin = await registerServerAdmin(request, 'phone');
    const { userId } = await apiSession(request, admin);
    const report = await seedReportedMessage(request, 'phone');
    await signInWithServerAdminOn(page, admin);

    await openServerAdmin(page, userId);
    const reportsSection = page.getByRole('button', { name: 'Reports' });
    await expect(heading(page)).toHaveText('Server admin');
    await reportsSection.click();
    await expect(heading(page)).toHaveText('Reports');
    await reportRow(page, report.reason).click();
    await expect(heading(page)).toHaveText(report.senderName);

    await page.getByTestId('server-admin-mobile-back').click();
    await expect(heading(page)).toHaveText('Reports');
    await reportRow(page, report.reason).click();
    await expect(heading(page)).toHaveText(report.senderName);

    await page.goBack();
    await expect(heading(page)).toHaveText('Reports');
    await page.goBack();
    await expect(heading(page)).toHaveText('Server admin');
    await page.goBack();
    await expect(page).toHaveURL(/\/rooms\?/);
  });
});
