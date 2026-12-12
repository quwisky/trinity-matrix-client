import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  FormField,
  FormRoot,
  disabled,
  form,
  pattern,
  required,
} from '@angular/forms/signals';
import { provideTranslocoScope, TranslocoPipe } from '@jsverse/transloco';
import {
  TrnButton,
  TrnInput,
  TrnLabel,
  TrnRadioGroupComponent,
  type TrnRadioOption,
} from '@trinity/components/controls';
import { TrnFieldLockComponent } from '@trinity/components/generic-content';
import {
  TrnDialogActions,
  TrnDialogDismiss,
  TrnDialogRef,
  TrnDialogShellComponent,
} from '@trinity/components/overlay';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import {
  ImagePackEditError,
  ImagePackEditorService,
  ImagePackImageError,
  MediaService,
  SHORTCODE_PATTERN,
  sanitizeShortcode,
  type AddInput,
  type ImagePackUsage,
  type PackEntry,
  type PackRef,
} from '@trinity/data-access/media';
import type { Subscription } from 'rxjs';
import {
  settingsTranslator,
  type SettingsTranslate,
} from '../../shared/settings-translator';
import { packImagePayload } from '../pack-image-payload';

export type UseAs = 'emoticon' | 'sticker' | 'both';

interface Failure {
  readonly message: string;
  /** Shown under the shortcode field rather than above the actions. */
  readonly field: boolean;
  /** An upload or save failure; the service reuses an uploaded mxc on retry. */
  readonly retry: boolean;
}

export const USAGES: Record<UseAs, readonly ImagePackUsage[]> = {
  emoticon: ['emoticon'],
  sticker: ['sticker'],
  both: ['emoticon', 'sticker'],
};

export const PERSONAL_PACK: PackRef = { kind: 'personal' };

/** The keys of what a pack editor calls its pack, per kind. */
export const PACK_COPY = {
  personal: {
    title: 'settings.imagePacks.pack.personal.title',
    empty: 'settings.imagePacks.pack.personal.empty',
    full: 'settings.imagePacks.pack.personal.full',
    remove: 'settings.imagePacks.pack.personal.remove',
    changeFailed: 'settings.imagePacks.pack.personal.changeFailed',
    taken: 'settings.imagePacks.pack.personal.taken',
    addTitle: 'settings.imagePacks.pack.personal.addTitle',
    adding: 'settings.imagePacks.pack.personal.adding',
    signInToAdd: 'settings.imagePacks.pack.personal.signInToAdd',
    signInToChange: 'settings.imagePacks.pack.personal.signInToChange',
    notAllowed: 'settings.imagePacks.pack.personal.notAllowed',
    loadFailed: 'settings.imagePacks.pack.personal.loadFailed',
  },
  room: {
    title: 'settings.imagePacks.pack.room.title',
    empty: 'settings.imagePacks.pack.room.empty',
    full: 'settings.imagePacks.pack.room.full',
    remove: 'settings.imagePacks.pack.room.remove',
    changeFailed: 'settings.imagePacks.pack.room.changeFailed',
    taken: 'settings.imagePacks.pack.room.taken',
    addTitle: 'settings.imagePacks.pack.room.addTitle',
    adding: 'settings.imagePacks.pack.room.adding',
    signInToAdd: 'settings.imagePacks.pack.room.signInToAdd',
    signInToChange: 'settings.imagePacks.pack.room.signInToChange',
    notAllowed: 'settings.imagePacks.pack.room.notAllowed',
    loadFailed: 'settings.imagePacks.pack.room.loadFailed',
  },
} as const satisfies Record<PackRef['kind'], unknown>;

export const SHORTCODE_HINT = 'settings.imagePacks.shortcodeHint';

/** The dialog's copy for a failed add of `shortcode`. */
export function addFailure(
  error: unknown,
  shortcode: string,
  kind: PackRef['kind'],
  text: SettingsTranslate,
): Failure {
  const copy = PACK_COPY[kind];
  const plain = (message: string, field = false): Failure => ({
    message,
    field,
    retry: false,
  });
  if (error instanceof ImagePackEditError) {
    switch (error.code) {
      case 'shortcode-taken':
        return plain(text(copy.taken, { code: shortcode }), true);
      case 'invalid-shortcode':
        return plain(text(SHORTCODE_HINT), true);
      case 'pack-full':
        return plain(text(copy.full));
      case 'too-large-for-server':
        return plain(
          text('settings.imagePacks.tooLarge', { limit: error.limitMb }),
        );
      case 'not-signed-in':
        return plain(text(copy.signInToAdd));
      case 'not-allowed':
        return plain(text(copy.notAllowed));
      case 'invalid-usage':
        return plain(text('settings.imagePacks.chooseUsage'));
    }
  }
  if (error instanceof ImagePackImageError) {
    return plain(
      text(
        error.code === 'animated-too-large'
          ? 'settings.imagePacks.animatedTooLarge'
          : 'settings.imagePacks.wrongType',
      ),
    );
  }
  return {
    message: text('settings.imagePacks.addFailed'),
    field: false,
    retry: true,
  };
}

/**
 * "Add to your emoji": names an image and adds it to the personal pack, or to `ref`'s room
 * pack. Shared by Settings, room settings and, through `ADD_TO_IMAGE_PACK_DIALOG`, the rooms
 * feature. Closes with the added entry, or null. For the personal pack, an account switch
 * closes it with null so nothing is written to the other account; an add already started
 * still finishes on the original account. A room ref pins its own account.
 */
@Component({
  selector: 'trn-add-to-pack-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('settings')],
  imports: [
    TranslocoPipe,
    TrnFieldLockComponent,
    FormField,
    FormRoot,
    TrnButton,
    TrnDialogActions,
    TrnDialogDismiss,
    TrnDialogShellComponent,
    TrnInput,
    TrnLabel,
    TrnRadioGroupComponent,
  ],
  templateUrl: './add-to-pack-dialog.component.html',
})
export class AddToPackDialogComponent {
  private readonly editor = inject(ImagePackEditorService);
  private readonly media = inject(MediaService);
  private readonly matrix = inject(MatrixClientService);
  private readonly dialogRef =
    inject<TrnDialogRef<PackEntry | null>>(TrnDialogRef);
  private readonly destroyRef = inject(DestroyRef);
  private readonly account = this.matrix.activeUserId();
  private readonly translate = settingsTranslator();
  private running: Subscription | null = null;

  protected readonly useAsOptions = computed<readonly TrnRadioOption<UseAs>[]>(
    () => {
      const text = this.translate();
      return [
        {
          value: 'emoticon',
          label: text('settings.imagePacks.useAs.emoticon'),
          testId: 'add-to-pack-use-emoticon',
        },
        {
          value: 'sticker',
          label: text('settings.imagePacks.useAs.sticker'),
          testId: 'add-to-pack-use-sticker',
        },
        {
          value: 'both',
          label: text('settings.imagePacks.useAs.both'),
          testId: 'add-to-pack-use-both',
        },
      ];
    },
  );
  protected readonly model = linkedSignal(() => ({
    shortcode: sanitizeShortcode(this.suggestedName()),
    useAs: 'emoticon' as UseAs,
  }));
  protected readonly busy = signal(false);
  protected readonly addForm = form(this.model, (path) => {
    const hint = (): string => this.translate()(SHORTCODE_HINT);
    required(path.shortcode, { message: hint });
    pattern(path.shortcode, SHORTCODE_PATTERN, { message: hint });
    disabled(path.shortcode, {
      // Still locked while the reason's text has not loaded.
      when: () =>
        this.busy() && (this.translate()('settings.imagePacks.busy') || true),
    });
  });
  protected readonly failure = signal<
    (Failure & { readonly shortcode: string }) | null
  >(null);
  /** A clash or shortcode error, until the shortcode changes. */
  protected readonly shortcodeError = computed(() => {
    const failure = this.failure();
    if (failure?.field && failure.shortcode === this.model().shortcode) {
      return failure.message;
    }
    const field = this.addForm.shortcode();
    return field.touched() ? (field.errors()[0]?.message ?? null) : null;
  });
  protected readonly formError = computed(() => {
    const failure = this.failure();
    return failure && !failure.field ? failure : null;
  });
  protected readonly preview = signal<string | null>(null);
  protected readonly copy = computed(() => {
    const text = this.translate();
    const keys = PACK_COPY[this.ref().kind];
    return { addTitle: text(keys.addTitle), adding: text(keys.adding) };
  });

  readonly input = input.required<AddInput>();
  readonly suggestedName = input.required<string>();
  readonly ref = input<PackRef>(PERSONAL_PACK);

  constructor() {
    effect(() => {
      // A room ref pins its own account, so only the personal pack follows the active one.
      if (
        this.ref().kind === 'personal' &&
        this.matrix.activeUserId() !== this.account
      ) {
        this.close(null);
      }
    });
    effect((onCleanup) => {
      const source = this.input();
      if (source.kind === 'file') {
        const url = URL.createObjectURL(source.file);
        this.preview.set(url);
        onCleanup(() => URL.revokeObjectURL(url));
        return;
      }
      let pinned: string | null = null;
      const subscription = this.media
        .resolveMedia(
          packImagePayload(source.url, source.info, source.body),
          'thumbnail',
        )
        .subscribe({
          next: (url) => {
            this.media.pin(url);
            pinned = url;
            this.preview.set(url);
          },
          error: () => this.preview.set(null),
        });
      onCleanup(() => {
        subscription.unsubscribe();
        this.media.unpin(pinned);
      });
    });
  }

  /** The opener's dismiss guard: no Escape, backdrop or Back while an add runs. */
  canDismiss(): boolean {
    return !this.busy();
  }

  protected setUseAs(useAs: UseAs): void {
    this.model.update((value) => ({ ...value, useAs }));
  }

  protected add(): void {
    if (this.busy()) return;
    if (this.addForm.shortcode().invalid()) {
      this.addForm.shortcode().markAsTouched();
      return;
    }
    const { shortcode, useAs } = this.model();
    this.busy.set(true);
    this.failure.set(null);
    this.running = this.editor
      .add(this.input(), shortcode, USAGES[useAs], this.ref())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (entry) => this.close(entry),
        error: (error: unknown) => {
          this.busy.set(false);
          this.failure.set({
            ...addFailure(error, shortcode, this.ref().kind, this.translate()),
            shortcode,
          });
        },
      });
  }

  protected cancel(): void {
    if (!this.busy()) this.close(null);
  }

  private close(result: PackEntry | null): void {
    this.running?.unsubscribe();
    this.dialogRef.close(result);
  }
}
