import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type ElectronApplication } from '@playwright/test';
import { expect, test, type Page } from './fixtures.mts';
import { createElectronProfile, launchApp } from './support/launch.mts';
import { homeserverSession, login, type Navigate } from '../support/app.mts';

// The frameless title row is a Windows/Linux and macOS shell feature; the CI lanes run linux.
test.skip(process.platform !== 'linux', 'asserts the linux title row');

const HEX = /^#[0-9a-f]{6}$/;
const session = homeserverSession();

const electronNavigate: Navigate = async (page: Page, path: string) => {
  const baseUrl = page.url() === 'about:blank' ? 'trinity://app/' : page.url();
  await page.goto(new URL(path, baseUrl).href, {
    waitUntil: 'domcontentloaded',
  });
};

interface OverlayCall {
  color: string;
  symbolColor: string;
  height: number;
}

const luminance = (hex: string): number => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

test.describe('frameless title row', () => {
  let app: ElectronApplication;
  let page: Page;

  test.beforeAll(async () => {
    app = await launchApp();
    page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    await expect(page.getByTestId('title-bar-title')).toBeVisible();
  });

  test.afterAll(async () => {
    await app?.close();
  });

  test('hides the native menu bar and shows the title row before sign-in', async () => {
    expect(
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].isMenuBarVisible(),
      ),
    ).toBe(false);
    // The name people see: "Trinity Chat Next" for a -next shell, "Trinity Chat" for stable.
    const appName = await page.evaluate(
      () =>
        (
          window as unknown as {
            trinityDesktop: { appIdentity: { displayName: string } };
          }
        ).trinityDesktop.appIdentity.displayName,
    );
    await expect(page.getByTestId('title-bar-title')).toHaveText(appName);
    const region = await page
      .locator('.title-bar--visible')
      .evaluate((el) =>
        getComputedStyle(el).getPropertyValue('-webkit-app-region'),
      );
    expect(region).toBe('drag');
  });

  test('starts the system status layer below the row so its close button stays clickable', async () => {
    // System status is its own viewport-fixed layer and opens before sign-in. At the
    // minimum window height its card fills the viewport, so its header reaches the top.
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].setSize(1280, 600),
    );
    await expect.poll(() => page.evaluate(() => innerHeight)).toBe(600);
    await page.getByTestId('system-status-access').click();
    const dialog = page.getByRole('dialog', { name: 'System status' });
    const close = page.getByTestId('system-status-close');
    await expect(close).toBeVisible();
    expect((await dialog.boundingBox())?.y).toBeGreaterThanOrEqual(32);
    expect((await close.boundingBox())?.y).toBeGreaterThanOrEqual(32);
    const reachable = await close.evaluate((el) => {
      const { left, top, width, height } = el.getBoundingClientRect();
      const hit = document.elementFromPoint(left + width / 2, top + height / 2);
      return hit !== null && el.contains(hit);
    });
    expect(reachable).toBe(true);
    await close.click();
    await expect(close).toHaveCount(0);
  });

  test('pops the application menu from the ☰ button', async () => {
    await app.evaluate(({ Menu }) => {
      const menu = Menu.getApplicationMenu();
      if (!menu) throw new Error('no application menu');
      const calls: unknown[] = [];
      (globalThis as Record<string, unknown>)['__menuPopups'] = calls;
      menu.popup = ((options: unknown) => {
        calls.push(options);
      }) as typeof menu.popup;
    });
    await page.getByTestId('title-bar-menu').click();
    const calls = await app.evaluate(
      () => (globalThis as Record<string, unknown>)['__menuPopups'],
    );
    expect(calls).toHaveLength(1);
    expect(calls).toEqual([
      expect.objectContaining({ x: expect.any(Number), y: expect.any(Number) }),
    ]);
  });

  test('sends #rrggbb overlay colours derived from the theme and re-sends on a mode change', async () => {
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      const calls: unknown[] = [];
      (globalThis as Record<string, unknown>)['__overlays'] = calls;
      const original = win.setTitleBarOverlay.bind(win);
      win.setTitleBarOverlay = (options: unknown) => {
        calls.push(options);
        original(options);
      };
    });
    const overlays = (): Promise<OverlayCall[]> =>
      app.evaluate(
        () => (globalThis as Record<string, unknown>)['__overlays'] as never,
      );
    // Mode flows through the real Appearance pipeline (system colour scheme); the adapter
    // owns every root carrier, so the test never writes them.
    const setScheme = async (scheme: 'light' | 'dark') => {
      await page.emulateMedia({ colorScheme: scheme });
      const html = expect(page.locator('html'));
      await (scheme === 'dark'
        ? html.toHaveClass(/\bdark\b/)
        : html.not.toHaveClass(/\bdark\b/));
    };
    const lastAfter = async (count: number): Promise<OverlayCall> => {
      await expect
        .poll(async () => (await overlays()).length)
        .toBeGreaterThan(count);
      return (await overlays()).at(-1) as OverlayCall;
    };
    const flip = async (scheme: 'light' | 'dark'): Promise<OverlayCall> => {
      const count = (await overlays()).length;
      await setScheme(scheme);
      return lastAfter(count);
    };

    await setScheme('dark');
    await expect.poll(async () => (await overlays()).length).toBeGreaterThan(0);
    const light = await flip('light');
    const dark = await flip('dark');

    for (const call of [light, dark]) {
      expect(call.color).toMatch(HEX);
      expect(call.symbolColor).toMatch(HEX);
      expect(call.height).toBe(32);
    }
    // Surface and symbol follow the mode: a dark surface carries a light symbol.
    expect(luminance(light.color)).toBeGreaterThan(luminance(dark.color));
    expect(luminance(light.symbolColor)).toBeLessThan(
      luminance(dark.symbolColor),
    );
    expect(luminance(dark.color)).toBeLessThan(luminance(dark.symbolColor));
  });
});

test('draws no title row and keeps the OS menu bar with the system title bar saved', async () => {
  const profile = createElectronProfile();
  mkdirSync(profile, { recursive: true });
  writeFileSync(
    path.join(profile, 'window-prefs.json'),
    JSON.stringify({ systemTitleBar: true }),
  );
  const app = await launchApp(profile);
  try {
    const page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    await expect(page.getByLabel('Homeserver')).toBeVisible();
    await expect(page.locator('.title-bar--visible')).toHaveCount(0);
    await expect(page.getByTestId('title-bar-title')).toHaveCount(0);
    expect(
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].isMenuBarVisible(),
      ),
    ).toBe(true);
  } finally {
    await app.close();
  }
});

test.describe('title row over CDK overlays', () => {
  test.skip(!session.available, 'needs a Synapse homeserver (Docker)');

  test('starts dialogs below the row and keeps anchored menus on their trigger', async () => {
    test.slow();
    const app = await launchApp();
    try {
      const page = await app.firstWindow();
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0]?.setSize(1280, 600),
      );
      await login(page, session, electronNavigate);

      // An anchored menu: CDK positions it in viewport coordinates inside the overlay
      // container, so the container must stay at the viewport origin.
      const trigger = page.getByTestId('user-menu-trigger');
      await trigger.click();
      const menu = page.getByRole('menu');
      await expect(menu).toBeVisible();
      const triggerBox = (await trigger.boundingBox())!;
      const menuBox = (await menu.boundingBox())!;
      // `side="top"`: the menu's bottom edge sits on the trigger, not 32px below it.
      expect(
        Math.abs(menuBox.y + menuBox.height - triggerBox.y),
      ).toBeLessThanOrEqual(12);
      await page.keyboard.press('Escape');
      await expect(menu).toHaveCount(0);

      // A global dialog, opened after CDK injected its own unlayered overlay styles.
      await page.getByTestId('open-settings').click();
      await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible({
        timeout: 30_000,
      });
      const layers = await page.evaluate(() => {
        const rect = (selector: string) => {
          const el = document.querySelector(selector);
          if (!el) throw new Error(`${selector} is missing`);
          const { top, bottom } = el.getBoundingClientRect();
          return { top, bottom };
        };
        return {
          container: rect('.cdk-overlay-container'),
          wrapper: rect('.cdk-global-overlay-wrapper'),
          backdrop: rect('.cdk-overlay-backdrop'),
          viewport: innerHeight,
        };
      });
      expect(layers.container.top).toBe(0);
      expect(layers.wrapper).toEqual({ top: 32, bottom: layers.viewport });
      expect(layers.backdrop).toEqual({ top: 32, bottom: layers.viewport });

      const close = page.getByTestId('close-settings');
      expect((await close.boundingBox())!.y).toBeGreaterThanOrEqual(32);
      expect(
        await close.evaluate((el) => {
          const { left, top, width, height } = el.getBoundingClientRect();
          const hit = document.elementFromPoint(
            left + width / 2,
            top + height / 2,
          );
          return hit !== null && el.contains(hit);
        }),
      ).toBe(true);
      await close.click();
      await expect(page.getByRole('dialog', { name: 'Settings' })).toHaveCount(
        0,
      );
    } finally {
      await app.close();
    }
  });
});
