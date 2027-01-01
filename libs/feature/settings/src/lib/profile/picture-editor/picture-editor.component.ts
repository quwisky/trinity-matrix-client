import { DOCUMENT } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  signal,
  viewChild,
} from '@angular/core';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { TrnActionAvailability, TrnButton } from '@trinity/components/controls';
import { TrnIconComponent } from '@trinity/components/foundations';
import { TrnSpinnerComponent } from '@trinity/components/generic-content';
import {
  TrnDialogActions,
  TrnDialogShellComponent,
} from '@trinity/components/overlay';
import { openPicture, type OpenedPicture } from '@trinity/data-access/media';
import { KeyedError, errorText } from '@trinity/util/matrix';
import { MAX_SCALE, ZOOM_STEP, mediaQuerySignal } from '@trinity/util/ui';
import { settingsTranslator } from '../../shared/settings-translator';
import {
  PictureSourceComponent,
  type PickedPicture,
} from '../picture-source/picture-source.component';
import { ProfilePictureActions } from '../profile-picture-actions';
import { SheetSave } from '../sheet-save';
import { PictureStageComponent } from './picture-stage.component';
import { CENTRED, type Placement } from './placement';

type EditorContent =
  | { readonly kind: 'opening' }
  | { readonly kind: 'refused'; readonly reason: unknown }
  | { readonly kind: 'ready'; readonly picture: OpenedPicture };

const MAX_STILL_BYTES = 30 * 1024 * 1024;
/** Animated pictures are uploaded as they are. */
const MAX_ANIMATED_BYTES = 8 * 1024 * 1024;

/**
 * Settings › Profile › Profile picture. Nothing is uploaded until "Use picture". Open it with
 * the injector of the page that provides `ProfilePictureActions`, and with
 * `autoFocus: '[data-autofocus]'`.
 */
@Component({
  selector: 'trn-picture-editor',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './picture-editor.component.html',
  host: { class: 'block h-full' },
  providers: [provideTranslocoScope('settings')],
  imports: [
    PictureSourceComponent,
    PictureStageComponent,
    TranslocoDirective,
    TrnActionAvailability,
    TrnButton,
    TrnDialogActions,
    TrnDialogShellComponent,
    TrnIconComponent,
    TrnSpinnerComponent,
  ],
})
export class PictureEditorComponent {
  private readonly pictures = inject(ProfilePictureActions);
  private readonly document = inject(DOCUMENT);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly text = settingsTranslator();
  private readonly source = viewChild.required(PictureSourceComponent);
  private readonly stage = viewChild(PictureStageComponent);
  private readonly stageElement = viewChild(PictureStageComponent, {
    read: ElementRef<HTMLElement>,
  });
  private readonly anotherButton =
    viewChild<ElementRef<HTMLButtonElement>>('anotherButton');

  protected readonly maxScale = MAX_SCALE;
  protected readonly zoomStep = ZOOM_STEP;
  protected readonly save = new SheetSave();
  protected readonly isTouch = mediaQuerySignal(
    '(pointer: coarse)',
    inject(DestroyRef),
  );
  protected readonly picked = linkedSignal(() => this.first());
  protected readonly content = signal<EditorContent>({ kind: 'opening' });
  protected readonly placement = signal<Placement>(CENTRED);
  protected readonly zoomPercent = computed(
    () => `${Math.round(this.placement().scale * 100)}%`,
  );
  protected readonly isAnimated = computed(() => {
    const content = this.content();
    return content.kind === 'ready' && content.picture.kind === 'animated';
  });
  protected readonly isLocked = computed(
    () => this.save.busy() || this.content().kind !== 'ready',
  );
  /** Why the picked file can't be used. */
  protected readonly refusal = computed(() => {
    const content = this.content();
    return content.kind === 'refused'
      ? errorText(content.reason, this.text())
      : null;
  });

  readonly first = input.required<PickedPicture>();

  constructor() {
    effect((onCleanup) => {
      const opening = openWithinLimits(this.picked().file);
      let isWanted = true;
      this.content.set({ kind: 'opening' });
      this.placement.set(CENTRED);
      opening.then(
        (picture) => isWanted && this.content.set({ kind: 'ready', picture }),
        (reason: unknown) =>
          isWanted && this.content.set({ kind: 'refused', reason }),
      );
      onCleanup(() => {
        isWanted = false;
        // Without effect on a bitmap the stage has drawn, because the stage closed that one.
        opening.then(closeBitmap, () => undefined);
      });
    });
    effect(() => {
      const stage = this.stageElement()?.nativeElement;
      if (stage && !this.isOtherControlFocused()) {
        stage.focus();
      }
    });
  }

  protected onPicked(picture: PickedPicture): void {
    if (this.save.busy()) return;
    this.save.clearError();
    this.picked.set(picture);
  }

  protected pickAnother(): void {
    if (this.picked().from === 'camera') {
      this.source().takePhoto();
    } else {
      this.source().choose();
    }
  }

  protected zoomTo(scale: number): void {
    this.stage()?.zoomTo(scale);
  }

  protected turn(): void {
    this.stage()?.turn();
  }

  protected usePicture(): void {
    const stage = this.stage();
    if (stage) {
      this.save.run(this.pictures.save(() => stage.result()));
    }
  }

  /** Whether someone moved on from the button that opens the next picture, e.g. to close. */
  private isOtherControlFocused(): boolean {
    const focused = this.document.activeElement;
    return (
      focused !== this.anotherButton()?.nativeElement &&
      this.host.nativeElement.contains(focused)
    );
  }
}

/** Rejects with a `KeyedError` that says why the file can't be used. */
async function openWithinLimits(file: File): Promise<OpenedPicture> {
  // A browser that doesn't know a type, such as HEIC, leaves it empty.
  if (file.type && !file.type.startsWith('image/')) {
    throw new KeyedError('Not a picture.', 'settings.profile.notImage');
  }
  if (file.size > MAX_STILL_BYTES) {
    throw new KeyedError(
      'Picture too large.',
      'settings.profile.pictureEditor.tooLarge',
    );
  }
  const picture = await openPicture(file);
  if (picture.kind === 'animated' && file.size > MAX_ANIMATED_BYTES) {
    throw new KeyedError(
      'Animated picture too large.',
      'settings.profile.pictureEditor.animatedTooLarge',
    );
  }
  return picture;
}

function closeBitmap(picture: OpenedPicture): void {
  if (picture.kind === 'still') {
    picture.bitmap.close();
  }
}
