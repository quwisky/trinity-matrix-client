import { signal } from '@angular/core';
import { TrnDialogRef } from '@trinity/components/overlay';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { fireEvent, render, screen } from '@trinity/testing';
import { type PresenceState } from '@trinity/util/matrix';
import { MockProvider } from 'ng-mocks';
import { describe, expect, it, vi } from 'vitest';
import { OwnPresenceEditor } from '../own-presence-editor';
import { AvailabilitySheetComponent } from './availability-sheet.component';

async function setup(selected: PresenceState = 'online') {
  const choose = vi.fn();
  const close = vi.fn();
  await render(AvailabilitySheetComponent, {
    providers: [
      provideI18nTesting(['common', 'settings']),
      MockProvider(TrnDialogRef, { close, titleId: 'title' }),
      MockProvider(OwnPresenceEditor, {
        selectedState: signal(selected),
        choose,
      }),
    ],
  });
  return { choose, close };
}

describe('AvailabilitySheetComponent', () => {
  it('offers each availability with its description', async () => {
    await setup();

    const expected = [
      ['presence-online', 'Online', 'Shown as active.'],
      ['presence-unavailable', 'Away', 'Shown as idle.'],
      ['presence-offline', 'Offline', 'You still get messages.'],
    ];
    for (const [testId, name, description] of expected) {
      const row = screen.getByRole('button', { name });
      expect(row).toBe(screen.getByTestId(testId));
      expect(row).toHaveAccessibleDescription(description);
    }
  });

  it('marks the current one', async () => {
    await setup('unavailable');

    const current = screen.getByTestId('presence-unavailable');
    expect(current).toHaveAttribute('aria-current', 'true');
    expect(current.querySelector('trn-icon')).not.toBeNull();
    for (const testId of ['presence-online', 'presence-offline']) {
      const row = screen.getByTestId(testId);
      expect(row).not.toHaveAttribute('aria-current');
      expect(row.querySelector('trn-icon')).toBeNull();
    }
  });

  it('applies a tapped one and closes', async () => {
    const { choose, close } = await setup();

    fireEvent.click(screen.getByTestId('presence-offline'));

    expect(choose).toHaveBeenCalledExactlyOnceWith('offline');
    expect(close).toHaveBeenCalledOnce();
  });

  it('closes without a write when the current one is tapped', async () => {
    const { choose, close } = await setup();

    fireEvent.click(screen.getByTestId('presence-online'));

    expect(choose).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledOnce();
  });
});
