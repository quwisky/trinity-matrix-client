import { expect, test } from '@playwright/test';
import { overlayRecipeStory } from './overlay-recipe-story-url.mts';

test('document and portal overlay surfaces stay inside a real mobile viewport', async ({
  page,
}) => {
  await page.goto(overlayRecipeStory('layered-surfaces'));
  const portal = page.getByTestId('portal-overlay-surface');
  await expect(portal).toBeVisible();

  const bounds = await portal.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return {
      bottom: rect.bottom,
      left: rect.left,
      right: rect.right,
      top: rect.top,
    };
  });
  expect(bounds.left).toBeGreaterThanOrEqual(0);
  expect(bounds.top).toBeGreaterThanOrEqual(0);
  expect(bounds.right).toBeLessThanOrEqual(393);
  expect(bounds.bottom).toBeLessThanOrEqual(664);
});

test('the action sheet stays bottom-bound, scrollable, touch-sized, and disabled-aware', async ({
  page,
}) => {
  await page.goto(overlayRecipeStory('feedback'));
  await page.getByTestId('sheet-canonical').tap();

  const sheet = page.getByTestId('action-sheet-surface');
  await sheet.evaluate((surface) =>
    Promise.all(surface.getAnimations().map((animation) => animation.finished)),
  );
  const bounds = await sheet.boundingBox();
  const viewport = page.viewportSize();
  expect(bounds).not.toBeNull();
  expect(viewport).not.toBeNull();
  expect(bounds!.x).toBeCloseTo(0, 1);
  expect(bounds!.width).toBeCloseTo(viewport!.width, 1);
  expect(bounds!.y + bounds!.height).toBeCloseTo(viewport!.height, 1);
  expect(bounds!.height).toBeLessThanOrEqual(viewport!.height * 0.8 + 1);

  const danger = page.getByTestId('sheet-danger');
  expect(
    await danger.evaluate((element) => element.getBoundingClientRect().height),
  ).toBeGreaterThanOrEqual(44);
  await expect(page.getByTestId('sheet-disabled')).toBeDisabled();
});

test('the inline-end dialog becomes a viewport panel on mobile', async ({
  page,
}) => {
  await page.goto(overlayRecipeStory('dialogs'));
  await page.getByTestId('dialog-canonical-end').tap();

  const surface = page.getByTestId('story-dialog-surface');
  const bounds = await surface.boundingBox();
  const viewport = page.viewportSize();
  expect(bounds).not.toBeNull();
  expect(viewport).not.toBeNull();
  expect(bounds!.x).toBe(0);
  expect(bounds!.width).toBe(viewport!.width);
  expect(bounds!.height).toBe(viewport!.height);
  await expect(surface).toHaveAttribute('data-trn-layout', 'panel');

  await page.getByTestId('story-dialog-close').tap();
  await expect(page.getByTestId('dialog-canonical-end')).toBeFocused();
});

for (const dir of ['ltr', 'rtl'] as const) {
  test(`a toast leaves room for the header's Back button, with its close button away from it (${dir})`, async ({
    page,
  }) => {
    // The app's overlay code reads the direction once, as it starts.
    await page.addInitScript((value) => {
      document.addEventListener('readystatechange', () => {
        document.documentElement.dir = value;
      });
    }, dir);
    await page.goto(overlayRecipeStory('feedback'));
    await page.getByTestId('toast-warning').click();
    const toast = page
      .locator('[data-sonner-toast]')
      .filter({ hasText: 'Canonical warning' });
    const box = (await toast.boundingBox())!;
    const close = (await toast.locator('[data-close-button]').boundingBox())!;
    const width = page.viewportSize()!.width;
    const left = box.x;
    const right = width - box.x - box.width;
    expect(dir === 'ltr' ? [left, right] : [right, left]).toEqual([64, 16]);
    expect(close.x + close.width / 2 > width / 2).toBe(dir === 'ltr');
  });
}
