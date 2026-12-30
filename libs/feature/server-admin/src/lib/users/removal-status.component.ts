import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
} from '@angular/core';
import { TranslocoDirective } from '@jsverse/transloco';
import { TrnSpinnerComponent } from '@trinity/components/generic-content';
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
  private readonly translate = serverAdminTranslator();

  protected readonly messagesProblem = computed(() =>
    messagesProblem(this.translate(), this.messages()),
  );
  protected readonly filesProblem = computed(() =>
    filesProblem(this.translate(), this.files()),
  );
  protected readonly hasStatus = computed(
    () =>
      (this.messages() !== null && this.messagesProblem() === null) ||
      (this.files() !== null && this.filesProblem() === null),
  );

  readonly messages = input.required<MessagesProgress | null>();
  readonly files = input.required<FilesProgress | null>();
}
