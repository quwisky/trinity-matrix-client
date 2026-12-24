import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { provideTranslocoScope } from '@jsverse/transloco';
import { roomsTranslator } from '../../shared/rooms-translator';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { TrnIconButton } from '@trinity/components/controls';
import {
  TrnSurfaceService,
  TrnDropdownMenu,
  TrnDropdownMenuCheckbox,
  TrnDropdownMenuCheckboxIndicatorComponent,
  TrnDropdownMenuItem,
  TrnDropdownMenuTrigger,
  type ActionSheetButton,
  type TrnActionSheetRef,
} from '@trinity/components/overlay';
import {
  TrnIconComponent,
  type TrnIconName,
} from '@trinity/components/foundations';
import { TrnTooltip } from '@trinity/components/generic-content';
import { isMobileOs } from '@trinity/platform-native';
import type { FormatAction } from '@trinity/util/matrix';
import type { ActiveFormats } from '../composer-field';

interface FormatEntry {
  readonly action: FormatAction;
  readonly textKey: string;
  readonly icon: TrnIconName;
}

const FORMATS: readonly FormatEntry[] = [
  { action: 'bold', textKey: 'composer.format.bold', icon: 'bold' },
  { action: 'italic', textKey: 'composer.format.italic', icon: 'italic' },
  {
    action: 'strike',
    textKey: 'composer.format.strike',
    icon: 'strikethrough',
  },
  { action: 'code', textKey: 'composer.format.code', icon: 'code' },
  {
    action: 'codeblock',
    textKey: 'composer.format.codeblock',
    icon: 'square-code',
  },
  { action: 'quote', textKey: 'composer.format.quote', icon: 'text-quote' },
  { action: 'link', textKey: 'composer.format.link', icon: 'link' },
  { action: 'list', textKey: 'composer.format.list', icon: 'list' },
  {
    action: 'tasklist',
    textKey: 'composer.format.tasklist',
    icon: 'list-todo',
  },
];

interface FormatInvocation {
  readonly context: object | null;
  restoreFocus: boolean;
}

@Component({
  selector: 'trn-composer-format-menu',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('composer')],
  imports: [
    TrnIconButton,
    TrnIconComponent,
    TrnTooltip,
    TrnDropdownMenu,
    TrnDropdownMenuCheckbox,
    TrnDropdownMenuCheckboxIndicatorComponent,
    TrnDropdownMenuItem,
    TrnDropdownMenuTrigger,
  ],
  templateUrl: './composer-format-menu.component.html',
  styleUrl: './composer-format-menu.component.scss',
})
export class ComposerFormatMenuComponent {
  private readonly actionSheet = inject(TrnSurfaceService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly trigger =
    viewChild<ElementRef<HTMLButtonElement>>('trigger');
  private readonly desktopTrigger = viewChild(TrnDropdownMenuTrigger);
  private invocation: FormatInvocation | null = null;
  private sheet: TrnActionSheetRef | null = null;

  protected readonly mobileInteraction = isMobileOs();
  protected readonly mobileSheetOpen = signal(false);
  /** Read when the menu opens: the selection cannot change while it is open. */
  protected readonly active = signal<ActiveFormats | null>(null);
  private readonly translate = roomsTranslator('composer');
  /** Read here, not through `*transloco`, which would withhold the button from the field's grid. */
  protected readonly copy = computed(() => {
    const t = this.translate();
    return {
      label: t('composer.format.label'),
      tooltip: t('composer.format.tooltip'),
      editMessage: t('composer.format.editMessage'),
      preview: t('composer.format.preview'),
      cancel: t('composer.format.cancel'),
    };
  });
  protected readonly entries = computed(() => {
    const t = this.translate();
    return FORMATS.map((entry) => ({ ...entry, text: t(entry.textKey) }));
  });

  readonly disabled = input(false);
  readonly contextKey = input<object | null>(null);
  readonly previewing = input(false);
  /** Reads which toggle-type formats are on at the selection; null when the field cannot tell. */
  readonly readActiveFormats = input<() => ActiveFormats | null>(() => null);
  /** On a phone with the insert sheet, Format is an entry there and this renders no button. */
  readonly inSheet = input(false);
  readonly format = output<FormatAction>();
  readonly preview = output<void>();
  readonly beforeOpen = output<void>();
  readonly dismissed = output<void>();

  constructor() {
    this.destroyRef.onDestroy(() => this.invalidate());
    effect(() => {
      const context = this.contextKey();
      const disabled = this.disabled();
      untracked(() => {
        if (
          this.invocation &&
          (disabled || this.invocation.context !== context)
        ) {
          this.invalidate();
        }
      });
    });
  }

  protected onDesktopOpened(): void {
    if (this.disabled()) {
      this.desktopTrigger()?.close();
      return;
    }
    this.begin();
  }

  protected onDesktopClosed(): void {
    if (this.invocation) this.onClosed(this.invocation);
  }

  openMobileSheet(): void {
    if (this.disabled() || this.mobileSheetOpen()) return;
    const invocation = this.begin();
    const copy = this.copy();
    const active = this.active();
    const buttons: ActionSheetButton[] = this.entries().map((entry) => ({
      text: entry.text,
      pressed: active?.[entry.action],
      icon: entry.icon,
      testId: `format-${entry.action}`,
      handler: () => this.choose(entry.action, invocation),
    }));
    buttons.push(
      {
        text: this.previewing() ? copy.editMessage : copy.preview,
        icon: this.previewing() ? 'pencil' : 'eye',
        testId: 'format-preview',
        cardBefore: true,
        handler: () => this.choose('preview', invocation),
      },
      { text: copy.cancel, role: 'cancel', testId: 'format-cancel' },
    );
    const ref = this.actionSheet.openActions(
      { header: copy.label, buttons },
      {
        ariaLabel: copy.label,
        restoreFocus: false,
      },
    );
    this.sheet = ref;
    this.mobileSheetOpen.set(true);
    ref.closed.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => {
      if (this.sheet === ref) this.sheet = null;
      this.onClosed(invocation);
    });
  }

  protected choose(
    action: FormatAction | 'preview',
    invocation = this.invocation,
  ): void {
    if (!invocation || !this.isCurrent(invocation)) return;
    // Invalidate BEFORE closing: both overlay adapters can report closed synchronously.
    // Choosing an action hands focus to the composer; dismissal restores the Aa trigger.
    this.invalidate();
    if (action === 'preview') this.preview.emit();
    else this.format.emit(action);
  }

  protected cancel(): void {
    if (this.invocation) this.invocation.restoreFocus = true;
    this.desktopTrigger()?.close();
  }

  private begin(): FormatInvocation {
    const invocation = {
      context: this.contextKey(),
      restoreFocus: this.mobileInteraction,
    };
    this.invocation = invocation;
    this.active.set(this.readActiveFormats()());
    this.beforeOpen.emit();
    return invocation;
  }

  private isCurrent(invocation: FormatInvocation): boolean {
    return (
      !this.destroyRef.destroyed &&
      !this.disabled() &&
      this.invocation === invocation &&
      invocation.context === this.contextKey()
    );
  }

  private onClosed(invocation: FormatInvocation): void {
    // Action sheets close before running their selected handler. Keep the invocation
    // valid through that handler, then restore focus only for an actual dismissal.
    queueMicrotask(() => {
      if (!this.isCurrent(invocation)) return;
      this.invocation = null;
      this.mobileSheetOpen.set(false);
      const trigger = this.trigger()?.nativeElement;
      if (!trigger) {
        // Opened from the insert sheet: no Aa button to refocus, so only hand the caret back.
        if (invocation.restoreFocus) this.dismissed.emit();
        return;
      }
      if (!trigger.isConnected || trigger.disabled) return;
      // An outside desktop press may have focused another control or placed a new
      // caret in the input. Preserve that intent instead of restoring an old range.
      if (
        invocation.restoreFocus ||
        trigger.ownerDocument.activeElement === trigger
      ) {
        this.dismissed.emit();
        if (invocation.restoreFocus) trigger.focus();
      }
    });
  }

  private invalidate(): void {
    this.invocation = null;
    const sheet = this.sheet;
    this.sheet = null;
    this.mobileSheetOpen.set(false);
    sheet?.close();
    this.desktopTrigger()?.close();
  }
}
