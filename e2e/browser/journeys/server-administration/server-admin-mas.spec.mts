import {
  devices,
  expect,
  test,
  testResourceId,
  type APIRequestContext,
  type Page,
} from '../../../fixtures.mts';
import {
  homeserverSession,
  waitForRooms,
  waitForSent,
} from '../../../support/app.mts';
import { openSettingsSection } from '../../../support/journeys/navigation.mts';
import {
  openNamedRoom,
  sendComposerLines,
} from '../../../support/message-composer.mts';
import { sendWithRetry } from '../../support/cs-api.mts';
import {
  masEndpoints,
  registerMasAdmin,
  registerMasUser,
  signInWithMas,
  trackMasTraffic,
  type MasAccount,
  type MasTokenResponse,
  type MasTraffic,
} from '../../support/mas.mts';
import {
  reportMessage,
  seedServerAdminOn,
  signInAsServerAdmin,
} from '../../support/server-admin.mts';
import { createRoom } from '../../support/space-journey.mts';

// Admin access on a server that signs in through MAS: a second sign-in, kept in memory only.
// Opt-in: TRINITY_E2E_MAS=1 adds the stack (e2e/support/homeserver/mas/); without it every
// test skips.
const { mas } = homeserverSession();

const idOf = ({ user, serverName }: MasAccount) => `@${user}:${serverName}`;
const nameFor = (label: string) =>
  `server-admin-${label}-${testResourceId('run')}`;

const heading = (page: Page) => page.getByRole('heading', { level: 1 });
const signInButton = (page: Page) => page.getByTestId('server-admin-sign-in');
const endAccess = (page: Page) => page.getByTestId('server-admin-end-access');
const userRow = (page: Page, account: MasAccount) =>
  page.getByTestId('server-admin-user').filter({ hasText: idOf(account) });

const openArea = (page: Page, account: MasAccount, section = '') =>
  page.goto(`/admin${section}?account=${encodeURIComponent(idOf(account))}`);

const bearer = ({ access_token }: MasTokenResponse) => ({
  Authorization: `Bearer ${access_token}`,
});

const hasAdminRights = ({ scope }: MasTokenResponse) =>
  scope?.split(' ').includes('urn:mas:admin') ?? false;

const adminGrants = ({ tokenResponses }: MasTraffic) =>
  tokenResponses.filter(hasAdminRights);

/** The latest admin tokens, once MAS has issued as many as `grants`, renewals included. */
async function adminTokens(
  traffic: MasTraffic,
  grants: number,
): Promise<MasTokenResponse> {
  await expect.poll(() => adminGrants(traffic).length).toBe(grants);
  return adminGrants(traffic)[grants - 1];
}

/** What MAS itself says about an admin token; Synapse goes on accepting a revoked one a while. */
async function masStatus(
  request: APIRequestContext,
  account: MasAccount,
  tokens: MasTokenResponse,
): Promise<number> {
  const response = await request.get(
    `${account.issuer}api/admin/v1/site-config`,
    { headers: bearer(tokens) },
  );
  return response.status();
}

const tokensOf = (responses: readonly MasTokenResponse[]) =>
  responses.flatMap((r) => [r.access_token, r.refresh_token ?? []].flat());

/** Which browser storages hold any of `texts`. Compares in the page, so a failure prints none. */
function storagesHolding(
  page: Page,
  texts: readonly string[],
): Promise<string[]> {
  return page.evaluate(async (wanted) => {
    const settled = <T,>(request: IDBRequest<T>) =>
      new Promise<T>((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    const records: unknown[] = [];
    for (const { name } of await indexedDB.databases()) {
      const db = await settled(indexedDB.open(name!));
      for (const store of db.objectStoreNames) {
        records.push(
          await settled(db.transaction(store).objectStore(store).getAll()),
        );
      }
      db.close();
    }
    return Object.entries({ localStorage, sessionStorage, indexedDB: records })
      .filter(([, stored]) => {
        const content = JSON.stringify(stored);
        return wanted.some((text) => content.includes(text));
      })
      .map(([storage]) => storage);
  }, texts);
}

async function deviceIds(
  request: APIRequestContext,
  { hs }: MasAccount,
  tokens: MasTokenResponse,
): Promise<string[]> {
  const response = await sendWithRetry('list the devices', () =>
    request.get(`${hs}/_matrix/client/v3/devices`, { headers: bearer(tokens) }),
  );
  const { devices: listed } = (await response.json()) as {
    devices: { device_id: string }[];
  };
  return listed.map(({ device_id }) => device_id).sort();
}

/** A message its own sender reported; the room and the reason are both called `name`. */
async function seedReport(
  request: APIRequestContext,
  { hs }: MasAccount,
  tokens: MasTokenResponse,
  name: string,
): Promise<void> {
  const headers = bearer(tokens);
  const roomId = await createRoom(
    request,
    hs,
    { accessToken: tokens.access_token },
    name,
  );
  const sent = await sendWithRetry('send the message to report', () =>
    request.put(
      `${hs}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/send/m.room.message/report`,
      { headers, data: { msgtype: 'm.text', body: name } },
    ),
  );
  const { event_id: eventId } = (await sent.json()) as { event_id: string };
  await reportMessage(request, { headers }, roomId, eventId, name, hs);
}

test.describe('Server administration through MAS', () => {
  test.skip(!mas, 'needs the opt-in MAS stack (TRINITY_E2E_MAS=1)');

  test('gets admin access from a second sign-in that leaves no trace', async ({
    page,
    authPlatform,
    request,
  }) => {
    const admin = await registerMasAdmin(mas!, nameFor('sign-in'));
    const endpoints = await masEndpoints(request, admin);
    const traffic = trackMasTraffic(page, admin, endpoints);
    await seedServerAdminOn(page);
    await signInWithMas(page, authPlatform, admin);
    await traffic.latestAccessToken();
    const chatTokens = traffic.tokenResponses[0];
    const reported = `Reported ${testResourceId('run')}`;
    await seedReport(request, admin, chatTokens, reported);
    const devicesBefore = await deviceIds(request, admin, chatTokens);
    expect(devicesBefore).toHaveLength(1);

    await openSettingsSection(page, 'server');
    const open = page.getByTestId('server-admin-sign-in-open');
    await expect(open).toHaveText('Sign in as admin', { timeout: 20_000 });
    await open.click();
    await expect(signInButton(page)).toBeVisible();

    await openArea(page, admin, '/users');
    await signInAsServerAdmin(page, authPlatform, admin);

    await expect(heading(page)).toHaveText('Users', { timeout: 60_000 });
    await page.getByTestId('server-admin-users-search').fill(admin.user);
    await expect(userRow(page, admin)).toBeVisible();
    await page.getByTestId('server-admin-tab-reports').click();
    await expect(
      page.getByTestId('server-admin-report').filter({ hasText: reported }),
    ).toBeVisible();
    await page.getByTestId('server-admin-tab-rooms').click();
    await page.getByTestId('server-admin-rooms-search').fill(reported);
    await expect(
      page.getByTestId('server-admin-room').filter({ hasText: reported }),
    ).toBeVisible();

    const tokens = await adminTokens(traffic, 1);
    expect(await deviceIds(request, admin, tokens)).toEqual(devicesBefore);
    expect(tokens.refresh_token, 'MAS issued a refresh token').toBeDefined();
    const chat = traffic.tokenResponses.filter((r) => !hasAdminRights(r));
    // The chat's own tokens and user ID show that the search finds what is stored.
    expect(await storagesHolding(page, tokensOf(chat))).toContain(
      'localStorage',
    );
    expect(await storagesHolding(page, [idOf(admin)])).toContain('indexedDB');
    expect(await storagesHolding(page, tokensOf([tokens]))).toEqual([]);
  });

  test('forgets the access on a reload and revokes it when it is ended', async ({
    page,
    authPlatform,
    request,
  }) => {
    const admin = await registerMasAdmin(mas!, nameFor('end'));
    const endpoints = await masEndpoints(request, admin);
    const traffic = trackMasTraffic(page, admin, endpoints);
    await seedServerAdminOn(page);
    await signInWithMas(page, authPlatform, admin);
    await traffic.latestAccessToken();
    const room = `Chat ${testResourceId('run')}`;
    await createRoom(
      request,
      admin.hs,
      { accessToken: traffic.tokenResponses[0].access_token },
      room,
    );
    await openArea(page, admin, '/rooms');
    await signInAsServerAdmin(page, authPlatform, admin);
    await expect(heading(page)).toHaveText('Rooms', { timeout: 60_000 });

    await page.reload();
    await expect(signInButton(page)).toBeVisible({ timeout: 30_000 });
    expect(traffic.revocations).toEqual([]);

    await signInAsServerAdmin(page, authPlatform, admin);
    await expect(heading(page)).toHaveText('Rooms', { timeout: 60_000 });
    const tokens = await adminTokens(traffic, 2);
    expect(await masStatus(request, admin, tokens)).toBe(200);
    const revoking = page.waitForRequest(endpoints.revocation);
    // Ending it needs only the sign-in service.
    const homeserver = `${admin.hs}/**`;
    await page.route(homeserver, (route) => route.abort());
    await endAccess(page).click();

    await expect(signInButton(page)).toBeVisible();
    await expect(page.getByTestId('server-admin-sign-in-ended')).toHaveCount(0);
    await expect
      .poll(() => [...traffic.revocations].sort())
      .toEqual(['access_token', 'refresh_token']);
    await expect.poll(() => masStatus(request, admin, tokens)).toBe(401);
    // The session itself is over, not just this access token: it can't be renewed either.
    const revocation = new URLSearchParams((await revoking).postData() ?? '');
    const renewal = await request.post(endpoints.token, {
      form: {
        grant_type: 'refresh_token',
        client_id: revocation.get('client_id') ?? '',
        refresh_token: tokens.refresh_token ?? '',
      },
    });
    const { error } = (await renewal.json()) as { error?: string };
    expect(error).toBe('invalid_grant');

    await page.unroute(homeserver);
    await page.getByTestId('server-admin-close').click();
    await waitForRooms(page);
    await openNamedRoom(page, room);
    await sendComposerLines(page, ['Still here']);
    await waitForSent(page.locator('[data-mid]', { hasText: 'Still here' }));
  });

  test('comes back without an error when MAS lets nobody but admins through', async ({
    page,
    authPlatform,
  }) => {
    const user = await registerMasUser(mas!, nameFor('nobody'));
    await seedServerAdminOn(page);
    await signInWithMas(page, authPlatform, user);
    await openArea(page, user);

    const provider = await authPlatform.waitForExternalPage(page, () =>
      signInButton(page).click(),
    );
    await expect(
      provider.getByText('Administrator access required'),
    ).toBeVisible({ timeout: 30_000 });
    await provider.goBack();

    await expect(signInButton(page)).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(page.getByTestId('server-admin-sign-in-ended')).toHaveCount(0);
  });

  test('gives no access when somebody else signs in', async ({
    page,
    authPlatform,
    request,
  }) => {
    const admin = await registerMasAdmin(mas!, nameFor('expected'));
    const other = await registerMasAdmin(mas!, nameFor('other'));
    const traffic = trackMasTraffic(
      page,
      admin,
      await masEndpoints(request, admin),
    );
    await seedServerAdminOn(page);
    await signInWithMas(page, authPlatform, admin);
    await openArea(page, admin);
    await expect(signInButton(page)).toBeVisible({ timeout: 30_000 });
    // MAS would otherwise go on with the person who signed in to Trinity.
    await page.context().clearCookies();
    await signInAsServerAdmin(page, authPlatform, other);

    await expect(page.getByTestId('sso-callback-error')).toHaveText(
      `You signed in as ${idOf(other)}. Sign in as ${idOf(admin)} to manage this server.`,
      { timeout: 60_000 },
    );
    const tokens = await adminTokens(traffic, 1);
    await expect.poll(() => masStatus(request, other, tokens)).toBe(401);
    expect([...traffic.revocations].sort()).toEqual([
      'access_token',
      'refresh_token',
    ]);

    await page.getByTestId('sso-callback-back').click();
    await expect(signInButton(page)).toBeVisible({ timeout: 30_000 });
    await page.getByTestId('server-admin-close').click();
    await waitForRooms(page);
    await page.getByTestId('user-menu-trigger').click();
    await expect(page.getByTestId('account-row')).toHaveCount(1);
    await expect(page.getByTestId('account-row')).toContainText(idOf(admin));
  });

  test('renews the access once when its token has expired', async ({
    page,
    authPlatform,
    request,
  }) => {
    // One real 60 s access-token lifetime, plus two sign-ins.
    test.setTimeout(240_000);
    const admin = await registerMasAdmin(mas!, nameFor('lasting'));
    const traffic = trackMasTraffic(
      page,
      admin,
      await masEndpoints(request, admin),
    );
    await seedServerAdminOn(page);
    await signInWithMas(page, authPlatform, admin);
    await openArea(page, admin, '/rooms');
    await signInAsServerAdmin(page, authPlatform, admin);
    await expect(heading(page)).toHaveText('Rooms', { timeout: 60_000 });
    const expired = await adminTokens(traffic, 1);
    // Counts only: a failed `toHaveLength` would print the tokens.
    const renewals = () =>
      traffic.refreshGrants.filter(
        (grant) => grant.get('refresh_token') === expired.refresh_token,
      ).length;
    await expect
      .poll(() => masStatus(request, admin, expired), {
        timeout: 90_000,
        intervals: [2_000],
      })
      .toBe(401);
    expect(renewals()).toBe(0);

    await page.getByTestId('server-admin-tab-users').click();
    await page.getByTestId('server-admin-users-search').fill(admin.user);

    await expect(userRow(page, admin)).toBeVisible();
    expect(renewals()).toBe(1);
    expect(adminGrants(traffic).length).toBe(2);
  });
});

test.describe('Server administration through MAS on a phone', () => {
  const { defaultBrowserType: _browser, ...pixel5 } = devices['Pixel 5'];
  test.use({ ...pixel5, viewport: { width: 390, height: 844 } });
  test.skip(!mas, 'needs the opt-in MAS stack (TRINITY_E2E_MAS=1)');

  test('signs in as admin and ends the access', async ({
    page,
    authPlatform,
  }) => {
    const admin = await registerMasAdmin(mas!, nameFor('phone'));
    await seedServerAdminOn(page);
    await signInWithMas(page, authPlatform, admin);
    await openArea(page, admin);
    await expect(signInButton(page)).toBeInViewport({
      ratio: 1,
      timeout: 30_000,
    });

    await signInAsServerAdmin(page, authPlatform, admin);
    await expect(endAccess(page)).toBeInViewport({ ratio: 1, timeout: 60_000 });
    await expect(page.getByTestId('server-admin-tab-codes')).toBeVisible();
    await endAccess(page).click();

    await expect(signInButton(page)).toBeInViewport({ ratio: 1 });
    await expect(endAccess(page)).toHaveCount(0);
  });
});
