import {
  AppSettingsService,
  type NotificationPreviewSetting,
} from '@trinity/platform-native';
import { HostLifecycleService } from '@trinity/runtime/host';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { fireEvent, render, screen } from '@trinity/testing';
import { MockProvider } from 'ng-mocks';
import { EMPTY, of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { AppLockNotificationNotesComponent } from './app-lock-notification-notes.component';

async function setup(
  options: {
    /** Whether the host can open its settings (iOS and Android). */
    available?: boolean;
    /** What iOS's Show Previews is set to. */
    previews?: NotificationPreviewSetting | null;
  } = {},
) {
  const appSettings = {
    available: options.available ?? true,
    openNotificationSettings: vi.fn(() => of(true)),
    previewSetting: vi.fn(() => of(options.previews ?? null)),
  };
  await render(AppLockNotificationNotesComponent, {
    providers: [
      provideI18nTesting(['common', 'settings']),
      MockProvider(AppSettingsService, appSettings),
      MockProvider(HostLifecycleService, { events: EMPTY }),
    ],
  });
  return appSettings;
}

describe('AppLockNotificationNotesComponent', () => {
  it('opens the notification settings', async () => {
    const appSettings = await setup();

    fireEvent.click(
      screen.getByRole('button', { name: 'Open notification settings' }),
    );

    expect(appSettings.openNotificationSettings).toHaveBeenCalledOnce();
  });

  it('says when iOS shows previews on the lock screen', async () => {
    await setup({ previews: 'always' });

    expect(screen.getByTestId('app-lock-text-previews')).toHaveTextContent(
      'Your iPhone currently shows previews on the lock screen. Set Show Previews to When Unlocked.',
    );
  });

  it.each(['when-unlocked', 'never', null] as const)(
    'says nothing when Show Previews is %s',
    async (previews) => {
      await setup({ previews });

      expect(screen.queryByTestId('app-lock-text-previews')).toBeNull();
    },
  );

  it('offers no settings link, and reads no setting, where the host can’t open its settings', async () => {
    const appSettings = await setup({ available: false });

    expect(screen.queryByRole('button')).toBeNull();
    expect(appSettings.previewSetting).not.toHaveBeenCalled();
  });
});
