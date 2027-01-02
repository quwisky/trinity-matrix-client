import type { DeviceInfo, TrustService } from '@trinity/data-access/trust';
import { displayText } from '@trinity/util/matrix';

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
  return current?.isVerified ? 'verify' : null;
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

/** A device's name as shown; the server chose it, and may leave nothing visible but the ID. */
export function deviceName(device: DeviceInfo): string {
  return displayText(device.displayName) ?? displayText(device.id) ?? '';
}
