import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  AA_NORMAL_TEXT,
  measureContrast,
  resolveTokenSrgb,
} from '../../browser/support/contrast.mts';
import {
  DISABLED_READABILITY,
  disabledContrast,
  disabledPairContrast,
  expectContrast,
} from './catalog-accessibility.mts';
import {
  formatAxeResults,
  runAxe,
  type AxeScan,
} from '../../browser/support/axe.mts';
import {
  DEFAULT_STORYBOOK_THEME_PREVIEW,
  STORYBOOK_THEME_PREVIEWS,
  expectStorybookThemeRoot,
  storybookThemeGlobals,
} from './theme-preview.mts';

const CATALOG_STORY =
  '/iframe.html?id=components-control-recipe-matrix--complete-catalog&viewMode=story';

const pickerStory = (storyId: string) =>
  `/iframe.html?id=components-picker--${storyId}&viewMode=story&globals=${storybookThemeGlobals(DEFAULT_STORYBOOK_THEME_PREVIEW)}`;

/** A button draws its ring as a shadow; a text field draws the composer's inset outline. */
async function expectFocusRing(control: Locator): Promise<void> {
  await control.focus();
  await expect(control).toBeFocused();
  await expect
    .poll(() =>
      control.evaluate((element) => {
        const style = getComputedStyle(element);
        return (
          style.boxShadow !== 'none' ||
          (style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0)
        );
      }),
    )
    .toBe(true);
}

for (const preview of STORYBOOK_THEME_PREVIEWS) {
  test(`${preview.theme.id} ${preview.mode.id} Controls catalog is complete and accessible`, async ({
    page,
  }) => {
    await page.goto(
      `${CATALOG_STORY}&globals=${storybookThemeGlobals(preview)}`,
    );
    const catalog = page.getByTestId('complete-controls-catalog');
    await expect(catalog).toBeVisible();
    await expectStorybookThemeRoot(page, preview);
    await expect(page.getByRole('alert')).toHaveText(
      /No camera was found on this device/u,
    );
    await expect(
      catalog
        .getByTestId('picker-grid')
        .getByRole('button', { name: 'grinning face', exact: true })
        .last(),
    ).toBeVisible();

    // Axe cannot resolve tokenized contrast on the aria-hidden checkbox glyphs, and its
    // caption rule cannot infer that the muted QR camera preview contains no audio. Both
    // are checked explicitly below; the rest of the story remains inside the Axe scan.
    const scan = await runAxe(page, [
      'trn-checkbox > span[aria-hidden="true"]',
      'trn-qr-scanner video',
    ]);
    expect(formatAxeResults(scan.violations)).toEqual([]);
    expect(formatAxeResults(scan.incomplete)).toEqual([]);

    for (const testId of [
      'catalog-button-primary-solid',
      'catalog-button-secondary-solid',
      'catalog-button-danger-solid',
      'catalog-button-primary-outline',
      'catalog-button-secondary-ghost',
      'catalog-button-danger-link',
    ]) {
      expect(
        (await measureContrast(page, testId)).ratio,
        testId,
      ).toBeGreaterThanOrEqual(AA_NORMAL_TEXT);
    }

    const canvas = page.locator('body');
    for (const testId of [
      'catalog-checkbox-checked',
      'catalog-checkbox-indeterminate',
    ]) {
      await expectContrast(
        page.getByTestId(testId).locator(':scope > span'),
        'backgroundColor',
        canvas,
        'backgroundColor',
        3,
      );
    }
    await expectContrast(
      page.getByTestId('catalog-checkbox-rest').locator(':scope > span'),
      'borderColor',
      canvas,
      'backgroundColor',
      3,
    );
    await expectContrast(
      page.getByTestId('catalog-switch-checked').locator(':scope > span'),
      'backgroundColor',
      canvas,
      'backgroundColor',
      3,
    );
    const radioIndicator = page
      .getByTestId('catalog-radio-list')
      .locator('label')
      .first()
      .locator('span[aria-hidden="true"]');
    for (const [control, property] of [
      [radioIndicator, 'borderColor'],
      [page.getByTestId('catalog-input-md'), 'borderColor'],
      [page.getByTestId('catalog-textarea-md'), 'borderColor'],
      [
        page.getByTestId('catalog-select-md').getByRole('combobox'),
        'borderColor',
      ],
      [
        page.getByTestId('catalog-switch-rest').locator(':scope > span'),
        'backgroundColor',
      ],
      [
        page.getByTestId('catalog-radio-segmented').getByRole('radiogroup'),
        'borderColor',
      ],
    ] as const) {
      await expectContrast(control, property, canvas, 'backgroundColor', 3);
    }

    const focusButton = page.getByTestId('catalog-button-primary-outline');
    const focusInput = page.getByTestId('catalog-input-md');
    for (const control of [focusButton, focusInput]) {
      await expectFocusRing(control);
      await expectContrast(
        control,
        '--trinity-focus-ring',
        canvas,
        'backgroundColor',
        3,
      );
    }

    // A disabled solid primary or danger button draws its state with the disabled roles, not
    // a fade; a solid secondary, outline, ghost or link button keeps the fade.
    for (const testId of [
      'catalog-button-loading',
      'catalog-button-unavailable',
    ]) {
      expect(
        await disabledContrast(page, testId, canvas),
        testId,
      ).toBeGreaterThanOrEqual(AA_NORMAL_TEXT);
    }
    for (const testId of [
      'catalog-button-disabled',
      'catalog-button-readonly',
      'catalog-input-disabled',
    ]) {
      expect(
        await disabledContrast(page, testId, canvas),
        testId,
      ).toBeGreaterThanOrEqual(DISABLED_READABILITY);
    }
    const disabledCheckbox = page
      .getByTestId('catalog-checkbox-disabled')
      .locator(':scope > span');
    expect(
      await disabledContrast(page, disabledCheckbox, canvas),
      'disabled checkbox',
    ).toBeGreaterThanOrEqual(DISABLED_READABILITY);
    const disabledSwitchTrack = page
      .getByTestId('catalog-switch-disabled')
      .locator(':scope > span');
    expect(
      await disabledPairContrast(
        disabledSwitchTrack.locator(':scope > span'),
        'backgroundColor',
        disabledSwitchTrack,
        'backgroundColor',
        disabledSwitchTrack,
        canvas,
      ),
      'disabled switch',
    ).toBeGreaterThanOrEqual(DISABLED_READABILITY);
    const disabledRadioOption = page
      .getByTestId('catalog-radio-disabled')
      .locator('label')
      .first();
    expect(
      await disabledPairContrast(
        disabledRadioOption.locator('span[aria-hidden="true"] > span'),
        'backgroundColor',
        canvas,
        'backgroundColor',
        disabledRadioOption,
        canvas,
      ),
      'disabled radio',
    ).toBeGreaterThanOrEqual(DISABLED_READABILITY);
    expect(
      await disabledContrast(
        page,
        page.getByTestId('catalog-select-disabled').getByRole('combobox'),
        canvas,
      ),
      'disabled select',
    ).toBeGreaterThanOrEqual(DISABLED_READABILITY);
    expect(
      await disabledContrast(page, 'catalog-textarea-disabled', canvas),
      'disabled textarea',
    ).toBeGreaterThanOrEqual(DISABLED_READABILITY);

    await expect(page.getByTestId('catalog-button-loading')).toHaveAttribute(
      'aria-busy',
      'true',
    );
    await expect(page.getByTestId('catalog-button-loading')).toBeDisabled();
    await expect(page.getByTestId('catalog-button-disabled')).toBeDisabled();
    await expect(page.getByTestId('catalog-button-readonly')).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    await expect(
      page.getByTestId('catalog-button-readonly'),
    ).toHaveAccessibleName(
      'Archive this room with a deliberately long translated label',
    );

    await expect(
      page.getByTestId('catalog-checkbox-indeterminate').getByRole('checkbox'),
    ).toHaveAttribute('aria-checked', 'mixed');
    await expect(
      page.getByTestId('catalog-checkbox-invalid').getByRole('checkbox'),
    ).toHaveAttribute('aria-invalid', 'true');
    await expect(
      page.getByTestId('catalog-checkbox-disabled').getByRole('checkbox'),
    ).toBeDisabled();
    await expect(
      page.getByTestId('catalog-switch-disabled').getByRole('switch'),
    ).toBeDisabled();
    await expect(
      page.getByTestId('catalog-radio-disabled').getByRole('radio').first(),
    ).toBeDisabled();

    const select = page.getByTestId('catalog-select-md').getByRole('combobox');
    await select.click();
    await expect(
      page.getByRole('option', { name: /Comfortable with/u }),
    ).toBeVisible();
    await select.press('Escape');
    await expect(select).toBeFocused();
    await expect(
      page.getByTestId('catalog-select-disabled').getByRole('combobox'),
    ).toBeDisabled();

    await expect(page.getByTestId('catalog-input-readonly')).toHaveAttribute(
      'readonly',
      '',
    );
    await expect(page.getByTestId('catalog-input-disabled')).toBeDisabled();
    await expect(page.getByTestId('catalog-textarea-invalid')).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    await expect(page.getByTestId('catalog-textarea-disabled')).toBeDisabled();

    const cameraPreview = page
      .getByTestId('catalog-qr-scanner')
      .locator('video');
    await expect(cameraPreview).toHaveAttribute('muted', '');
    await expect(cameraPreview).toHaveAccessibleName(
      'Camera preview for scanning a QR code',
    );

    const hoverButton = page.getByTestId('catalog-button-secondary-ghost');
    await hoverButton.hover();
    const hoverSurface = await resolveTokenSrgb(
      page,
      'catalog-button-secondary-ghost',
      '--secondary',
    );
    await expect
      .poll(
        async () =>
          (await measureContrast(page, 'catalog-button-secondary-ghost'))
            .background,
      )
      .toEqual(hoverSurface);
    await page.mouse.down();
    await expect
      .poll(() =>
        hoverButton.evaluate((element) => getComputedStyle(element).translate),
      )
      .not.toBe('none');
    await page.mouse.up();

    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(await page.evaluate(() => window.innerWidth));
  });
}

for (const [state, storyId, message] of [
  ['starting', 'qr-scanner-starting', 'Opening the camera…'],
  ['scanning', 'qr-scanner-scanning', 'Point the camera at the QR code.'],
] as const) {
  for (const preview of STORYBOOK_THEME_PREVIEWS) {
    test(`QR scanner ${state} state remains accessible in ${preview.theme.id} ${preview.mode.id}`, async ({
      page,
    }) => {
      await page.goto(
        `/iframe.html?id=components-control-recipe-matrix--${storyId}&viewMode=story&globals=${storybookThemeGlobals(preview)}`,
      );
      await expectStorybookThemeRoot(page, preview);
      await expect(page.getByRole('status')).toHaveText(message);
      const previewVideo = page
        .getByTestId('catalog-qr-state')
        .locator('video');
      await expect(previewVideo).toHaveAttribute('muted', '');
      await expect(previewVideo).toHaveAccessibleName(
        'Camera preview for scanning a QR code',
      );
      const scan = await runAxe(page, ['trn-qr-scanner video']);
      expect(formatAxeResults(scan.violations)).toEqual([]);
      expect(formatAxeResults(scan.incomplete)).toEqual([]);
    });
  }
}

test('Controls catalog retains compact density', async ({ page }) => {
  await page.goto(
    `${CATALOG_STORY}&globals=${storybookThemeGlobals(DEFAULT_STORYBOOK_THEME_PREVIEW, 'compact')}`,
  );
  await expect(page.getByTestId('complete-controls-catalog')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-density', 'compact');

  const medium = await page.getByTestId('catalog-input-md').boundingBox();
  const large = await page.getByTestId('catalog-input-lg').boundingBox();
  expect(medium).not.toBeNull();
  expect(large).not.toBeNull();
  expect(medium!.height).toBeLessThan(large!.height);
});

/** Axe cannot tell a colour under the clear layer that an open skin tone menu lays over the picker. */
async function outsideClearLayer(
  page: Page,
  nodes: AxeScan['incomplete'][number]['nodes'],
) {
  const covered = await page.evaluate(
    (selectors) => {
      const layer = document.querySelector<HTMLElement>(
        '[data-testid="picker-tone-backdrop"]',
      );
      return selectors.map((selector) => {
        const element = document.querySelector(selector);
        return (
          !!layer?.offsetParent?.contains(element) &&
          !element?.closest('[role="menu"]')
        );
      });
    },
    nodes.map(({ target }) => String(target[0])),
  );
  return nodes.filter((_, index) => !covered[index]);
}

// Every Theme and Mode already scans the picker inside the complete catalog above, so its
// other states run once, in the default preview.
for (const [state, storyId, role, name] of [
  ['recent and custom emoji', 'panel', 'heading', 'Your emoji'],
  ['a phone sheet', 'sheet', 'heading', 'Your emoji'],
  ['search results', 'search', 'button', 'party popper'],
  ['the skin tone menu', 'skin-tones', 'menu', 'Skin tone: thumbs up'],
] as const) {
  test(`picker with ${state} is accessible`, async ({ page }) => {
    await page.goto(pickerStory(storyId));
    await expect(page.getByRole(role, { name, exact: true })).toBeVisible();
    await expectStorybookThemeRoot(page, DEFAULT_STORYBOOK_THEME_PREVIEW);
    const scan = await runAxe(page);
    expect(formatAxeResults(scan.violations)).toEqual([]);
    const incomplete = await Promise.all(
      scan.incomplete.map(async (result) =>
        result.id === 'color-contrast'
          ? { ...result, nodes: await outsideClearLayer(page, result.nodes) }
          : result,
      ),
    );
    expect(formatAxeResults(incomplete)).toEqual([]);
  });
}

test("picker shows the account's recent emoji first, in order", async ({
  page,
}) => {
  await page.goto(pickerStory('panel'));
  const sections = page.getByTestId('picker-grid').getByRole('group');
  await expect(sections.first()).toHaveAccessibleName('Frequently Used');
  const recent = sections.first().getByRole('button');
  for (const [index, name] of [
    'party popper',
    'rocket',
    'thumbs up',
  ].entries()) {
    await expect(recent.nth(index)).toHaveAccessibleName(name);
  }
});
