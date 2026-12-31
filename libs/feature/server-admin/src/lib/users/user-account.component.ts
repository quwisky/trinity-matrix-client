import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  input,
  linkedSignal,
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
import type {
  AdminUser,
  ServerAdminOffer,
} from '@trinity/data-access/server-admin';
import { UnmanagedNoteComponent } from '../shared/unmanaged-note.component';

/** Whether an account can be managed; `unknown` to the sign-in service that would do it. */
export type AccountManagement = ServerAdminOffer['accounts'] | 'unknown';

export function managementOf(
  offer: ServerAdminOffer | null,
  user: AdminUser | undefined,
): AccountManagement {
  if (offer === null) return 'checking';
  const isAskedByUser =
    offer.accounts === 'available' && offer.by === 'sign-in-service';
  return isAskedByUser && user && user.manageable !== 'yes'
    ? user.manageable
    : offer.accounts;
}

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
  readonly management = input.required<AccountManagement>();
  readonly hasPasswords = input.required<boolean>();
  readonly isDeactivated = input.required<boolean>();
  readonly busy = input.required<boolean>();
  /** Whether Try again is running. */
  readonly isAskingAgain = input.required<boolean>();
  /** Whether their messages or files are being removed. */
  readonly isRemoving = input.required<boolean>();

  /** Said when the rows appear on an open page, which they do without a word. */
  protected readonly isReached = linkedSignal<AccountManagement, boolean>({
    source: this.management,
    computation: (now, before) => now === 'available' && before !== undefined,
  });

  readonly tryAgain = output<void>();
  readonly resetPassword = output<void>();
  readonly reactivate = output<void>();
  readonly removeContent = output<void>();
  readonly deactivate = output<void>();
}
