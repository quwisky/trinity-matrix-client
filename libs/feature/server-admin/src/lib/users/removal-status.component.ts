import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
} from '@angular/core';
import { TranslocoDirective } from '@jsverse/transloco';
import { TrnSpinnerComponent } from '@trinity/components/generic-content';
import { DateTimeFormatService } from '@trinity/platform-native';
import { serverAdminTranslator } from '../shared/server-admin-translator';
import {
  filesProblem,
  messagesProblem,
  type FilesProgress,
  type MessagesProgress,
} from './remove-content-action';

/** What the page of a user says about the removal of their messages and files. */
@Component({
  selector: 'trn-server-admin-removal-status',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './removal-status.component.html',
  // Its parts are items of the page's own column.
  host: { class: 'contents' },
  imports: [TranslocoDirective, TrnSpinnerComponent],
})
export class RemovalStatusComponent {
  private readonly format = inject(DateTimeFormatService);
  private readonly translate = serverAdminTranslator();

  protected readonly messagesProblem = computed(() =>
    messagesProblem(this.translate(), this.messages()),
  );
  protected readonly filesProblem = computed(() =>
    filesProblem(this.translate(), this.files()),
  );
  /** Not an alert, even about a failure: nothing went wrong just now. */
  protected readonly endedText = computed(() => {
    const messages = this.messages();
    if (messages?.kind !== 'ended') return null;
    const text = this.translate();
    return text('serverAdmin.user.remove.lastRemoval', {
      time: this.format.dateTime(messages.endedAt),
      result:
        messagesProblem(text, messages.result) ??
        text('serverAdmin.user.remove.messagesDone'),
    });
  });
  protected readonly hasStatus = computed(
    () =>
      (this.messages() !== null && this.messagesProblem() === null) ||
      (this.files() !== null && this.filesProblem() === null),
  );

  readonly messages = input.required<MessagesProgress | null>();
  readonly files = input.required<FilesProgress | null>();
}
