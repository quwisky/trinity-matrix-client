import { type Type } from '@angular/core';
import { TrnDialogRef } from '@trinity/components/overlay';
import {
  AppSettingsService,
  type NotificationPreviewSetting,
} from '@trinity/platform-native';
import { HostLifecycleService } from '@trinity/runtime/host';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { fireEvent, render, screen } from '@trinity/testing';
import { MockProvider } from 'ng-mocks';
import { Subject, of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { AppLockNotificationNotesComponent } from '../../security/app-lock-group/app-lock-notification-notes.component';
import { ChoiceSheetComponent, type Choice } from './choice-sheet.component';

type LifecycleEvent = { kind: 'active' } | { kind: 'background' };

const CHOICES: readonly Choice[] = [
  {
    value: 'show',
    label: 'Show',
    description: 'Notifications show the message.',
    testId: 'text-show',
  },
  { value: 'hide', label: 'Hide', testId: 'text-hide' },
];

async function setup(
  options: {
    footer?: Type<unknown>;
    choices?: readonly Choice[];
    current?: string;
    /** What each read of iOS's Show Previews answers, in order. */
    previews?: NotificationPreviewSetting[];
  } = {},
) {
  const close = vi.fn();
  const lifecycle = new Subject<LifecycleEvent>();
  const previews = options.previews ?? [];
  const previewSetting = vi.fn(() => of(previews.shift() ?? null));
  const { fixture } = await render(ChoiceSheetComponent, {
    inputs: {
      title: 'Notification text',
      choices: options.choices ?? CHOICES,
      current: options.current ?? 'show',
      ...(options.footer ? { footer: options.footer } : {}),
    },
    providers: [
      provideI18nTesting(['common', 'settings']),
      MockProvider(TrnDialogRef, { close, titleId: 'title' }),
      MockProvider(AppSettingsService, { available: true, previewSetting }),
      MockProvider(HostLifecycleService, { events: lifecycle }),
    ],
  });
  return { close, fixture, lifecycle, previewSetting };
}

describe('ChoiceSheetComponent', () => {
  it('names each choice by its label and describes it', async () => {
    await setup();

    expect(screen.getByRole('heading')).toHaveTextContent('Notification text');
    const show = screen.getByRole('button', { name: 'Show' });
    expect(show).toBe(screen.getByTestId('text-show'));
    expect(show).toHaveAccessibleDescription('Notifications show the message.');
    expect(screen.getByRole('button', { name: 'Hide' })).not.toHaveAttribute(
      'aria-describedby',
    );
  });

  it('marks the current choice', async () => {
    await setup();

    const current = screen.getByTestId('text-show');
    expect(current).toHaveAttribute('aria-current', 'true');
    expect(current.querySelector('trn-icon')).not.toBeNull();
    const other = screen.getByTestId('text-hide');
    expect(other).not.toHaveAttribute('aria-current');
    expect(other.querySelector('trn-icon')).toBeNull();
  });

  it('draws the dot of a choice before its label', async () => {
    await setup({
      choices: [
        {
          value: 'away',
          label: 'Away',
          dotClass: 'bg-warning',
          testId: 'away',
        },
      ],
      current: 'online',
    });

    const dot = screen.getByTestId('away').querySelector('.bg-warning');
    expect(dot).toHaveAttribute('aria-hidden', 'true');
    expect(dot?.nextElementSibling).toHaveTextContent('Away');
  });

  it('closes with the pressed choice', async () => {
    const { close } = await setup();

    fireEvent.click(screen.getByTestId('text-hide'));

    expect(close).toHaveBeenCalledExactlyOnceWith('hide');
  });

  it('shows the preview note and the settings link for notification text on a phone', async () => {
    await setup({
      footer: AppLockNotificationNotesComponent,
      previews: ['always'],
    });
    expect(screen.getByTestId('app-lock-text-previews')).toBeTruthy();
    expect(screen.getByTestId('app-lock-notification-settings')).toBeTruthy();
  });

  it('shows neither for any other choice', async () => {
    const { previewSetting } = await setup({ previews: ['always'] });

    expect(screen.queryByTestId('app-lock-text-previews')).toBeNull();
    expect(screen.queryByTestId('app-lock-notification-settings')).toBeNull();
    expect(previewSetting).not.toHaveBeenCalled();
  });

  it('reads the preview setting again when the app comes back', async () => {
    const { fixture, lifecycle, previewSetting } = await setup({
      footer: AppLockNotificationNotesComponent,
      previews: ['always', 'when-unlocked'],
    });
    expect(screen.getByTestId('app-lock-text-previews')).toBeTruthy();

    lifecycle.next({ kind: 'background' });
    expect(previewSetting).toHaveBeenCalledOnce();
    lifecycle.next({ kind: 'active' });
    await fixture.whenStable();

    expect(previewSetting).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId('app-lock-text-previews')).toBeNull();
  });
});
