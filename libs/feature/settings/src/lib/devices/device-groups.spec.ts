import { describe, expect, it } from 'vitest';
import type { DeviceInfo } from '@trinity/data-access/trust';
import {
  checkNoteKey,
  deviceName,
  groupDevices,
  trustActionFor,
  type TrustStatus,
} from './device-groups';

function device(id: string, overrides: Partial<DeviceInfo> = {}): DeviceInfo {
  return {
    id,
    displayName: id,
    lastSeenTs: null,
    lastSeenIp: null,
    isCurrent: false,
    isVerified: false,
    ...overrides,
  };
}

const THIS_VERIFIED = device('THIS', { isCurrent: true, isVerified: true });
const THIS_UNVERIFIED = device('THIS', { isCurrent: true, isVerified: false });
const OTHER_VERIFIED = device('OV', { isVerified: true });
const OTHER_UNVERIFIED = device('OU', { isVerified: false });

describe('groupDevices', () => {
  it('keeps the service order within each group', () => {
    const groups = groupDevices([
      device('U1'),
      OTHER_VERIFIED,
      device('U2'),
      device('V2', { isVerified: true }),
    ]);

    expect(groups.toCheck.map((d) => d.id)).toEqual(['U1', 'U2']);
    expect(groups.others.map((d) => d.id)).toEqual(['OV', 'V2']);
  });

  it('puts this device in current, not in toCheck, when it is verified', () => {
    const groups = groupDevices([OTHER_UNVERIFIED, THIS_VERIFIED]);

    expect(groups.current).toBe(THIS_VERIFIED);
    expect(groups.toCheck).toEqual([OTHER_UNVERIFIED]);
    expect(groups.others).toEqual([]);
  });

  it('never puts this device in toCheck, also when it is not verified', () => {
    const groups = groupDevices([THIS_UNVERIFIED, OTHER_UNVERIFIED]);

    expect(groups.current).toBe(THIS_UNVERIFIED);
    expect(groups.toCheck).toEqual([OTHER_UNVERIFIED]);
    expect(groups.others).toEqual([]);
  });

  it('has no current device when none is flagged as this device', () => {
    const groups = groupDevices([OTHER_VERIFIED, OTHER_UNVERIFIED]);

    expect(groups.current).toBeNull();
    expect(groups.toCheck).toEqual([OTHER_UNVERIFIED]);
    expect(groups.others).toEqual([OTHER_VERIFIED]);
  });
});

describe('trustActionFor', () => {
  const statuses: readonly TrustStatus[] = [
    'unknown',
    'ready',
    'needs-setup',
    'needs-recovery',
    'needs-verification',
  ];

  it.each(statuses)('returns null for a verified device (%s)', (status) => {
    expect(trustActionFor(OTHER_VERIFIED, THIS_VERIFIED, status)).toBeNull();
    expect(trustActionFor(THIS_VERIFIED, THIS_VERIFIED, status)).toBeNull();
  });

  it('offers recovery set-up for this unverified device when setup is needed', () => {
    expect(
      trustActionFor(THIS_UNVERIFIED, THIS_UNVERIFIED, 'needs-setup'),
    ).toBe('set-up-recovery');
  });

  it.each<TrustStatus>(['needs-recovery', 'needs-verification', 'unknown'])(
    'offers verify for this unverified device (%s)',
    (status) => {
      expect(trustActionFor(THIS_UNVERIFIED, THIS_UNVERIFIED, status)).toBe(
        'verify',
      );
    },
  );

  it.each(statuses)(
    'offers verify for another unverified device from this verified device (%s)',
    (status) => {
      expect(trustActionFor(OTHER_UNVERIFIED, THIS_VERIFIED, status)).toBe(
        'verify',
      );
    },
  );

  it('offers Verify for this device while it is unverified and ready', () => {
    expect(trustActionFor(THIS_UNVERIFIED, THIS_UNVERIFIED, 'ready')).toBe(
      'verify',
    );
  });

  it.each(statuses)(
    'offers nothing for another unverified device while this one is not verified (%s)',
    (status) => {
      expect(
        trustActionFor(OTHER_UNVERIFIED, THIS_UNVERIFIED, status),
      ).toBeNull();
      expect(trustActionFor(OTHER_UNVERIFIED, null, status)).toBeNull();
    },
  );
});

describe('checkNoteKey', () => {
  it('uses the note when this device is verified', () => {
    expect(checkNoteKey(THIS_VERIFIED, 'ready')).toBe(
      'settings.devices.checkNote',
    );
  });

  it('asks for recovery set-up first when this device needs it', () => {
    expect(checkNoteKey(THIS_UNVERIFIED, 'needs-setup')).toBe(
      'settings.devices.checkSetUpFirst',
    );
  });

  it('asks to verify this device first in every other case', () => {
    expect(checkNoteKey(THIS_UNVERIFIED, 'needs-verification')).toBe(
      'settings.devices.checkVerifyFirst',
    );
    expect(checkNoteKey(null, 'unknown')).toBe(
      'settings.devices.checkVerifyFirst',
    );
  });
});

describe('deviceName', () => {
  it('is the name without invisible characters', () => {
    expect(deviceName(device('ID', { displayName: 'Ph\u202eone' }))).toBe(
      'Phone',
    );
  });

  it('is the cleaned ID when nothing of the name is visible', () => {
    expect(deviceName(device('I\u202eD', { displayName: '\u200b ' }))).toBe(
      'ID',
    );
  });
});
