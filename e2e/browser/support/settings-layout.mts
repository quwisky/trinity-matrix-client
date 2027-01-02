import type { Locator, Page } from '@playwright/test';

export interface SettingsLayoutMetrics {
  readonly directoryWidth: number;
  readonly directoryIconWidth: number;
  readonly directoryLabelFontSize: number;
  readonly detailStartsAfterDirectory: boolean;
  readonly detailOverflowY: string;
  readonly directoryOverflowY: string;
  readonly horizontalOverflow: number;
  readonly titleFontSize: number;
  readonly titleLineHeight: number;
}

/** Read geometry that belongs to the public settings frame rather than a domain panel. */
export async function settingsLayoutMetrics(
  page: Page,
  {
    rootTestId,
    directoryTestId,
    detailTestId,
  }: {
    readonly rootTestId: string;
    readonly directoryTestId: string;
    readonly detailTestId: string;
  },
): Promise<SettingsLayoutMetrics> {
  // A centred dialog scales in through its shell; measure the settled frame, not a
  // mid-entrance one.
  await page
    .getByTestId(rootTestId)
    .evaluate((root) =>
      Promise.all(
        (
          root.closest('[data-testid="dialog-surface"]')?.getAnimations() ?? []
        ).map((animation) => animation.finished),
      ),
    );
  return page.getByTestId(rootTestId).evaluate(
    (root, { directoryTestId, detailTestId }) => {
      const title = root.querySelector<HTMLElement>(
        '.settings-layout__column h1',
      );
      const directory = root.querySelector<HTMLElement>(
        `[data-testid="${directoryTestId}"]`,
      );
      const detail = root.querySelector<HTMLElement>(
        `[data-testid="${detailTestId}"]`,
      );
      const icon = directory?.querySelector<HTMLElement>('trn-icon');
      const label = directory?.querySelector<HTMLElement>(
        '.settings-layout__nav-label',
      );
      if (!title || !directory || !detail || !icon || !label) {
        throw new Error('shared settings frame geometry is incomplete');
      }

      const directoryBox = directory.getBoundingClientRect();
      const detailBox = detail.getBoundingClientRect();
      const iconBox = icon.getBoundingClientRect();
      const titleStyle = getComputedStyle(title);
      const labelStyle = getComputedStyle(label);
      const directoryStyle = getComputedStyle(directory);
      const detailStyle = getComputedStyle(detail);
      return {
        directoryWidth: directoryBox.width,
        directoryIconWidth: iconBox.width,
        directoryLabelFontSize: Number.parseFloat(labelStyle.fontSize),
        detailStartsAfterDirectory: detailBox.left >= directoryBox.right - 1,
        detailOverflowY: detailStyle.overflowY,
        directoryOverflowY: directoryStyle.overflowY,
        horizontalOverflow: root.scrollWidth - root.clientWidth,
        titleFontSize: Number.parseFloat(titleStyle.fontSize),
        titleLineHeight: Number.parseFloat(titleStyle.lineHeight),
      };
    },
    { directoryTestId, detailTestId },
  );
}

/** The furthest that `surface`, or anything in it, scrolls sideways. */
export const sidewaysScroll = (surface: Locator): Promise<number> =>
  surface.evaluate((root) =>
    Math.max(
      0,
      ...[root, ...root.querySelectorAll('*')]
        .filter((element) =>
          /^(auto|scroll)$/.test(getComputedStyle(element).overflowX),
        )
        .map((element) => element.scrollWidth - element.clientWidth),
    ),
  );

/** How much wider than itself a card's content is: a card clips it instead of scrolling. */
export const cardOverflow = (pane: Locator): Promise<number> =>
  pane.evaluate((root) =>
    Math.max(
      0,
      ...[...root.querySelectorAll('[trnInsetGroup]')].map(
        ({ scrollWidth, clientWidth }) => scrollWidth - clientWidth,
      ),
    ),
  );

/** How far text runs past the sides of `pane`; text that wraps does not. */
export async function textOverrun(
  value: Locator,
  pane: Locator,
): Promise<number> {
  const paneBox = (await pane.boundingBox())!;
  const text = await value.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const { left, right } = range.getBoundingClientRect();
    return { left, right };
  });
  return Math.max(
    paneBox.x - text.left,
    text.right - (paneBox.x + paneBox.width),
  );
}
