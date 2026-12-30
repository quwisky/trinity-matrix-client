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
  ],
})
export class UserAccountComponent {
  readonly isDeactivated = input.required<boolean>();
  readonly busy = input.required<boolean>();
  /** Whether their messages or files are being removed. */
  readonly isRemoving = input.required<boolean>();

  readonly resetPassword = output<void>();
  readonly reactivate = output<void>();
  readonly removeContent = output<void>();
  readonly deactivate = output<void>();
}
