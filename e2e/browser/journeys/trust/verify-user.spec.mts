import {
  testResourceId,
  test,
  expect,
  type APIRequestContext,
  type Page,
  type Route,
} from '../../../fixtures.mts';
import {
  login,
  homeserverSession,
  waitForRooms,
  type HomeserverSession,
} from '../../../support/app.mts';
import { registerUser, apiLogin } from '../../../support/account.mts';
import { openNamedRoom as openRoom } from '../../../support/message-composer.mts';
import { createRoom } from '../../support/space-journey.mts';

// Covers starting cross-user verification from a member's info panel: "Verify"
// (data-testid="member-info-verify") ensures a DM with them and requests emoji-SAS
// verification (TrustVerificationService.startUserVerification → requestVerificationDM), after
// which the app's verification host presents the SAS page (data-testid="verify-page").
// These assert that the flow *starts*, and that the other side is asked once they join the
// new DM — the SAS round-trip is covered by the crypto unit + e2e:verify suites.
// Needs a Synapse homeserver (Docker); self-skips otherwise.
const session = homeserverSession();

/** Give a UI client its own cross-signing identity before cross-user SAS starts. */
async function setUpEncryption(page: Page, password: string): Promise<void> {
  await page.goto('/encryption/setup', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Set up encryption' }).click();

  const uia = page.locator('trn-alert-dialog');
  const key = page.getByTestId('recovery-key');
  const shown = await Promise.race([
    uia
      .waitFor({ state: 'visible', timeout: 30_000 })
      .then(() => 'uia')
      .catch(() => null),
    key
      .waitFor({ state: 'visible', timeout: 30_000 })
      .then(() => 'key')
      .catch(() => null),
  ]);
  if (shown === 'uia') {
    await uia.locator('input[type="password"]').fill(password);
    await uia.getByRole('button', { name: 'Confirm' }).click();
  }

  await key.waitFor({ state: 'visible', timeout: 60_000 });
  await page
    .getByRole('checkbox', { name: /I’ve saved my recovery key/ })
    .click();
  await page.getByRole('button', { name: 'Continue to Trinity Chat' }).click();
  await waitForRooms(page);
}

interface VerificationJourneyOptions {
  page: Page;
  request: APIRequestContext;
  launchSecondary: () => Promise<Page>;
  activatePrimary: () => Promise<void>;
  delayIdentity: boolean;
}

interface StartedVerification {
  otherPage: Page;
  /** The username of who asked. */
  me: string;
}

async function verifyUserFromMemberPanel({
  page,
  request,
  launchSecondary,
  activatePrimary,
  delayIdentity,
}: VerificationJourneyOptions): Promise<StartedVerification> {
  const hs = session.hs as string;
  const runId = `${testResourceId('run')}vu`;
  const me = `verify-me-${runId}`;
  const mePass = `${me}-pass`;
  const other = `verify-other-${runId}`;
  const otherPass = `${other}-pass`;
  const roomName = `Verify ${runId}`;
  const otherName = `Other ${runId}`;

  await registerUser(request, me, mePass);
  await registerUser(request, other, otherPass);
  const admin = await apiLogin(request, hs, me, mePass);
  const otherUser = await apiLogin(request, hs, other, otherPass);

  await request.put(
    `${hs}/_matrix/client/v3/profile/${encodeURIComponent(otherUser.userId)}/displayname`,
    { headers: otherUser.headers, data: { displayname: otherName } },
  );
  const room_id = await createRoom(request, hs, admin, roomName, {
    invite: [otherUser.userId],
  });
  await request.post(
    `${hs}/_matrix/client/v3/rooms/${encodeURIComponent(room_id)}/join`,
    { headers: otherUser.headers },
  );

  await login(page, {
    available: true,
    hs,
    user: me,
    pass: mePass,
  } as HomeserverSession);
  await setUpEncryption(page, mePass);

  const identityRoute = '**/_matrix/client/v3/keys/query';
  const pendingDelays = new Set<Promise<void>>();
  let verificationStarted!: () => void;
  const startVerification = new Promise<void>((resolve) => {
    verificationStarted = resolve;
  });
  let delayedQueries = 0;
  const delayHandler = async (route: Route): Promise<void> => {
    const body = route.request().postDataJSON() as {
      device_keys?: Record<string, unknown>;
    };
    if (Object.hasOwn(body.device_keys ?? {}, otherUser.userId)) {
      delayedQueries += 1;
      // Keep the identity unavailable through secondary setup and the Verify click;
      // only then simulate a slow refresh, regardless of how long setup took.
      const delayed = startVerification.then(
        () => new Promise<void>((resolve) => setTimeout(resolve, 15_000)),
      );
      pendingDelays.add(delayed);
      await delayed;
      pendingDelays.delete(delayed);
    }
    await route.continue();
  };

  if (delayIdentity) {
    await page.route(identityRoute, delayHandler);
  }

  try {
    // The counterpart must be a real crypto-capable client with its own
    // cross-signing identity. Android uses the separately packaged secondary
    // app, while web uses an isolated browser context through the same fixture.
    const otherPage = await launchSecondary();
    await login(otherPage, {
      available: true,
      hs,
      user: other,
      pass: otherPass,
    } as HomeserverSession);
    await setUpEncryption(otherPage, otherPass);
    await activatePrimary();

    await openRoom(page, roomName);

    // Open the other member's info panel and start verifying them.
    await expect(page.locator('.chat-members')).toBeHidden();
    const memberToggle = page.getByTestId('toggle-members');
    if (await memberToggle.isVisible().catch(() => false)) {
      await memberToggle.click();
    } else {
      await page.getByTestId('room-actions-overflow').click();
      await page.getByTestId('overflow-toggle-members').click();
    }
    await expect(page.locator('.chat-members')).toBeVisible();
    const memberRow = page.locator('[data-testid="member-row"]', {
      hasText: otherName,
    });
    await memberRow.first().waitFor({ state: 'visible', timeout: 20_000 });
    await memberRow.first().click();
    const panel = page.getByTestId('member-info');
    await expect(panel).toBeVisible({ timeout: 10_000 });
    await panel.getByTestId('member-info-verify').click();
    verificationStarted();

    // The request is sent and the SAS verification page is presented (the other
    // side never responds, so it stays in its requested/waiting stage).
    await expect(page.getByTestId('verify-page')).toBeVisible({
      timeout: 30_000,
    });
    if (delayIdentity) expect(delayedQueries).toBeGreaterThan(0);
    return { otherPage, me };
  } finally {
    if (delayIdentity) {
      verificationStarted();
      await page.unroute(identityRoute, delayHandler);
      await Promise.all(pendingDelays);
    }
  }
}

test.describe('Verify another user', () => {
  test.skip(!session.available, 'needs a Synapse homeserver (Docker)');

  test('starts cross-user verification from the member panel', async ({
    page,
    secondaryApp,
    request,
  }) => {
    test.slow();
    await verifyUserFromMemberPanel({
      page,
      request,
      launchSecondary: () => secondaryApp.launch(),
      activatePrimary: () => secondaryApp.activatePrimary(),
      delayIdentity: false,
    });
  });

  test('asks the other user to verify once they join the new direct chat', async ({
    page,
    secondaryApp,
    request,
  }) => {
    test.slow();
    const { otherPage, me } = await verifyUserFromMemberPanel({
      page,
      request,
      launchSecondary: () => secondaryApp.launch(),
      activatePrimary: () => secondaryApp.activatePrimary(),
      delayIdentity: false,
    });

    // The request went out with the invite, before the other user was in the chat.
    const accept = otherPage.getByRole('button', {
      name: /^Accept invite to /,
    });
    await expect(accept).toBeVisible({ timeout: 30_000 });
    await expect(otherPage.getByTestId('verify-page')).toBeHidden();
    await accept.click();

    await expect(otherPage.getByTestId('verify-other-user')).toContainText(me, {
      timeout: 30_000,
    });
    await expect(otherPage.getByTestId('verify-accept')).toBeVisible();
  });

  test('starts cross-user verification with a delayed counterpart identity', async ({
    page,
    secondaryApp,
    request,
  }, testInfo) => {
    test.slow();
    await verifyUserFromMemberPanel({
      page,
      request,
      launchSecondary: () => secondaryApp.launch(),
      activatePrimary: () => secondaryApp.activatePrimary(),
      delayIdentity: true,
    });
    await testInfo.attach('verification-after-identity-refresh', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
  });
});
