import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  inject,
  input,
  output,
} from '@angular/core';
import { TranslocoDirective } from '@jsverse/transloco';
import { TrnActionAvailability, TrnButton } from '@trinity/components/controls';
import {
  TrnInsetDividerComponent,
  TrnInsetGroup,
  TrnInsetRow,
  TrnInsetRowContentComponent,
  TrnInsetStaticRow,
} from '@trinity/components/overlay';
import type { AdminDevice } from '@trinity/data-access/server-admin';
import { DateTimeFormatService } from '@trinity/platform-native';

/** The devices a user is signed in on. Its owner signs them out. */
@Component({
  selector: 'trn-server-admin-user-devices',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './user-devices.component.html',
  host: { class: 'block' },
  imports: [
    NgTemplateOutlet,
    TranslocoDirective,
    TrnActionAvailability,
    TrnButton,
    TrnInsetDividerComponent,
    TrnInsetGroup,
    TrnInsetRow,
    TrnInsetRowContentComponent,
    TrnInsetStaticRow,
  ],
})
export class UserDevicesComponent {
  protected readonly format = inject(DateTimeFormatService);

  /** Null when they could not load. */
  readonly devices = input.required<readonly AdminDevice[] | null>();
  readonly canAct = input.required<boolean>();
  readonly busy = input.required<boolean>();

  readonly signOut = output<AdminDevice>();
  readonly signOutAll = output<void>();
}
