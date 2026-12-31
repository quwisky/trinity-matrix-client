import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
} from '@angular/core';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { TrnButton } from '@trinity/components/controls';
import { TrnIconComponent } from '@trinity/components/foundations';
import { TrnBadge } from '@trinity/components/generic-content';
import {
  TrnDialogActions,
  TrnDialogRef,
  TrnDialogShellComponent,
  TrnToastService,
  copyText,
} from '@trinity/components/overlay';
import { DateTimeFormatService } from '@trinity/platform-native';
import { serverAdminTranslator } from '../shared/server-admin-translator';
import { codeUsage, endedStateText } from './sign-up-code-text';
import type { ListedCode } from './sign-up-codes-store';

/** Shows one code to pass on, and closes with 'retire' when it should no longer work. */
@Component({
  selector: 'trn-server-admin-sign-up-code-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './sign-up-code-dialog.component.html',
  providers: [provideTranslocoScope('serverAdmin')],
  imports: [
    NgTemplateOutlet,
    TranslocoDirective,
    TrnBadge,
    TrnButton,
    TrnDialogActions,
    TrnDialogShellComponent,
    TrnIconComponent,
  ],
})
export class SignUpCodeDialogComponent {
  private readonly dialogRef = inject<TrnDialogRef<'retire'>>(TrnDialogRef);
  private readonly toast = inject(TrnToastService);
  private readonly format = inject(DateTimeFormatService);
  private readonly translate = serverAdminTranslator();

  protected readonly isSheet = this.dialogRef.presentation === 'sheet';
  protected readonly endedState = computed(() =>
    endedStateText(this.translate(), this.code()),
  );
  protected readonly usage = computed(() =>
    codeUsage(this.translate(), this.code(), (time) =>
      this.format.dateTime(time),
    ),
  );

  readonly code = input.required<ListedCode>();
  /** The name of the server that accepts it. */
  readonly server = input.required<string | null>();
  /** Whether the server can only revoke codes, not delete them. */
  readonly revokes = input(false);

  protected copy(): void {
    const text = this.translate();
    copyText(
      this.code().code,
      {
        copied: text('serverAdmin.codes.code.copied'),
        failed: text('serverAdmin.codes.code.copyFailed'),
      },
      this.toast,
    );
  }

  protected retire(): void {
    this.dialogRef.close('retire');
  }
}
