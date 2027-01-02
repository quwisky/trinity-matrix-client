import { Injectable, inject } from '@angular/core';
import { TrustDevicesService } from '@trinity/data-access/trust';
import { PageFocus } from '../shared/page-focus';

const DEVICE_ID = 'data-device-id';

/** The focus of Settings › Devices, whose rows carry their device's id. */
@Injectable()
export class DevicesPageFocus extends PageFocus {
  constructor() {
    super();
    this.followRow(inject(TrustDevicesService).devices, DEVICE_ID);
  }

  focusRow(deviceId: string): void {
    this.focusRowBy(DEVICE_ID, deviceId);
  }
}
