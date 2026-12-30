import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  input,
  output,
} from '@angular/core';
import { TranslocoDirective } from '@jsverse/transloco';
import { TrnActionAvailability, TrnButton } from '@trinity/components/controls';
import { TrnIconComponent } from '@trinity/components/foundations';
import {
  TrnInsetDividerComponent,
  TrnInsetGroup,
  TrnInsetRow,
} from '@trinity/components/overlay';
import type { ServerAdminOffer } from '@trinity/data-access/server-admin';
import { UnmanagedNoteComponent } from '../shared/unmanaged-note.component';

/** The rows for what an admin can do to a user's account. The page runs the actions. */
@Component({
  selector: 'trn-server-admin-user-account',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './user-account.component.html',
  host: { class: 'block' },
  imports: [
    NgTemplateOutlet,
    TranslocoDirective,
    TrnActionAvailability,
    TrnButton,
    TrnIconComponent,
    TrnInsetDividerComponent,
    TrnInsetGroup,
    TrnInsetRow,
    UnmanagedNoteComponent,
  ],
})
export class UserAccountComponent {
  /** Without them only what the user posted can be removed. */
  readonly accounts = input.required<ServerAdminOffer['accounts']>();
  readonly isDeactivated = input.required<boolean>();
  readonly busy = input.required<boolean>();
  /** Whether their messages or files are being removed. */
  readonly isRemoving = input.required<boolean>();

  readonly resetPassword = output<void>();
  readonly reactivate = output<void>();
  readonly removeContent = output<void>();
  readonly deactivate = output<void>();
}
