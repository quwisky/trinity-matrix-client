import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
} from '@angular/core';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { TrnButton } from '@trinity/components/controls';
import { TrnIconComponent } from '@trinity/components/foundations';
import {
  TrnDialogRef,
  TrnDialogShellComponent,
  TrnInsetDividerComponent,
  TrnInsetGroup,
  TrnInsetRow,
} from '@trinity/components/overlay';
import {
  TrustDevicesService,
  TrustService,
  type DeviceInfo,
} from '@trinity/data-access/trust';
import { DateTimeFormatService } from '@trinity/platform-native';
import { displayText } from '@trinity/util/matrix';
import {
  groupDevices,
  trustActionFor,
  type DeviceTrustAction,
} from '../device-groups';

export type DeviceSheetAction = DeviceTrustAction | 'rename' | 'sign-out';

/**
 * Settings › Devices: everything about one device. It runs nothing: it closes with the chosen
 * action, or with null once the device has left the list.
 */
@Component({
  selector: 'trn-device-sheet',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './device-sheet.component.html',
  providers: [provideTranslocoScope('settings')],
  imports: [
    TranslocoDirective,
    TrnButton,
    TrnDialogShellComponent,
    TrnIconComponent,
    TrnInsetDividerComponent,
    TrnInsetGroup,
    TrnInsetRow,
  ],
})
export class DeviceSheetComponent {
  private readonly sheet =
    inject<TrnDialogRef<DeviceSheetAction | null>>(TrnDialogRef);
  private readonly devices = inject(TrustDevicesService).devices;
  private readonly trustStatus = inject(TrustService).status;
  private readonly listed = computed(() =>
    this.devices().find((device) => device.id === this.deviceId()),
  );

  readonly deviceId = input.required<string>();

  protected readonly format = inject(DateTimeFormatService);
  /** The last listed state, so the sheet doesn't go blank while it closes. */
  protected readonly device = linkedSignal<
    DeviceInfo | undefined,
    DeviceInfo | undefined
  >({
    source: this.listed,
    computation: (listed, previous) => listed ?? previous?.value,
  });
  protected readonly trustAction = computed(() => {
    const device = this.device();
    const { current } = groupDevices(this.devices());
    return device ? trustActionFor(device, current, this.trustStatus()) : null;
  });
  /** The server chose these; a name of nothing but invisible characters falls back to the ID. */
  protected readonly shown = computed(() => {
    const device = this.device();
    const id = displayText(device?.id) ?? '';
    return {
      id,
      name: displayText(device?.displayName) ?? id,
      ip: displayText(device?.lastSeenIp),
    };
  });

  constructor() {
    effect(() => {
      if (!this.listed()) {
        this.sheet.close(null);
      }
    });
  }

  protected choose(action: DeviceSheetAction): void {
    this.sheet.close(action);
  }
}
