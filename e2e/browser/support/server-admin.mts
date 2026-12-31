import {
  expect,
  testResourceId,
  type APIRequestContext,
  type Locator,
  type Page,
} from '../../fixtures.mts';
import {
  apiLogin,
  registerUser,
  type AccountSession,
  type ApiUser,
} from '../../support/account.mts';
import {
  homeserverSession,
  login,
  seedPreference,
  type HomeserverSession,
} from '../../support/app.mts';
import { SECONDARY_TLS } from '../../support/homeserver/start.mjs';
import { describeFailure } from '../../support/http-failure.mts';
import { openSettingsSection } from '../../support/journeys/navigation.mts';
import type { AuthPlatform } from '../../support/platform-contracts.mts';
import { sendWithRetry } from './cs-api.mts';
import { freshAccount, type FreshAccount } from './encryption-journey.mts';
import { passMasPages, type MasAccount } from './mas.mts';
import { createRoom, membership } from './space-journey.mts';

/** Turn on Settings › Server › Server administration; the Server section must be open. */
export async function turnOnServerAdmin(page: Page): Promise<void> {
  const toggle = page.getByTestId('server-admin-switch').getByRole('switch');
  await toggle.click();
  await expect(toggle).toBeChecked();
}

/** Have the switch on from the app's first start. */
export const seedServerAdminOn = (page: Page): Promise<void> =>
  seedPreference(page, 'trinity.flags.server-admin', 'true');

/**
 * Register a throwaway account that is an admin on the running homeserver, or on the second one.
 * The `hs` of a session there is for API calls; the app signs in at `SECONDARY_TLS`.
 */
export async function registerServerAdmin(
  request: APIRequestContext,
  suffix: string,
  on?: 'secondary',
): Promise<HomeserverSession> {
  const session = homeserverSession();
  const hs = on && session.secondary!.hs;
  const user = `server-admin-${suffix}-${testResourceId('run')}`;
  const pass = `${user}-pass`;
  await registerUser(request, user, pass, true, hs);
  return { ...session, ...(hs && { hs }), user, pass };
}

/**
 * Let the app keep accounts of the second server. It asks the address in their user IDs whether
 * they belong to `SECONDARY_TLS`, and that address exists only between the containers.
 */
export async function reachSecondServer(page: Page): Promise<void> {
  const { serverName } = homeserverSession().secondary!;
  await page.route(`https://${serverName}/.well-known/matrix/client`, (route) =>
    route.fulfill({
      headers: { 'access-control-allow-origin': '*' },
      json: { 'm.homeserver': { base_url: SECONDARY_TLS } },
    }),
  );
}

/** Sign in to the app with the switch on. */
export async function signInWithServerAdminOn(
  page: Page,
  account: HomeserverSession,
): Promise<void> {
  await seedServerAdminOn(page);
  await login(page, account);
}

/** From Rooms, open the area for `userId` through its block in Settings › Server. */
export async function openServerAdmin(
  page: Page,
  userId: string,
): Promise<void> {
  await openSettingsSection(page, 'server');
  await page
    .locator(`[data-testid="server-block"][data-account="${userId}"]`)
    .getByTestId('server-admin-open')
    .click();
  await expect(page.getByTestId('settings-dialog')).toBeHidden();
}

/** Look for a message here, not on the whole page: a hidden element repeats it for screen readers. */
export const toasts = (page: Page): Locator =>
  page.getByLabel('Notifications alt+T');

/** From the area's sign-in page, get admin access through MAS as `account`. */
export const signInAsServerAdmin = (
  page: Page,
  authPlatform: AuthPlatform,
  account: MasAccount,
): Promise<void> =>
  passMasPages(
    page,
    authPlatform,
    account,
    page.getByTestId('server-admin-sign-in'),
  );

/**
 * Wait until the MAS stack's Synapse has finished the background updates every new one runs
 * for about a minute: reactivating an account fails before that. `adminToken` has to outlive
 * the wait, and one the app got lives only 60 s.
 */
export async function synapseSettled(
  request: APIRequestContext,
  adminToken: string,
): Promise<void> {
  await expect
    .poll(
      async () => {
        const status = await sendWithRetry('read the background updates', () =>
          request.get(
            `${homeserverSession().mas!.hs}/_synapse/admin/v1/background_updates/status`,
            { headers: { Authorization: `Bearer ${adminToken}` } },
          ),
        );
        return ((await status.json()) as { current_updates: object })
          .current_updates;
      },
      { timeout: 180_000, intervals: [2_000] },
    )
    .toEqual({});
}

/** An API session for an account registered here. */
export function apiSession(
  request: APIRequestContext,
  { hs, user, pass }: Pick<HomeserverSession, 'hs' | 'user' | 'pass'>,
): Promise<ApiUser> {
  return apiLogin(request, hs!, user!, pass!);
}

export interface Person {
  readonly account: FreshAccount;
  readonly api: ApiUser;
  readonly name: string;
}

/** Someone on the server, whose name and ID both hold this test's run ID. */
export async function seedPerson(
  request: APIRequestContext,
  label: string,
): Promise<Person> {
  const hs = homeserverSession().hs!;
  const account = await freshAccount(request, hs, label.toLowerCase());
  const api = await apiSession(request, account);
  const name = `${label} ${testResourceId('run')}`;
  await sendWithRetry('name an account', () =>
    request.put(
      `${hs}/_matrix/client/v3/profile/${encodeURIComponent(api.userId)}/displayname`,
      { headers: api.headers, data: { displayname: name } },
    ),
  );
  return { account, api, name };
}

/** Open a person's page from the list of users. */
export async function openUser(
  page: Page,
  { api, name }: Person,
): Promise<void> {
  await page.goto('/admin/users');
  await page.getByTestId('server-admin-users-search').fill(name);
  await page
    .getByTestId('server-admin-user')
    .filter({ hasText: api.userId })
    .click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(name);
}

/** Open a room's page from the list of rooms. */
export async function openRoom(
  page: Page,
  { name }: { readonly name: string },
): Promise<void> {
  await page.goto('/admin/rooms');
  await page.getByTestId('server-admin-rooms-search').fill(name);
  await page.getByTestId('server-admin-room').filter({ hasText: name }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(name);
}

export interface ReportedMessage {
  readonly sender: AccountSession;
  /** What the server shows for the sender: a new account is named after its username. */
  readonly senderName: string;
  readonly body: string;
  readonly eventId: string;
  /** Unique to this report, so it finds the report's row. */
  readonly reason: string;
}

/**
 * A reported message in an unencrypted room that holds only its sender and its reporter.
 * `formattedBody` is the HTML most apps show in place of its plain text.
 */
export async function seedReportedMessage(
  request: APIRequestContext,
  label: string,
  formattedBody?: string,
): Promise<ReportedMessage> {
  const hs = homeserverSession().hs!;
  const senderAccount = await freshAccount(request, hs, `${label}-sender`);
  const sender = await apiSession(request, senderAccount);
  const reporter = await apiSession(
    request,
    await freshAccount(request, hs, `${label}-reporter`),
  );
  const run = testResourceId('run');
  const body = `${label} message ${run}`;
  const reason = `${label} reason ${run}`;
  const roomId = await createRoom(request, hs, sender, `${label} room ${run}`, {
    invite: [reporter.userId],
  });
  await membership(request, hs, reporter, roomId, 'join');
  const sent = await sendWithRetry('send the message to report', () =>
    request.put(
      `${hs}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/send/m.room.message/${label}`,
      {
        headers: sender.headers,
        data: {
          msgtype: 'm.text',
          body,
          ...(formattedBody !== undefined && {
            format: 'org.matrix.custom.html',
            formatted_body: formattedBody,
          }),
        },
      },
    ),
  );
  const { event_id: eventId } = (await sent.json()) as { event_id: string };
  await reportMessage(request, reporter, roomId, eventId, reason);
  return { sender, senderName: senderAccount.user, body, eventId, reason };
}

/** Report a message to the server's admins; `reporter` must be in the room. */
export async function reportMessage(
  request: APIRequestContext,
  reporter: Pick<ApiUser, 'headers'>,
  roomId: string,
  eventId: string,
  reason: string,
  hs = homeserverSession().hs!,
): Promise<void> {
  await sendWithRetry('report a message', () =>
    request.post(
      `${hs}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/report/${encodeURIComponent(eventId)}`,
      { headers: reporter.headers, data: { reason } },
    ),
  );
}

async function reportIdOf(
  request: APIRequestContext,
  admin: ApiUser,
  eventId: string,
): Promise<number> {
  const reports = await sendWithRetry('list the reports', () =>
    request.get(
      `${homeserverSession().hs}/_synapse/admin/v1/event_reports?limit=100`,
      { headers: admin.headers },
    ),
  );
  const { event_reports: listed } = (await reports.json()) as {
    event_reports: { id: number; event_id: string }[];
  };
  const report = listed.find((candidate) => candidate.event_id === eventId);
  if (!report) throw new Error('The server does not list the report.');
  return report.id;
}

/** The address of a message's report page, as `admin` would be sent it. */
export async function reportPath(
  request: APIRequestContext,
  admin: ApiUser,
  eventId: string,
): Promise<string> {
  return `/admin/reports/message/${await reportIdOf(request, admin, eventId)}`;
}

/** The type of a reported event as the server stores it, asked as `admin`. */
export async function reportedEventType(
  request: APIRequestContext,
  admin: ApiUser,
  eventId: string,
): Promise<string> {
  const id = await reportIdOf(request, admin, eventId);
  const report = await sendWithRetry('read a report', () =>
    request.get(
      `${homeserverSession().hs}/_synapse/admin/v1/event_reports/${id}`,
      { headers: admin.headers },
    ),
  );
  return ((await report.json()) as { event_json: { type: string } }).event_json
    .type;
}

/** What the server's admin API says about an account. */
export interface ServerAccount {
  readonly suspended: boolean;
  readonly locked: boolean;
  readonly deactivated: boolean;
  readonly admin: boolean;
  /** Whether what they sent was erased too; only Synapse says. */
  readonly erased?: boolean;
}

/** `userId` as the server holds it, asked as `admin`. */
export async function serverAccount(
  request: APIRequestContext,
  admin: Pick<ApiUser, 'headers'>,
  userId: string,
  hs = homeserverSession().hs!,
): Promise<ServerAccount> {
  const user = await sendWithRetry('read an account', () =>
    request.get(`${hs}/_synapse/admin/v2/users/${encodeURIComponent(userId)}`, {
      headers: admin.headers,
    }),
  );
  return (await user.json()) as ServerAccount;
}

/** Whether the server holds `userId` as suspended, asked as `admin`. */
export async function isSuspended(
  request: APIRequestContext,
  admin: ApiUser,
  userId: string,
): Promise<boolean> {
  return (await serverAccount(request, admin, userId)).suspended;
}

/** Deactivate `userId` without erasing what they sent, as `admin`. */
export async function deactivateAccount(
  request: APIRequestContext,
  admin: ApiUser,
  userId: string,
): Promise<void> {
  await sendWithRetry('deactivate an account', () =>
    request.post(
      `${homeserverSession().hs}/_synapse/admin/v1/deactivate/${encodeURIComponent(userId)}`,
      { headers: admin.headers, data: { erase: false } },
    ),
  );
}

export const whoAmI = (request: APIRequestContext, { headers }: ApiUser) =>
  request.get(`${homeserverSession().hs}/_matrix/client/v3/account/whoami`, {
    headers,
  });

/** Whether the server accepts this session or refuses it; any other answer says neither. */
export async function isSignedIn(
  request: APIRequestContext,
  api: ApiUser,
): Promise<boolean> {
  const response = await whoAmI(request, api);
  if (response.ok()) return true;
  if (response.status() === 401) return false;
  throw new Error(await describeFailure('check a session', response));
}

/** The sheet slides up as it opens, so this waits until it has settled. */
export async function expectSheetAtBottomEdge(page: Page): Promise<void> {
  const sheet = page.getByRole('dialog').getByTestId('dialog-surface');
  await expect(sheet).toHaveAttribute('data-trn-layout', 'sheet');
  await expect
    .poll(async () => {
      const box = await sheet.boundingBox();
      return box && page.viewportSize()!.height - (box.y + box.height);
    })
    .toBeCloseTo(0, 0);
}
