import { expect, test, type Page } from '../../../fixtures.mts';
import { homeserverSession, login } from '../../../support/app.mts';
import { passwordLogin } from '../../../support/account.mts';
import {
  answerUiaIfAsked,
  createEncryptedRoom,
  freshAccount,
  openRoom,
  setUpEncryption,
} from '../../support/encryption-journey.mts';

// Someone you verified keeps their identity when you reset your own, so the room asks to verify
// them again instead of reporting a changed identity. Two real clients compare emoji first.
const session = homeserverSession();

const STAGE = { timeout: 60_000 };
const verifyPage = (page: Page) => page.getByTestId('verify-page');

test.describe('People verified before an own reset', () => {
  test.skip(!session.available, 'needs a homeserver');

  test('are announced as needing verification again, not as changed', async ({
    page,
    secondaryApp,
    request,
  }) => {
    test.setTimeout(300_000);
    const hs = session.hs as string;
    const me = await freshAccount(request, hs, 'sam');
    const other = await freshAccount(request, hs, 'kim');
    const mine = await passwordLogin(request, hs, me.user, me.pass);
    const theirs = await passwordLogin(request, hs, other.user, other.pass);
    const roomName = 'Book club';
    const headers = { Authorization: `Bearer ${mine.accessToken}` };
    const sharedRoom = async (name: string): Promise<string> => {
      const roomId = await createEncryptedRoom(request, hs, mine, name);
      const room = `${hs}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}`;
      await request.post(`${room}/invite`, {
        headers,
        data: { user_id: theirs.userId },
      });
      await request.post(`${room}/join`, {
        headers: { Authorization: `Bearer ${theirs.accessToken}` },
      });
      return roomId;
    };
    await sharedRoom(roomName);
    // The request travels in a direct chat both have joined.
    const direct = await sharedRoom('Kim');
    await request.put(
      `${hs}/_matrix/client/v3/user/${encodeURIComponent(mine.userId)}/account_data/m.direct`,
      { headers, data: { [theirs.userId]: [direct] } },
    );

    await login(page, me.asSession);
    await setUpEncryption(page, me.pass);
    const otherPage = await secondaryApp.launch();
    await login(otherPage, other.asSession);
    await setUpEncryption(otherPage, other.pass);
    await secondaryApp.activatePrimary();

    await openRoom(page, roomName);
    await page.getByTestId('toggle-members').click();
    await page
      .locator('[data-testid="member-row"]', { hasText: other.user })
      .first()
      .click();
    await page
      .getByTestId('member-info')
      .getByTestId('member-info-verify')
      .click();
    await expect(verifyPage(page)).toBeVisible(STAGE);
    await otherPage.getByTestId('verify-accept').click(STAGE);

    // Either side may start the comparison once both are ready.
    await Promise.any(
      [page, otherPage].map((side) =>
        side.getByTestId('verify-start-sas').click(STAGE),
      ),
    );
    await page.getByTestId('sas-match').click(STAGE);
    await otherPage.getByTestId('sas-match').click(STAGE);
    await expect(verifyPage(page)).toContainText('User verified', STAGE);
    await verifyPage(page).getByRole('button', { name: 'Done' }).click();

    await page.goto('/encryption/unlock', { waitUntil: 'domcontentloaded' });
    await page.getByTestId('reset-recovery').click(STAGE);
    const gate = page.locator('trn-alert-dialog');
    await expect(gate).toBeVisible();
    await gate.locator('input').fill('RESET');
    await gate.getByTestId('alert-confirm').click();
    const newKey = page.getByTestId('recovery-key');
    await answerUiaIfAsked(page, me.pass, () =>
      newKey.waitFor({ state: 'visible', timeout: 30_000 }),
    );
    await expect(newKey).toBeVisible(STAGE);
    await page
      .getByRole('checkbox', { name: /I’ve saved my recovery key/ })
      .click();
    await page.getByTestId('reset-done').click();

    await page.goto('/rooms', { waitUntil: 'domcontentloaded' });
    await openRoom(page, roomName);
    const banner = page.getByTestId('identity-change-banner');
    await expect(banner).toContainText('needs to be verified again', STAGE);
    await page.getByTestId('toggle-members').click();
    await page
      .locator('[data-testid="member-row"]', { hasText: other.user })
      .first()
      .click();
    await expect(page.getByTestId('member-info')).toContainText('Verify again');
  });
});
