import {
  ChangeDetectionStrategy,
  Component,
  Directive,
  computed,
  contentChild,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { outputFromObservable } from '@angular/core/rxjs-interop';
import {
  TRN_BUTTON_ROW_CONTEXT,
  TrnButton,
} from '@trinity/components/controls';
import { TrnIconComponent } from '@trinity/components/foundations';
import { commonTranslator } from '@trinity/runtime/i18n';
import { Subject } from 'rxjs';
import { dialogTitleId } from '../dialog/dialog-title-id';
import { TrnDialogRef } from '../dialog/trn-dialog-ref';
import { TrnInsetGroup, TrnInsetRow } from '../inset-group/trn-inset-group';
import { TrnSheetFrameComponent } from '../sheet-frame/trn-sheet-frame.component';
import { TrnOverlaySurfaceDirective } from '../surface/trn-overlay-surface.directive';
import type {
  TrnOverlaySurfaceLayout,
  TrnOverlaySurfaceSize,
} from '../surface/trn-overlay-surface-recipe';

/**
 * Marks the element whose children are the dialog's footer actions. In a sheet they become the
 * rows of one inset card, top to bottom in source order.
 */
@Directive({
  selector: '[trnDialogActions]',
  providers: [
    {
      provide: TRN_BUTTON_ROW_CONTEXT,
      useFactory: () => {
        const ref = inject(TrnDialogRef, { optional: true });
        return computed(() => ref?.presentation === 'sheet');
      },
    },
  ],
  host: {
    '[class]':
      "sheet() ? sheetClasses : 'flex flex-wrap items-center justify-end gap-2'",
  },
})
export class TrnDialogActions {
  protected readonly sheet = inject(TRN_BUTTON_ROW_CONTEXT);
  /** A card left with no visible row, its dismiss hidden for the Cancel block, takes no slot. */
  protected readonly sheetClasses =
    'isolate flex flex-col rounded-[var(--trinity-radius-xl)] bg-[color:var(--trinity-neutral-fill-surface)] [&:not(:has(>:not([hidden])))]:hidden';
}

/**
 * The one dialog frame: a titled header with a close X, a scrolling body, and a footer band for
 * projected `[trnDialogActions]`. The layout follows the opening dialog's
 * {@link TrnDialogRef.presentation}: a centred card, a bottom sheet through `trn-sheet-frame`
 * or a fullscreen surface.
 */
@Component({
  selector: 'trn-dialog-shell',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    NgTemplateOutlet,
    TrnButton,
    TrnIconComponent,
    TrnInsetGroup,
    TrnInsetRow,
    TrnOverlaySurfaceDirective,
    TrnSheetFrameComponent,
  ],
  templateUrl: './trn-dialog-shell.component.html',
  styleUrl: './trn-dialog-shell.component.scss',
  host: {
    '[attr.data-presentation]': 'layout()',
    '[attr.data-sheet-handle]': "handled() ? '' : null",
    '[style.--trn-overlay-block-start]': 'blockStart',
  },
})
export class TrnDialogShellComponent {
  private readonly ref = inject(TrnDialogRef, { optional: true });
  private readonly closeRequests = new Subject<void>();

  protected readonly cancelAutofocus = signal(false);
  protected readonly t = commonTranslator();
  /** The opener labels its dialog container with this id; a bare shell mints its own. */
  protected readonly titleId = this.ref?.titleId ?? dialogTitleId();
  /** A top-anchored dialog's offset, which the card's height cap subtracts. */
  protected readonly blockStart = this.ref?.blockStart ?? null;
  protected readonly actions = contentChild(TrnDialogActions);
  protected readonly layout = computed<TrnOverlaySurfaceLayout>(() => {
    const presentation = this.ref?.presentation;
    return presentation === 'sheet' || presentation === 'fullscreen'
      ? presentation
      : 'dialog';
  });

  /** A sheet the dialog service opened renders through the sheet frame, handle and swipe included. */
  protected readonly framed = computed(() => this.layout() === 'sheet');
  /** The frame draws its handle unless the sheet was opened `disableClose` or can't be swiped. */
  protected readonly handled = computed(
    () => this.framed() && this.swipeable() && !this.ref?.disableClose,
  );

  /** A sheet trades the X for a Cancel block under its actions. */
  protected readonly sheetCancelShown = computed(
    () => this.framed() && this.closable(),
  );

  readonly title = input.required<string>();
  readonly description = input<string>();
  readonly closable = input(true);
  /** False while the sheet must not be swiped away: no handle. Pair it with a `dismissGuard`. */
  readonly swipeable = input(true);
  /** The X's accessible name; "Close" unless the host names what it closes. */
  readonly closeLabel = input<string>();
  readonly closeTestId = input('dialog-close');
  /** The sheet Cancel block's visible text. */
  readonly cancelText = input<string>();
  /** Keep the `h2` for screen readers, which still name the dialog by it, but hide it. */
  readonly titleHidden = input(false);
  readonly size = input<TrnOverlaySurfaceSize>('md');
  /** Extra classes for the scrolling body, e.g. `p-0` for content that fills it edge to edge. */
  readonly bodyClass = input('');
  /**
   * The X, or a sheet's Cancel block, was pressed. Bind it to run your own close path; left
   * unbound, the shell dismisses its dialog without a result, which runs the opener's
   * `dismissGuard` like Escape does.
   */
  readonly closed = outputFromObservable(this.closeRequests);
  /** Names a Back button that leads the header, as in settings; it shows only when set. */
  readonly backLabel = input<string | null>(null);
  /** Back was pressed; the host swaps the content back. */
  readonly backRequested = output<void>();

  /** A hidden `trnDialogDismiss` hands its `data-autofocus` mark to the Cancel block. */
  autofocusCancel(): void {
    this.cancelAutofocus.set(true);
  }

  protected requestClose(): void {
    if (this.closeRequests.observed) {
      this.closeRequests.next();
    } else {
      this.ref?.close();
    }
  }
}
