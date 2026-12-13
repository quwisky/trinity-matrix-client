import { Injectable, inject } from '@angular/core';
import { Dialog, type DialogConfig, type DialogRef } from '@angular/cdk/dialog';
import { Overlay } from '@angular/cdk/overlay';
import type { TrnVariant } from '@trinity/components/foundations';
import { commonTranslator } from '@trinity/runtime/i18n';
import { Observable, defer, map, take } from 'rxjs';
import { TrnDialogRef } from '../dialog/trn-dialog-ref';
import { TrnDialogOpenerService } from '../dialog/trn-dialog-opener.service';
import { dialogPresentation, prefersSheet } from '../dialog/trn-dialog.service';
import {
  TrnAlertDialogComponent,
  type AlertDialogData,
} from './trn-alert-dialog.component';

export type TrnAlertVariant = Extract<TrnVariant, 'neutral' | 'danger'>;

export interface ConfirmOptions {
  header: string;
  /**
   * Body copy. Newlines are preserved and render as separate paragraphs, so a message
   * whose parts must be read one at a time can be joined with `\n\n`.
   */
  message?: string;
  /** Confirm button label. Name the action ("Leave", "Delete"), never a generic "OK". */
  confirmText: string;
  /** Label for abandoning the action. Default 'Cancel'. */
  cancelText?: string;
  /** Semantic treatment for the confirmation action. */
  variant?: TrnAlertVariant;
  /** Whether navigation closes the alert. Route guards set false so their prompt survives cancellation. */
  closeOnNavigation?: boolean;
  /** Closes the alert as cancelled when this emits, for a question that stopped applying. */
  closeWhen?: Observable<unknown>;
}

/** A confirm with a second way forward, offered beside the confirm button. */
export interface ChooseOptions extends ConfirmOptions {
  /** Label for the alternative action. */
  alternativeText: string;
}

/** Which button closed a {@link TrnAlertService.choose$}; backdrop and escape are 'cancel'. */
export type TrnAlertChoice = 'confirm' | 'alternative' | 'cancel';

export interface PromptOptions extends ConfirmOptions {
  placeholder?: string;
  /**
   * Accessible name for the input. A placeholder is not one — it vanishes on the first
   * keystroke and assistive tech is not obliged to announce it — so any prompt whose
   * expected input is not obvious from the header should set this.
   */
  inputLabel?: string;
  /** Mask the input (e.g. for passwords). Default 'text'. */
  inputType?: 'text' | 'password';
  /** Initial input value. */
  value?: string;
  maxLength?: number;
  /** Keep the prompt open and announce an error until a non-empty value is entered. */
  required?: boolean;
}

/**
 * Confirm / prompt dialogs. Opens {@link TrnAlertDialogComponent} in a CDK dialog (focus trap,
 * backdrop, escape-to-cancel) and exposes cold finite RxJS commands for the user's choice.
 */
@Injectable({ providedIn: 'root' })
export class TrnAlertService {
  private readonly dialog = inject(Dialog);
  private readonly overlay = inject(Overlay);
  private readonly opener = inject(TrnDialogOpenerService);
  private readonly t = commonTranslator();

  /** Emits true when confirmed, false on cancel / backdrop / escape. */
  confirm$(opts: ConfirmOptions): Observable<boolean> {
    return this.openChoice(opts).pipe(map((choice) => choice === 'confirm'));
  }

  /** Emits which of the confirm, alternative and cancel actions closed the alert. */
  choose$(opts: ChooseOptions): Observable<TrnAlertChoice> {
    return this.openChoice(opts);
  }

  /** Emits the entered string, or null on cancel / backdrop / escape. */
  prompt$(opts: PromptOptions): Observable<string | null> {
    const data: AlertDialogData = {
      kind: 'prompt',
      header: opts.header,
      message: opts.message,
      confirmText: opts.confirmText,
      cancelText: opts.cancelText ?? this.t('components.cancel'),
      variant: opts.variant ?? 'neutral',
      placeholder: opts.placeholder,
      inputLabel: opts.inputLabel,
      inputType: opts.inputType,
      value: opts.value,
      maxLength: opts.maxLength,
      required: opts.required,
    };
    return defer(() => {
      const ref = this.dialog.open<
        string | null,
        AlertDialogData,
        TrnAlertDialogComponent
      >(TrnAlertDialogComponent, this.config(data, opts));
      const answer = ref.closed.pipe(
        take(1),
        map((value) => value ?? null),
      );
      return new Observable<string | null>((subscriber) => {
        // Subscribed before `closeWhen`, so a withdrawal that emits at once is still seen.
        const result = answer.subscribe(subscriber);
        const withdrawn = opts.closeWhen
          ?.pipe(take(1))
          .subscribe(() => ref.close());
        return () => {
          result.unsubscribe();
          withdrawn?.unsubscribe();
        };
      });
    });
  }

  private openChoice(
    opts: ConfirmOptions & { alternativeText?: string },
  ): Observable<TrnAlertChoice> {
    const data: AlertDialogData = {
      kind: 'confirm',
      header: opts.header,
      message: opts.message,
      confirmText: opts.confirmText,
      cancelText: opts.cancelText ?? this.t('components.cancel'),
      variant: opts.variant ?? 'neutral',
      ...(opts.alternativeText
        ? { alternativeText: opts.alternativeText }
        : {}),
    };
    return defer(() => {
      const ref = this.dialog.open<
        boolean | 'alternative',
        AlertDialogData,
        TrnAlertDialogComponent
      >(TrnAlertDialogComponent, this.config(data, opts));
      const choice = ref.closed.pipe(
        take(1),
        map((value): TrnAlertChoice =>
          value === true
            ? 'confirm'
            : value === 'alternative'
              ? 'alternative'
              : 'cancel',
        ),
      );
      return new Observable<TrnAlertChoice>((subscriber) => {
        // Subscribed before `closeWhen`, so a withdrawal that emits at once is still seen.
        const result = choice.subscribe(subscriber);
        const withdrawn = opts.closeWhen
          ?.pipe(take(1))
          .subscribe(() => ref.close());
        return () => {
          result.unsubscribe();
          withdrawn?.unsubscribe();
        };
      });
    });
  }

  /** A bottom sheet on a phone or tablet or below md, a centred alert otherwise. */
  private config<R>(
    data: AlertDialogData,
    opts: ConfirmOptions,
  ): DialogConfig<AlertDialogData, DialogRef<R, TrnAlertDialogComponent>> {
    const sheet = prefersSheet();
    const { pane, createRef } = dialogPresentation(
      this.overlay,
      sheet ? 'bottom' : 'center',
      null,
    );
    return {
      data,
      // No `ariaLabel`: `pane.ariaLabelledBy` names the dialog by the shell's visible title.
      backdropClass: ['cdk-overlay-dark-backdrop'],
      closeOnNavigation: opts.closeOnNavigation ?? true,
      // The pressed control, not only what held focus: a WebKit tap never focuses it.
      restoreFocus: this.opener.restoreTarget(),
      // A sheet's first footer action may be destructive; a prompt keeps its field first.
      ...(sheet && data.kind === 'confirm'
        ? { autoFocus: '[data-testid="alert-cancel"]' }
        : {}),
      ...pane,
      // The dialog shell reads the presentation from the ref it injects.
      providers: (cdkRef) => [
        { provide: TrnDialogRef, useValue: createRef<R>(cdkRef) },
      ],
    };
  }
}
