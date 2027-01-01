import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TrnToastService } from '@trinity/components/overlay';
import { IdentityService } from '@trinity/data-access/identity';
import {
  CapturePermissionDeniedError,
  MediaPickerService,
  NoCameraError,
  PrivacySettingsService,
  type CapturedMedia,
} from '@trinity/platform-native';
import { HostSystemUiService } from '@trinity/runtime/host';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { fireEvent, render, screen } from '@trinity/testing';
import { MockProvider } from 'ng-mocks';
import { type Observable, Subject, of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  PictureSourceComponent,
  type PickedPicture,
} from './picture-source.component';

const platform = vi.hoisted(() => ({ mobile: false }));

vi.mock('@trinity/platform-native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@trinity/platform-native')>()),
  isMobileOs: () => platform.mobile,
}));

const PICTURE = new File([new Uint8Array([1])], 'me.png', {
  type: 'image/png',
});
const PHOTO: CapturedMedia = { file: PICTURE, hints: {} };

async function setup(
  options: {
    mobile?: boolean;
    native?: boolean;
    saveToGallery?: boolean;
    capture?: () => Observable<CapturedMedia | null>;
  } = {},
) {
  platform.mobile = options.mobile ?? options.native ?? false;
  const activeUserId = signal<string | null>('@alice:hs');
  const capturePhoto = vi.fn(options.capture ?? (() => of(PHOTO)));
  const showToast = vi.fn();
  const picked = vi.fn<(picture: PickedPicture) => void>();
  const { fixture } = await render(PictureSourceComponent, {
    on: { picked },
    providers: [
      provideI18nTesting(['settings']),
      MockProvider(TrnToastService, { show: showToast }),
      MockProvider(IdentityService, {
        activeUserId: activeUserId.asReadonly(),
      }),
      MockProvider(PrivacySettingsService, {
        saveCapturesToGallery: signal(
          options.saveToGallery ?? true,
        ).asReadonly(),
      }),
      MockProvider(MediaPickerService, {
        captureSupported: options.native ?? false,
        capturePhoto,
      }),
    ],
  });
  const input = (testId: string) =>
    screen.getByTestId<HTMLInputElement>(testId);
  const clickSpy = (testId: string) =>
    vi.spyOn(input(testId), 'click').mockImplementation(() => undefined);
  const deliver = (testId: string) => {
    Object.defineProperty(input(testId), 'files', {
      value: [PICTURE],
      configurable: true,
    });
    fireEvent.change(input(testId));
  };
  return {
    fixture,
    source: fixture.componentInstance,
    activeUserId,
    capturePhoto,
    showToast,
    picked,
    input,
    clickSpy,
    deliver,
  };
}

describe('PictureSourceComponent', () => {
  afterEach(() => (platform.mobile = false));

  it('offers only the file chooser on a computer', async () => {
    const { source, clickSpy, capturePhoto } = await setup();
    const camera = clickSpy('avatar-camera-input');

    source.takePhoto();

    expect(source.canTakePhoto).toBe(false);
    expect(camera).not.toHaveBeenCalled();
    expect(capturePhoto).not.toHaveBeenCalled();
  });

  it('opens the file chooser and hands over the chosen file', async () => {
    const { source, clickSpy, deliver, input, picked } = await setup();
    const chooser = clickSpy('avatar-input');
    const emptied = vi.spyOn(input('avatar-input'), 'value', 'set');

    source.choose();
    expect(chooser).toHaveBeenCalledOnce();
    deliver('avatar-input');

    expect(picked).toHaveBeenCalledExactlyOnceWith({
      file: PICTURE,
      from: 'file',
    });
    expect(emptied).toHaveBeenCalledWith('');
  });

  it('opens the camera input at once on a phone’s browser', async () => {
    const { source, clickSpy, deliver, input, picked } = await setup({
      mobile: true,
    });
    const camera = clickSpy('avatar-camera-input');

    source.takePhoto();
    expect(camera).toHaveBeenCalledOnce();
    expect(input('avatar-camera-input')).toHaveAttribute('accept', 'image/*');
    expect(input('avatar-camera-input')).toHaveAttribute('capture', 'user');
    deliver('avatar-camera-input');

    expect(source.canTakePhoto).toBe(true);
    expect(picked).toHaveBeenCalledExactlyOnceWith({
      file: PICTURE,
      from: 'camera',
    });
  });

  it.each([true, false])(
    'takes a front camera photo in the phone apps, saving to the gallery: %s',
    async (saveToGallery) => {
      const { source, capturePhoto, picked } = await setup({
        native: true,
        saveToGallery,
      });

      source.takePhoto();

      expect(capturePhoto).toHaveBeenCalledExactlyOnceWith({
        saveToGallery,
        front: true,
      });
      expect(picked).toHaveBeenCalledExactlyOnceWith({
        file: PICTURE,
        from: 'camera',
      });
    },
  );

  it('opens one camera at a time and says nothing when cancelled', async () => {
    const camera = new Subject<CapturedMedia | null>();
    const { source, capturePhoto, picked, showToast } = await setup({
      native: true,
      capture: () => camera,
    });

    source.takePhoto();
    source.takePhoto();
    expect(capturePhoto).toHaveBeenCalledOnce();
    camera.next(null);
    camera.complete();

    expect(picked).not.toHaveBeenCalled();
    expect(showToast).not.toHaveBeenCalled();
    source.takePhoto();
    expect(capturePhoto).toHaveBeenCalledTimes(2);
  });

  it.each([
    [
      new CapturePermissionDeniedError('camera'),
      "Trinity Chat can't use the camera. Allow camera access in your device settings.",
    ],
    [
      new CapturePermissionDeniedError('photos'),
      "Trinity Chat can't save to your photo library. Allow photo access in your device settings, or turn off saving under Privacy.",
    ],
    [new NoCameraError(), 'This device has no camera.'],
    [new Error('plugin'), 'Could not take a photo. Try again.'],
  ])('reports %s in one toast', async (error, message) => {
    const { source, capturePhoto, showToast } = await setup({
      native: true,
      capture: () => throwError(() => error),
    });

    source.takePhoto();

    expect(showToast).toHaveBeenCalledExactlyOnceWith(message, {
      duration: 4000,
      variant: 'danger',
    });
    source.takePhoto();
    expect(capturePhoto).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['choose', 'avatar-input'],
    ['takePhoto', 'avatar-camera-input'],
  ] as const)(
    'drops the file of %s after an account change',
    async (method, testId) => {
      const { source, activeUserId, clickSpy, deliver, picked } = await setup({
        mobile: true,
      });
      clickSpy(testId);

      source[method]();
      activeUserId.set('@bob:hs');
      deliver(testId);

      expect(picked).not.toHaveBeenCalled();
    },
  );

  it('drops the native photo after an account change', async () => {
    const camera = new Subject<CapturedMedia | null>();
    const { source, activeUserId, picked } = await setup({
      native: true,
      capture: () => camera,
    });

    source.takePhoto();
    activeUserId.set('@bob:hs');
    camera.next(PHOTO);

    expect(picked).not.toHaveBeenCalled();
  });

  it('says nothing about a camera failure after an account change', async () => {
    const camera = new Subject<CapturedMedia | null>();
    const { source, activeUserId, showToast } = await setup({
      native: true,
      capture: () => camera,
    });

    source.takePhoto();
    activeUserId.set('@bob:hs');
    camera.error(new NoCameraError());

    expect(showToast).not.toHaveBeenCalled();
  });

  it('drops the native photo once it is gone', async () => {
    const camera = new Subject<CapturedMedia | null>();
    const { source, fixture, picked } = await setup({
      native: true,
      capture: () => camera,
    });

    source.takePhoto();
    fixture.destroy();
    camera.next(PHOTO);

    expect(camera.observed).toBe(false);
    expect(picked).not.toHaveBeenCalled();
  });

  it.each(['avatar-input', 'avatar-camera-input'])(
    'counts the chooser of %s as Trinity’s own system UI while it is open',
    async (testId) => {
      const { input } = await setup();
      const ui = TestBed.inject(HostSystemUiService);

      input(testId).click();
      expect(ui.active()).toBe(true);
      input(testId).dispatchEvent(new Event('cancel'));
      expect(ui.active()).toBe(false);
    },
  );
});
