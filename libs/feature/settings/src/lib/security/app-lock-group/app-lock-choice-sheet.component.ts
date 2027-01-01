import {
  ChangeDetectionStrategy,
  Component,
  inject,
  input,
} from '@angular/core';
import { TrnButton } from '@trinity/components/controls';
import { TrnIconComponent } from '@trinity/components/foundations';
import {
  TrnDialogRef,
  TrnDialogShellComponent,
  TrnInsetDividerComponent,
  TrnInsetGroup,
  TrnInsetRow,
} from '@trinity/components/overlay';
import { AppLockNotificationNotesComponent } from './app-lock-notification-notes.component';

export interface AppLockChoice<T extends string = string> {
  readonly value: T;
  readonly label: string;
  readonly description?: string;
  readonly testId: string;
}

/** The choices of one App lock setting. Closes with the pressed value and changes nothing. */
@Component({
  selector: 'trn-app-lock-choice-sheet',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './app-lock-choice-sheet.component.html',
  imports: [
    AppLockNotificationNotesComponent,
    TrnButton,
    TrnDialogShellComponent,
    TrnIconComponent,
    TrnInsetDividerComponent,
    TrnInsetGroup,
    TrnInsetRow,
  ],
})
export class AppLockChoiceSheetComponent {
  protected readonly sheet = inject<TrnDialogRef<string>>(TrnDialogRef);

  readonly title = input.required<string>();
  readonly choices = input.required<readonly AppLockChoice[]>();
  /** The stored value. */
  readonly current = input.required<string>();
  /** Shows what the phone's own notification settings add, and the way to them. */
  readonly notificationNotes = input(false);
}
