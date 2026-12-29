import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import {
  FormField,
  FormRoot,
  form,
  submit,
  validate,
} from '@angular/forms/signals';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import {
  TrnButton,
  TrnCheckboxComponent,
  TrnFieldImports,
  TrnInput,
} from '@trinity/components/controls';
import {
  TrnDialogActions,
  TrnDialogDismiss,
  TrnDialogRef,
  TrnDialogShellComponent,
} from '@trinity/components/overlay';
import type { AdminRoom } from '@trinity/data-access/server-admin';
import { serverAdminTranslator } from '../shared/server-admin-translator';

/** What the dialog closes with; nothing when it is cancelled. */
export interface DeleteRoomChoice {
  /** Whether nobody on the server can join the room again. */
  readonly block: boolean;
}

/** Asks to type the room's name before it is deleted. */
@Component({
  selector: 'trn-server-admin-delete-room-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './delete-room-dialog.component.html',
  providers: [provideTranslocoScope('serverAdmin')],
  imports: [
    FormField,
    FormRoot,
    TranslocoDirective,
    TrnButton,
    TrnCheckboxComponent,
    TrnDialogActions,
    TrnDialogDismiss,
    TrnDialogShellComponent,
    TrnFieldImports,
    TrnInput,
  ],
})
export class DeleteRoomDialogComponent {
  private readonly dialogRef =
    inject<TrnDialogRef<DeleteRoomChoice>>(TrnDialogRef);
  private readonly translate = serverAdminTranslator();
  private readonly model = signal({ typed: '', block: true });
  private readonly typedInput =
    viewChild<ElementRef<HTMLInputElement>>('typedInput');
  /** The field is left on the way to the checkbox, which is no reason to complain yet. */
  private readonly isSubmitted = signal(false);

  protected readonly name = computed(
    () => this.room().name ?? this.room().roomId,
  );
  protected readonly message = computed(() => {
    const text = this.translate();
    const { name, roomId, localMembers } = this.room();
    const message = text('serverAdmin.question.deleteRoom.message', {
      count: localMembers,
      server: this.server(),
    });
    // Anyone can give a room the name of another.
    return name === null
      ? message
      : `${text('serverAdmin.question.roomId', { roomId })}\n\n${message}`;
  });
  protected readonly deletionForm = form(this.model, (path) => {
    // Not trimmed. The ID will do too, as a name may hold characters nobody can type.
    validate(path.typed, ({ value }) =>
      !this.isSubmitted() ||
      value() === this.room().name ||
      value() === this.room().roomId
        ? undefined
        : { kind: 'mismatch' },
    );
  });
  protected readonly mismatches = computed(() =>
    this.deletionForm.typed().invalid(),
  );

  readonly room = input.required<AdminRoom>();
  /** The server that deletes its copy. */
  readonly server = input.required<string>();

  protected confirm(): void {
    this.isSubmitted.set(true);
    void submit(this.deletionForm, async () => {
      this.dialogRef.close({ block: this.model().block });
    });
    if (this.mismatches()) this.typedInput()?.nativeElement.focus();
  }

  protected cancel(): void {
    this.dialogRef.close();
  }
}
