import type { DeviceInfo, TrustService } from '@trinity/data-access/trust';

export type TrustStatus = ReturnType<TrustService['status']>;

export interface DeviceGroups {
  readonly current: DeviceInfo | null;
  /** Not verified; other than this device. */
  readonly toCheck: readonly DeviceInfo[];
  readonly others: readonly DeviceInfo[];
}

export function groupDevices(devices: readonly DeviceInfo[]): DeviceGroups {
  const current = devices.find((device) => device.isCurrent) ?? null;
  const rest = devices.filter((device) => device !== current);
  return {
    current,
    toCheck: rest.filter((device) => !device.isVerified),
    others: rest.filter((device) => device.isVerified),
  };
}

export type DeviceTrustAction = 'verify' | 'set-up-recovery';

/** The one thing that would get `device` verified from here, or null. */
export function trustActionFor(
  device: DeviceInfo,
  current: DeviceInfo | null,
  status: TrustStatus,
): DeviceTrustAction | null {
  if (device.isVerified) return null;
  if (device.isCurrent)
    return status === 'needs-setup' ? 'set-up-recovery' : 'verify';
  // Another device is verified only from a verified device that is ready.
  return current?.isVerified && status === 'ready' ? 'verify' : null;
}

/** The line under "Check these devices"; keys below `settings.devices`. */
export function checkNoteKey(
  current: DeviceInfo | null,
  status: TrustStatus,
):
  | 'settings.devices.checkNote'
  | 'settings.devices.checkVerifyFirst'
  | 'settings.devices.checkSetUpFirst' {
  if (current?.isVerified) return 'settings.devices.checkNote';
  if (status === 'needs-setup') return 'settings.devices.checkSetUpFirst';
  return 'settings.devices.checkVerifyFirst';
}
