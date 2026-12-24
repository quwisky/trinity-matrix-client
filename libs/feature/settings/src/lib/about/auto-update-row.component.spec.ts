import { screen, waitFor } from '@testing-library/angular';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { desktopBridgeFixture, render } from '@trinity/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AutoUpdateRowComponent } from './auto-update-row.component';

type BridgeHost = { trinityDesktop?: unknown };
type SetOutcome =
  { kind: 'completed' } | { kind: 'rejected'; diagnostic: { code: string } };

describe('AutoUpdateRowComponent', () => {
  afterEach(() => {
    delete (globalThis as BridgeHost).trinityDesktop;
  });

  async function setup(
    state: { available: boolean; enabled: boolean } | null,
    outcome: SetOutcome = { kind: 'completed' },
  ) {
    const set = vi.fn(async (): Promise<SetOutcome> => outcome);
    if (state) {
      (globalThis as BridgeHost).trinityDesktop = desktopBridgeFixture({
        capabilities: { autoUpdate: { get: async () => state, set } },
      });
    }
    const view = await render(AutoUpdateRowComponent, {
      providers: [provideI18nTesting(['common', 'settings'])],
    });
    await view.fixture.whenStable();
    return { ...view, set };
  }

  const toggle = (container: HTMLElement) =>
    container.querySelector<HTMLInputElement>(
      '[data-testid="auto-update-toggle"] input[role="switch"]',
    );

  it('renders nothing without the desktop bridge', async () => {
    const { container } = await setup(null);
    expect(container.textContent?.trim()).toBe('');
  });

  it('renders nothing on an install that does not update itself', async () => {
    const { container } = await setup({ available: false, enabled: true });
    expect(container.textContent?.trim()).toBe('');
  });

  it('shows the saved value and saves a change', async () => {
    const { container, set } = await setup({ available: true, enabled: true });
    await waitFor(() => expect(toggle(container)?.checked).toBe(true));
    expect(screen.getByText('Download updates automatically')).toBeTruthy();

    toggle(container)?.click();
    expect(set).toHaveBeenCalledExactlyOnceWith(false);
    await waitFor(() => expect(toggle(container)?.checked).toBe(false));
  });

  it('reverts the switch and shows an error when the save is rejected', async () => {
    const { container } = await setup(
      { available: true, enabled: true },
      {
        kind: 'rejected',
        diagnostic: { code: 'auto-update-prefs-write-failed' },
      },
    );
    await waitFor(() => expect(toggle(container)).not.toBeNull());
    toggle(container)?.click();

    expect(
      await screen.findByText('This choice could not be saved.'),
    ).toBeTruthy();
    await waitFor(() => expect(toggle(container)?.checked).toBe(true));
  });
});
