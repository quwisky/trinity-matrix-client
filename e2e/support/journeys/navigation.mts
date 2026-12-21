import { expect, type Locator, type Page } from '@playwright/test';

export type Activate = (control: Locator) => Promise<void>;

const click: Activate = async (control) => {
  await control.click();
};

/** Drive the shared rooms-to-settings journey and verify the web modal rendered. */
export async function openSettingsFromRooms(
  page: Page,
  activate: Activate = click,
): Promise<void> {
  // Login first lands on the legacy `/rooms` spelling, then Workspace replaces it with
  // the canonical Account-qualified URL. Capture only after that startup repair settles;
  // otherwise opening the modal races the replace navigation and makes an unchanged URL
  // look as if Settings rewrote it.
  await expect(page).toHaveURL(
    (url) =>
      url.pathname.startsWith('/rooms') && url.searchParams.has('account'),
    { timeout: 20_000 },
  );
  const currentUrl = page.url();
  // By test id: the dialog's name is translated.
  const dialog = page.getByTestId('settings-dialog');
  if (!(await dialog.isVisible())) {
    await activate(page.getByTestId('open-settings'));
  }
  await expect(dialog).toBeVisible({
    timeout: 20_000,
  });
  await expect(page).toHaveURL(currentUrl);
}

/** Open Settings and choose one section without changing the current web URL. */
export async function openSettingsSection(
  page: Page,
  section: string,
): Promise<void> {
  await openSettingsFromRooms(page);
  await page.getByTestId(`settings-nav-${section}`).click();
  await expect(page.getByTestId('settings-detail')).not.toBeEmpty();
}

/** Close the web settings modal and wait until its focus trap is gone. */
export async function closeSettings(page: Page): Promise<void> {
  await page.getByTestId('close-settings').click();
  await expect(page.getByTestId('settings-dialog')).toBeHidden();
}

/**
 * Open the Needs attention list from the account bar's shield, once it counts at least one
 * item (without one the shield opens System status instead).
 */
export async function openNeedsAttention(page: Page): Promise<Locator> {
  const shield = page.getByTestId('open-system-status');
  await expect(shield).toHaveAccessibleName(/needs? attention$/, {
    timeout: 30_000,
  });
  await shield.click();
  const list = page.getByRole('dialog', { name: 'Needs attention' });
  await expect(list).toBeVisible();
  return list;
}

/**
 * Open System Status from the rooms shell: the account bar's shield, or the room overflow
 * menu on a phone's room page, through the Needs attention list when it counts items.
 */
export async function openSystemStatusFromRooms(page: Page): Promise<void> {
  // The list stays rendered while a phone's room slides over it.
  await expect(page.locator('[data-pane-slide]')).toHaveCount(0);
  const shield = page.getByTestId('open-system-status');
  if (await shield.isVisible()) {
    await shield.click();
  } else {
    // Reads "Needs attention" and opens the list while it has items, as the shield does.
    await page.getByTestId('room-actions-overflow').click();
    await page.getByTestId('overflow-open-system-status').click();
  }
  await expect(
    page.getByRole('dialog', { name: /^(System status|Needs attention)$/ }),
  ).toBeVisible();
  const list = page.getByRole('dialog', { name: 'Needs attention' });
  if (await list.isVisible()) {
    // The footer and the limited-features card both close the list, then open System status.
    await list
      .getByRole('button', { name: 'System status', exact: true })
      .first()
      .click();
  }
}
