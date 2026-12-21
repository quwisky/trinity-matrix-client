import {
  test,
  expect,
  type APIRequestContext,
  type Page,
} from '../../../fixtures.mts';
import { login, homeserverSession } from '../../../support/app.mts';
import { freshAccount } from '../../support/encryption-journey.mts';
import { openNeedsAttention } from '../../../support/journeys/navigation.mts';

// The account bar's shield counts the notices that ask for attention and opens them as a
// list of cards; the shell's status bar shows only what blocks. A fresh account in headless
// Chromium has two items: encryption isn't set up, and the browser declined persistent
// storage, which limits a feature. Needs a homeserver.
const session = homeserverSession();

declare global {
  interface Window {
    __announced?: string[];
  }
}

/**
 * Installed before the app loads: every text the attention live region shows, in order,
 * clears included as '', so a cleared and rewritten announcement counts twice.
 */
function recordAnnouncements(): void {
  const spoken: string[] = [];
  let last = '';
  window.__announced = spoken;
  new MutationObserver(() => {
    const text =
      document
        .querySelector('[data-testid="attention-announcer"]')
        ?.textContent?.trim() ?? '';
    if (text !== last) spoken.push(text);
    last = text;
  }).observe(document, { subtree: true, childList: true, characterData: true });
}

async function signInFresh(
  page: Page,
  request: APIRequestContext,
  label: string,
): Promise<void> {
  const account = await freshAccount(request, session.hs as string, label);
  await login(page, account.asSession);
}

test.describe('Needs attention', () => {
  test.skip(!session.available, 'needs a homeserver');

  test('opens from the shield, acts on a card and closes with its last card', async ({
    page,
    request,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.addInitScript(recordAnnouncements);
    await signInFresh(page, request, 'attention');
    const roomListCard = page.getByTestId('encryption-card');
    await expect(
      roomListCard.getByRole('button', { name: 'Set up', exact: true }),
    ).toBeVisible({ timeout: 30_000 });

    const shield = page.getByTestId('open-system-status');
    await expect(shield).toHaveAccessibleName('2 items need attention');
    const list = await openNeedsAttention(page);
    await expect(list.getByTestId('dialog-surface')).toHaveAttribute(
      'data-trn-layout',
      'dialog',
    );
    const encryption = list.getByRole('article', {
      name: 'Encryption isn’t set up',
    });
    const limited = list.getByRole('article', {
      name: 'Some features are limited',
    });
    const setUp = encryption.getByRole('button', {
      name: 'Set up',
      exact: true,
    });
    await expect(encryption).toContainText(
      'Set up encryption to secure your messages.',
    );
    await expect(setUp).toBeVisible();
    // The limited card's own action opens System status, so the footer does not repeat it.
    await expect(
      limited.getByRole('button', { name: 'System status' }),
    ).toBeVisible();
    await expect(list.getByTestId('attention-system-status')).toHaveCount(0);

    // System status never opens on top of the list.
    await limited.getByRole('button', { name: 'System status' }).click();
    await expect(list).toBeHidden();
    const status = page.getByRole('dialog', { name: 'System status' });
    await expect(status).toContainText(
      'Protected browser storage is unavailable',
    );
    await status.getByRole('button', { name: 'Close System status' }).click();
    await expect(status).toBeHidden();

    // A dismissed card hands focus to the card now in its place.
    await openNeedsAttention(page);
    await limited
      .getByRole('button', { name: 'Dismiss: Some features are limited' })
      .click();
    await expect(limited).toHaveCount(0);
    await expect(setUp).toBeFocused();
    await expect(list.getByTestId('attention-system-status')).toBeVisible();
    // Read as an attribute: under the open dialog the shield is out of the accessibility tree.
    await expect(shield).toHaveAttribute(
      'aria-label',
      '1 item needs attention',
    );

    // The last one closes the list and returns focus to the shield.
    await encryption
      .getByRole('button', { name: 'Dismiss: Encryption isn’t set up' })
      .click();
    await expect(list).toBeHidden();
    await expect(shield).toBeFocused();
    await expect(shield).toHaveAccessibleName('System status');
    await expect(roomListCard).toHaveCount(0);

    const announced = await page.evaluate(() => window.__announced ?? []);
    expect(
      announced.filter((text) =>
        text.includes('Needs attention: Encryption isn’t set up'),
      ),
      `announcements: ${JSON.stringify(announced)}`,
    ).toHaveLength(1);
  });

  test('closes the list before Set up leaves for the setup page', async ({
    page,
    request,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await signInFresh(page, request, 'attention-setup');
    const list = await openNeedsAttention(page);

    await list
      .getByRole('article', { name: 'Encryption isn’t set up' })
      .getByRole('button', { name: 'Set up', exact: true })
      .click();

    await expect(page).toHaveURL(/\/encryption\/setup/);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    // A trial click fails if anything still covers the page.
    await page
      .getByRole('button', { name: 'Set up encryption' })
      .click({ trial: true });
  });

  test('shows a blocking problem in the status bar, whose Details open System status', async ({
    page,
    request,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await signInFresh(page, request, 'attention-blocked');
    await expect(page.getByTestId('open-system-status')).toBeVisible();

    await page.evaluate(() => {
      const root = document.querySelector('trn-root');
      if (!root) throw new Error('Application root unavailable');
      const debug = window as unknown as {
        ng: {
          getComponent(element: Element): {
            status: {
              health: {
                report(
                  fact: Record<string, unknown>,
                  recovery: () => Promise<{ kind: string }>,
                ): void;
              };
            };
          };
        };
      };
      debug.ng.getComponent(root).status.health.report(
        {
          capability: 'future-capability',
          operation: 'future-operation',
          context: Symbol('blocked-context'),
          generation: 1,
          demanded: true,
          preparation: 'failed',
          ownership: 'retained',
          condition: 'blocked',
          code: 'safe-unknown-fault',
        },
        () => new Promise(() => undefined),
      );
    });

    await page
      .getByTestId('shell-status-bar')
      .getByRole('button', { name: 'Details' })
      .click();
    await expect(
      page.getByRole('dialog', { name: 'System status' }),
    ).toBeVisible();
  });

  test.describe('on a phone', () => {
    test.use({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    });

    test('opens as a bottom sheet with full-size touch targets', async ({
      page,
      request,
    }) => {
      await signInFresh(page, request, 'attention-phone');
      const list = await openNeedsAttention(page);
      await expect(list.getByTestId('dialog-surface')).toHaveAttribute(
        'data-trn-layout',
        'sheet',
      );
      await expect(
        list.getByRole('article', { name: 'Encryption isn’t set up' }),
      ).toBeVisible({ timeout: 30_000 });
      const buttons = list.getByRole('article').getByRole('button');
      expect(await buttons.count()).toBeGreaterThan(0);
      for (const button of await buttons.all()) {
        const box = (await button.boundingBox())!;
        // Rounded: a box at a fractional offset measures 43.9999.
        expect(
          Math.round(Math.min(box.width, box.height)),
          `${await button.getAttribute('aria-label')} ${await button.textContent()}`,
        ).toBeGreaterThanOrEqual(44);
      }
      // A phone sheet closes from its Cancel block.
      await list.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(list).toBeHidden();
      await expect(page.getByTestId('open-system-status')).toBeFocused();
    });
  });
});
