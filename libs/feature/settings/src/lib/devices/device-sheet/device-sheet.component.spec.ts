import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TrnDialogRef } from '@trinity/components/overlay';
import {
  TrustDevicesService,
  TrustService,
  type DeviceInfo,
} from '@trinity/data-access/trust';
import { DateTimeFormatService } from '@trinity/platform-native';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { fireEvent, render, screen } from '@trinity/testing';
import { MockProvider } from 'ng-mocks';
import { describe, expect, it, vi } from 'vitest';
import { type TrustStatus } from '../device-groups';
import { DeviceSheetComponent } from './device-sheet.component';

const CURRENT: DeviceInfo = {
  id: 'THIS',
  displayName: 'Laptop',
  lastSeenTs: null,
  lastSeenIp: null,
  isCurrent: true,
  isVerified: true,
};
const OTHER: DeviceInfo = {
  id: 'OTHERID',
  displayName: 'Phone',
  lastSeenTs: 1_700_000_000_000,
  lastSeenIp: '203.0.113.7',
  isCurrent: false,
  isVerified: false,
};

async function setup(
  deviceId = OTHER.id,
  list: DeviceInfo[] = [CURRENT, OTHER],
  status: TrustStatus = 'ready',
) {
  const devices = signal(list);
  const close = vi.fn();
  const view = await render(DeviceSheetComponent, {
    inputs: { deviceId },
    providers: [
      provideI18nTesting(['common', 'settings']),
      MockProvider(TrnDialogRef, { close, titleId: 'title' }),
      MockProvider(TrustDevicesService, { devices }),
      MockProvider(TrustService, {
        status: signal(status) as TrustService['status'],
      }),
    ],
  });
  return { ...view, devices, close };
}

describe('DeviceSheetComponent', () => {
  it('shows when and where the device was last used', async () => {
    await setup();

    const when = TestBed.inject(DateTimeFormatService).dateTime(
      1_700_000_000_000,
    );
    expect(screen.getByRole('heading', { name: 'Phone' })).toBeInTheDocument();
    expect(screen.getByText(`Last used ${when}`)).toBeInTheDocument();
    expect(screen.getByText('Not verified')).toBeInTheDocument();
    expect(screen.getByText('Device ID: OTHERID')).toHaveClass('select-text');
    expect(screen.getByText('IP address: 203.0.113.7')).toBeInTheDocument();
  });

  it('leaves out what the server doesn’t say', async () => {
    await setup(OTHER.id, [
      CURRENT,
      { ...OTHER, lastSeenTs: null, lastSeenIp: null },
    ]);

    expect(screen.queryByText(/Last used/)).toBeNull();
    expect(screen.queryByText(/IP address/)).toBeNull();
    expect(screen.getByText('Device ID: OTHERID')).toBeInTheDocument();
  });

  it('strips control and bidi characters from the server’s text', async () => {
    await setup(OTHER.id, [
      CURRENT,
      { ...OTHER, displayName: 'Ph\u202eone', lastSeenIp: '\u200b' },
    ]);

    expect(screen.getByRole('heading', { name: 'Phone' })).toBeInTheDocument();
    expect(screen.queryByText(/IP address/)).toBeNull();
  });

  it('falls back to the cleaned ID when nothing of the name is visible', async () => {
    const id = 'OTHER\u202eID';
    await setup(id, [CURRENT, { ...OTHER, id, displayName: '\u200b' }]);

    expect(
      screen.getByRole('heading', { name: 'OTHERID' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Device ID: OTHERID')).toBeInTheDocument();
  });

  it('says that a device is verified', async () => {
    await setup(OTHER.id, [CURRENT, { ...OTHER, isVerified: true }]);

    expect(screen.getByText('Verified')).toBeInTheDocument();
    expect(screen.queryByText('Not verified')).toBeNull();
  });

  it.each([
    ['device-verify', OTHER.id, [CURRENT, OTHER], 'ready', 'verify'],
    [
      'device-set-up',
      CURRENT.id,
      [{ ...CURRENT, isVerified: false }],
      'needs-setup',
      'set-up-recovery',
    ],
    ['rename-device', OTHER.id, [CURRENT, OTHER], 'ready', 'rename'],
    ['remove-device', OTHER.id, [CURRENT, OTHER], 'ready', 'sign-out'],
  ] as const)(
    'closes with the action of %s',
    async (testId, deviceId, list, status, action) => {
      const { close } = await setup(deviceId, [...list], status);

      fireEvent.click(screen.getByTestId(testId));

      expect(close).toHaveBeenCalledExactlyOnceWith(action);
    },
  );

  it('offers no sign-out for this device', async () => {
    await setup(CURRENT.id);

    expect(screen.getByTestId('rename-device')).toBeInTheDocument();
    expect(screen.queryByTestId('remove-device')).toBeNull();
    expect(screen.queryByTestId('device-verify')).toBeNull();
  });

  it('offers no Verify while this device isn’t verified itself', async () => {
    await setup(OTHER.id, [{ ...CURRENT, isVerified: false }, OTHER]);

    expect(screen.queryByTestId('device-verify')).toBeNull();
    expect(screen.queryByTestId('device-set-up')).toBeNull();
  });

  it('offers Set up recovery for this device on a new account', async () => {
    await setup(CURRENT.id, [{ ...CURRENT, isVerified: false }], 'needs-setup');

    expect(
      screen.getByRole('button', { name: 'Set up recovery' }),
    ).toBeInTheDocument();
    expect(screen.queryByTestId('device-verify')).toBeNull();
  });

  it('closes when the device leaves the list', async () => {
    const { devices, close, fixture } = await setup();

    devices.set([CURRENT]);
    await fixture.whenStable();

    expect(close).toHaveBeenCalledExactlyOnceWith(null);
    // The title stays while the sheet is on its way out.
    expect(screen.getByRole('heading', { name: 'Phone' })).toBeInTheDocument();
  });
});
