import {
  ChangeDetectionStrategy,
  Component,
  inject,
  input,
} from '@angular/core';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { TrnButton } from '@trinity/components/controls';
import { copyText } from '../shared/copy-text';
import { injectRoomsTranslate } from '../shared/rooms-translator';
import {
  TrnDialogRef,
  TrnDialogActions,
  TrnDialogDismiss,
  TrnDialogShellComponent,
  TrnToastService,
} from '@trinity/components/overlay';

/** Dialog that shows a message event's raw JSON ("view source"), with a copy action. */
@Component({
  selector: 'trn-message-source',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('timeline')],
  imports: [
    TranslocoDirective,
    TrnButton,
    TrnDialogActions,
    TrnDialogDismiss,
    TrnDialogShellComponent,
  ],
  template: `
    <trn-dialog-shell
      *transloco="let t"
      [title]="t('timeline.source.title')"
      [closeLabel]="t('timeline.source.close')"
      size="xl"
      [cancelText]="t('timeline.source.close')"
      (closed)="close()"
      data-testid="message-source"
    >
      <pre
        class="rounded overflow-auto bg-muted p-3 text-xs leading-relaxed"
        data-testid="message-source-json"
        >{{ source() }}</pre>
      <div trnDialogActions>
        <button
          trnBtn
          variant="secondary"
          presentation="outline"
          size="sm"
          (click)="copy()"
          data-testid="message-source-copy"
        >
          {{ t('timeline.source.copy') }}
        </button>
        <button
          trnBtn
          trnDialogDismiss
          variant="secondary"
          presentation="link"
          size="sm"
          (click)="close()"
        >
          {{ t('timeline.source.close') }}
        </button>
      </div>
    </trn-dialog-shell>
  `,
})
export class MessageSourceComponent {
  /** The pre-formatted JSON to display. */
  readonly source = input.required<string>();

  private readonly dialogRef = inject<TrnDialogRef<void>>(TrnDialogRef);
  private readonly toast = inject(TrnToastService);
  private readonly translate = injectRoomsTranslate();

  /** Copy the source, toasting only once the write resolves — never on a rejection. */
  copy(): void {
    copyText(
      this.source(),
      {
        copied: this.translate('timeline.source.copied'),
        failed: this.translate('timeline.source.copyFailed'),
      },
      this.toast,
    );
  }

  close(): void {
    this.dialogRef.close();
  }
}
