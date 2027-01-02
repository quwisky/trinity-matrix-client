import { expect, test } from '@playwright/test';
import {
  DEFAULT_STORYBOOK_THEME_PREVIEW,
  storybookThemeGlobals,
} from './theme-preview.mts';

test('an inset switch row puts its switch below the text when large text leaves no room', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto(
    `/iframe.html?id=components-inset-rows--rows&viewMode=story&globals=${storybookThemeGlobals(DEFAULT_STORYBOOK_THEME_PREVIEW)}`,
  );
  const hint = page.getByText('Asks for your PIN when you come back');
  const control = page.getByRole('switch', { name: 'Lock the app' });
  const isBelowText = async () => {
    const [text, knob] = [
      await hint.boundingBox(),
      await control.boundingBox(),
    ];
    return knob!.y >= text!.y + text!.height;
  };
  await expect(control).toBeVisible();
  expect(await isBelowText()).toBe(false);

  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
  });

  await expect.poll(isBelowText).toBe(true);
});
