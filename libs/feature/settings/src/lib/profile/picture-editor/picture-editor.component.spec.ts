import { signal } from '@angular/core';
import { By } from '@angular/platform-browser';
import { TrnDialogRef, TrnToastService } from '@trinity/components/overlay';
import { IdentityService } from '@trinity/data-access/identity';
import {
  UnsupportedPhotoError,
  openPicture,
  type OpenedPicture,
} from '@trinity/data-access/media';
import {
  MediaPickerService,
  PrivacySettingsService,
} from '@trinity/platform-native';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { fireEvent, render, screen } from '@trinity/testing';
import { MockProvider } from 'ng-mocks';
import { Subject, firstValueFrom } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PictureSourceComponent,
  type PickedPicture,
} from '../picture-source/picture-source.component';
import { ProfilePictureActions } from '../profile-picture-actions';
import { PictureEditorComponent } from './picture-editor.component';
import { PictureStageComponent } from './picture-stage.component';
import { CENTRED } from './placement';

vi.mock('@trinity/data-access/media', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@trinity/data-access/media')>()),
  openPicture: vi.fn(),
}));

const MB = 1024 * 1024;
const AREA = 'Your picture. Use the arrow keys to move it.';

function fileOf(type: string, size = 1000): File {
  const file = new File(['x'], 'me', { type });
  Object.defineProperty(file, 'size', { value: size });
  return file;
}
const chosen = (file = fileOf('image/jpeg')): PickedPicture => ({
  file,
  from: 'file',
});
const still = () => {
  const close = vi.fn();
  const bitmap = { width: 4000, height: 2000, close } as unknown as ImageBitmap;
  return { kind: 'still', bitmap, close } satisfies OpenedPicture & {
    close: unknown;
  };
};

async function setup(first = chosen()) {
  const activeUserId = signal('@alice:hs');
  const uploads: Subject<void>[] = [];
  const setAvatar = vi.fn((_file: File) => {
    const upload = new Subject<void>();
    uploads.push(upload);
    return upload.asObservable();
  });
  const close = vi.fn();
  const showToast = vi.fn();
  const { fixture } = await render(PictureEditorComponent, {
    inputs: { first },
    providers: [
      ProfilePictureActions,
      provideI18nTesting(['common', 'settings']),
      MockProvider(TrnDialogRef, {
        close,
        titleId: 'title',
        presentation: 'dialog',
      }),
      MockProvider(TrnToastService, { show: showToast }),
      MockProvider(MediaPickerService, { captureSupported: false }),
      MockProvider(PrivacySettingsService),
      MockProvider(IdentityService, {
        activeUserId: activeUserId.asReadonly(),
        setAvatar,
      }),
    ],
  });
  const source: PictureSourceComponent = fixture.debugElement.query(
    By.directive(PictureSourceComponent),
  ).componentInstance;
  /** Lets waiting promises settle and shows the outcome. */
  const settle = async () => {
    await new Promise((resolve) => setTimeout(resolve));
    fixture.detectChanges();
  };
  const press = (testId: string) => {
    fireEvent.click(screen.getByTestId(testId));
    fixture.detectChanges();
  };
  return {
    fixture,
    source,
    uploads,
    setAvatar,
    close,
    showToast,
    settle,
    press,
    stage: (): PictureStageComponent =>
      fixture.debugElement.query(By.directive(PictureStageComponent))
        .componentInstance,
    detectChanges: () => fixture.detectChanges(),
    pick: (picture: PickedPicture) => {
      source.picked.emit(picture);
      fixture.detectChanges();
    },
    /** Presses "Use picture" and waits until the upload has started. */
    upload: async () => {
      press('picture-use');
      await settle();
    },
  };
}

const use = () => screen.getByTestId<HTMLButtonElement>('picture-use');
const another = () => screen.getByTestId<HTMLButtonElement>('picture-another');
const zoom = () => screen.getByTestId<HTMLInputElement>('picture-zoom');

describe('PictureEditorComponent', () => {
  beforeEach(() => {
    vi.mocked(openPicture).mockImplementation(() => Promise.resolve(still()));
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      translate: vi.fn(),
      rotate: vi.fn(),
      scale: vi.fn(),
      drawImage: vi.fn(),
      getImageData: () => ({ data: [0, 0, 0, 255] }),
    } as unknown as RenderingContext);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(
      (done, type) => done(new Blob(['jpeg'], { type })),
    );
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:picture');
    vi.spyOn(URL, 'revokeObjectURL').mockReturnValue();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(openPicture).mockReset();
  });

  it('opens the picture and uploads nothing by itself', async () => {
    const { settle, setAvatar } = await setup();

    expect(screen.getByRole('status')).toHaveTextContent('Opening picture…');
    expect(screen.queryByTestId('picture-stage')).toBeNull();
    expect(use()).toBeDisabled();
    expect(another()).toBeEnabled();
    await settle();

    expect(screen.getByRole('group', { name: AREA })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(
      'Drag to move, scroll to zoom',
    );
    expect(use()).toBeEnabled();
    expect(setAvatar).not.toHaveBeenCalled();
  });

  it('explains pinching on a touch screen', async () => {
    vi.spyOn(globalThis, 'matchMedia').mockImplementation(
      (query) => ({ matches: query === '(pointer: coarse)' }) as MediaQueryList,
    );
    const { settle } = await setup();
    await settle();

    expect(screen.getByRole('status')).toHaveTextContent(
      'Drag to move, pinch to zoom',
    );
  });

  describe('saving', () => {
    it('uploads the chosen part, locked meanwhile, and closes', async () => {
      const {
        settle,
        stage,
        upload,
        uploads,
        setAvatar,
        close,
        detectChanges,
      } = await setup();
      await settle();
      const part = fileOf('image/jpeg');
      vi.spyOn(stage(), 'result').mockResolvedValue(part);

      await upload();

      expect(setAvatar).toHaveBeenCalledExactlyOnceWith(part);
      expect(use()).toHaveTextContent('Uploading…');
      expect(use()).toHaveAttribute('aria-busy', 'true');
      expect(use()).toHaveAttribute('aria-disabled', 'true');
      expect(screen.getByRole('status')).toHaveTextContent('Uploading…');
      expect(stage().disabled()).toBe(true);
      for (const tool of ['-out', '', '-in']) {
        expect(screen.getByTestId(`picture-zoom${tool}`)).toBeDisabled();
      }
      expect(screen.getByTestId('picture-turn')).toBeDisabled();
      expect(another()).toBeDisabled();
      expect(screen.getByTestId('dialog-close')).toBeEnabled();
      expect(close).not.toHaveBeenCalled();

      uploads[0].next();
      uploads[0].complete();
      detectChanges();
      expect(close).toHaveBeenCalledOnce();
    });

    it('keeps the picture where it was after a failure and tries again', async () => {
      const { settle, stage, press, upload, uploads, setAvatar, close } =
        await setup();
      await settle();
      press('picture-zoom-in');
      press('picture-turn');
      const placement = stage().placement();
      const shown = stage();

      use().focus();
      await upload();
      expect(use()).toHaveFocus();
      // A browser takes the focus from a natively disabled button; jsdom does not.
      expect(use()).toBeEnabled();
      uploads[0].error(new Error('The server said no'));
      await settle();
      expect(use()).toHaveFocus();

      expect(screen.getByRole('alert')).toBe(
        screen.getByTestId('picture-error'),
      );
      expect(screen.getByRole('alert')).toHaveTextContent('The server said no');
      expect(use()).toHaveTextContent('Try again');
      expect(stage()).toBe(shown);
      expect(stage().placement()).toEqual(placement);
      expect(placement).toMatchObject({ scale: 1.5, turns: 1 });
      expect(stage().disabled()).toBe(false);
      expect(close).not.toHaveBeenCalled();

      await upload();
      expect(setAvatar).toHaveBeenCalledTimes(2);
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('shows why the chosen part could not be cut out', async () => {
      const { settle, stage, upload, setAvatar } = await setup();
      await settle();
      vi.spyOn(stage(), 'result').mockRejectedValue(
        new UnsupportedPhotoError(),
      );

      await upload();

      expect(screen.getByRole('alert')).toHaveTextContent(
        "This image can't be used as a photo.",
      );
      expect(setAvatar).not.toHaveBeenCalled();
    });

    it('reports a failure after closing in one toast', async () => {
      const { fixture, settle, upload, uploads, showToast } = await setup();
      await settle();

      await upload();
      fixture.destroy();
      uploads[0].error(new Error('The server said no'));

      expect(showToast).toHaveBeenCalledExactlyOnceWith('The server said no', {
        variant: 'danger',
      });
    });

    it('finishes silently after closing', async () => {
      const { fixture, settle, press, uploads, showToast } = await setup();
      await settle();

      press('picture-use');
      fixture.destroy();
      await vi.waitFor(() => expect(uploads).toHaveLength(1));
      uploads[0].next();
      uploads[0].complete();

      expect(showToast).not.toHaveBeenCalled();
    });
  });

  describe('another picture', () => {
    it.each([
      ['file', 'Choose another', 'choose'],
      ['camera', 'Take another', 'takePhoto'],
    ] as const)('from the %s says "%s"', async (from, name, method) => {
      const { source, press } = await setup({ ...chosen(), from });
      const ask = vi.spyOn(source, method).mockReturnValue();

      // Also while the first one is still opening.
      expect(another()).toHaveTextContent(name);
      press('picture-another');

      expect(ask).toHaveBeenCalledOnce();
    });

    it('replaces the first, without its error and placement', async () => {
      const { settle, press, pick, stage, upload, uploads } = await setup();
      await settle();
      press('picture-zoom-in');
      await upload();
      uploads[0].error(new Error('The server said no'));
      await settle();
      const second = still();
      vi.mocked(openPicture).mockResolvedValue(second);

      pick({ ...chosen(), from: 'camera' });
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.getByRole('status')).toHaveTextContent('Opening picture…');
      expect(zoom().value).toBe('1');
      await settle();

      expect(stage().picture()).toBe(second);
      expect(stage().placement()).toEqual(CENTRED);
      expect(zoom().value).toBe('1');
      expect(use()).toHaveTextContent('Use picture');
      expect(another()).toHaveTextContent('Take another');
    });

    it.each(['first', 'last'])(
      'is shown when the superseded one opens %s',
      async (order) => {
        const slow = new Subject<OpenedPicture>();
        const fast = new Subject<OpenedPicture>();
        vi.mocked(openPicture)
          .mockReturnValueOnce(firstValueFrom(slow))
          .mockReturnValueOnce(firstValueFrom(fast));
        const { pick, settle, stage } = await setup();
        const [first, second] = [still(), still()];

        pick(chosen());
        if (order === 'first') {
          slow.next(first);
          await settle();
          expect(screen.queryByTestId('picture-stage')).toBeNull();
          fast.next(second);
        } else {
          fast.next(second);
          await settle();
          slow.next(first);
        }
        await settle();

        expect(stage().picture()).toBe(second);
        expect(first.close).toHaveBeenCalled();
      },
    );

    it('says nothing when the superseded one is refused', async () => {
      const slow = new Subject<OpenedPicture>();
      vi.mocked(openPicture).mockReturnValueOnce(firstValueFrom(slow));
      const { pick, settle } = await setup();

      pick(chosen());
      await settle();
      slow.error(new UnsupportedPhotoError());
      await settle();

      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.getByTestId('picture-stage')).toBeInTheDocument();
    });

    it('is ignored while the first one uploads', async () => {
      const { settle, upload, pick, stage } = await setup();
      await settle();
      const shown = stage().picture();
      await upload();

      pick(chosen());
      await settle();

      expect(stage().picture()).toBe(shown);
      expect(openPicture).toHaveBeenCalledOnce();
    });

    it('frees a picture that opens after the editor was closed', async () => {
      const opening = new Subject<OpenedPicture>();
      vi.mocked(openPicture).mockReturnValue(firstValueFrom(opening));
      const { fixture } = await setup();
      const picture = still();

      fixture.destroy();
      opening.next(picture);

      await vi.waitFor(() => expect(picture.close).toHaveBeenCalled());
    });
  });

  describe('a refused file', () => {
    it.each([
      ['a text file', fileOf('text/plain'), 'Please choose an image file.'],
      [
        'over 30 MB',
        fileOf('image/jpeg', 30 * MB + 1),
        'That picture is too large (max 30 MB).',
      ],
    ])('%s is not even read', async (_label, file, reason) => {
      const { settle } = await setup(chosen(file));
      await settle();

      expect(screen.getByRole('alert')).toHaveTextContent(reason);
      expect(screen.getByTestId('picture-error')).toBeInTheDocument();
      expect(openPicture).not.toHaveBeenCalled();
      expect(screen.queryByTestId('picture-stage')).toBeNull();
      expect(screen.queryByTestId('picture-zoom')).toBeNull();
      expect(screen.queryByTestId('picture-use')).toBeNull();
      expect(another()).toBeEnabled();
    });

    it('an animated one over 8 MB has its own limit', async () => {
      const file = fileOf('image/gif', 8 * MB + 1);
      vi.mocked(openPicture).mockResolvedValue({ kind: 'animated', file });
      const { settle } = await setup(chosen(file));
      await settle();

      expect(screen.getByRole('alert')).toHaveTextContent(
        'That animated picture is too large (max 8 MB).',
      );
      expect(screen.queryByTestId('picture-use')).toBeNull();
    });

    it('one that cannot be read says so', async () => {
      vi.mocked(openPicture).mockRejectedValue(new UnsupportedPhotoError());
      const { settle } = await setup();
      await settle();

      expect(screen.getByRole('alert')).toHaveTextContent(
        "This image can't be used as a photo. Choose a JPEG, PNG, GIF or WebP image.",
      );
    });

    it('can be followed by a picture', async () => {
      const { settle, pick } = await setup(chosen(fileOf('text/plain')));
      await settle();

      pick(chosen());
      await settle();

      expect(screen.queryByRole('alert')).toBeNull();
      expect(use()).toBeEnabled();
    });
  });

  it.each([
    ['a still picture of 30 MB', 30 * MB, 'image/jpeg'],
    // Some browsers don't know this type and leave it empty.
    ['a file without a type', 1000, ''],
  ])('opens %s', async (_label, size, type) => {
    const file = fileOf(type, size);
    const { settle } = await setup(chosen(file));
    await settle();

    expect(openPicture).toHaveBeenCalledExactlyOnceWith(file);
    expect(use()).toBeEnabled();
  });

  it('shows an animated picture of 8 MB with a note instead of tools', async () => {
    const file = fileOf('image/gif', 8 * MB);
    vi.mocked(openPicture).mockResolvedValue({ kind: 'animated', file });
    const { settle, upload, setAvatar } = await setup(chosen(file));
    await settle();

    const note =
      "Animated pictures can't be moved or zoomed, because that would stop the animation.";
    expect(screen.getByTestId('picture-note')).toHaveTextContent(note);
    expect(screen.getByRole('status')).toHaveTextContent(note);
    for (const tool of ['zoom-out', 'zoom', 'zoom-in', 'turn']) {
      expect(screen.queryByTestId(`picture-${tool}`)).toBeNull();
    }
    expect(screen.getByTestId('picture-stage')).toHaveAccessibleName(
      'Profile picture',
    );

    await upload();
    expect(setAvatar).toHaveBeenCalledExactlyOnceWith(file);
  });

  describe('tools', () => {
    it('zoom with a slider from 1 to 4', async () => {
      const { settle, stage, detectChanges } = await setup();
      await settle();

      expect(screen.getByRole('slider', { name: 'Zoom' })).toBe(zoom());
      expect(zoom()).toMatchObject({ min: '1', max: '4', value: '1' });
      fireEvent.input(zoom(), { target: { value: '1.5' } });
      detectChanges();

      expect(stage().placement().scale).toBe(1.5);
      expect(zoom()).toHaveAttribute('aria-valuetext', '150%');
    });

    it('move the slider when the picture is zoomed another way', async () => {
      const { settle, stage, detectChanges } = await setup();
      await settle();

      stage().zoomTo(3);
      detectChanges();

      expect(zoom().value).toBe('3');
      expect(zoom()).toHaveAttribute('aria-valuetext', '300%');
    });

    it('zoom in and out in steps and stay focusable at the ends', async () => {
      const { settle, stage, press } = await setup();
      await settle();
      const zoomIn = screen.getByRole('button', { name: 'Zoom in' });
      const zoomOut = screen.getByRole('button', { name: 'Zoom out' });

      expect(zoomOut).toHaveAttribute('aria-disabled', 'true');
      press('picture-zoom-in');
      expect(stage().placement().scale).toBe(1.5);
      expect(zoomOut).not.toHaveAttribute('aria-disabled');

      zoomIn.focus();
      for (let i = 0; i < 4; i++) press('picture-zoom-in');
      expect(stage().placement().scale).toBe(4);
      expect(zoomIn).toHaveAttribute('aria-disabled', 'true');
      expect(zoomIn).toHaveFocus();

      press('picture-zoom-out');
      expect(stage().placement().scale).toBeCloseTo(4 / 1.5);
    });

    it('turn the picture to the right', async () => {
      const { settle, stage } = await setup();
      await settle();

      fireEvent.click(
        screen.getByRole('button', { name: 'Turn to the right' }),
      );

      expect(stage().placement().turns).toBe(1);
    });
  });

  describe('focus', () => {
    it('moves to the picture once it is open', async () => {
      const { settle } = await setup();
      expect(another()).toHaveAttribute('data-autofocus');
      another().focus();

      await settle();

      expect(screen.getByTestId('picture-stage')).toHaveFocus();
    });

    it('moves from the button to the next picture', async () => {
      const { settle, pick } = await setup();
      await settle();
      another().focus();

      pick(chosen());
      expect(another()).toHaveFocus();
      await settle();

      expect(screen.getByTestId('picture-stage')).toHaveFocus();
    });

    it('stays on the close button when someone went there', async () => {
      const { settle } = await setup();
      screen.getByTestId('dialog-close').focus();

      await settle();

      expect(screen.getByTestId('dialog-close')).toHaveFocus();
    });
  });
});
