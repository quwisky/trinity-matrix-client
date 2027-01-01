import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TrnToastService } from '@trinity/components/overlay';
import { IdentityService } from '@trinity/data-access/identity';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { MockProvider } from 'ng-mocks';
import { Subject, firstValueFrom } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { ProfilePictureActions } from './profile-picture-actions';

const PICTURE = new File(['jpeg'], 'photo', { type: 'image/jpeg' });

function setup() {
  const activeUserId = signal('@alice:hs');
  const upload = new Subject<void>();
  const setAvatar = vi.fn((_file: File) => upload.asObservable());
  const showToast = vi.fn();
  TestBed.configureTestingModule({
    providers: [
      ProfilePictureActions,
      provideI18nTesting(['common', 'settings']),
      MockProvider(TrnToastService, { show: showToast }),
      MockProvider(IdentityService, {
        activeUserId: activeUserId.asReadonly(),
        setAvatar,
      }),
    ],
  });
  return {
    actions: TestBed.inject(ProfilePictureActions),
    subscriber: { next: vi.fn(), error: vi.fn(), complete: vi.fn() },
    picture: new Subject<File>(),
    activeUserId,
    upload,
    setAvatar,
    showToast,
  };
}

describe('ProfilePictureActions.save', () => {
  it('does nothing until it is subscribed to', () => {
    const { actions, picture } = setup();
    const cut = vi.fn(() => firstValueFrom(picture));

    actions.save(cut);

    expect(cut).not.toHaveBeenCalled();
    expect(actions.current()).toBeNull();
  });

  it('asks for the picture at once and uploads it when it is ready', async () => {
    const { actions, subscriber, picture, upload, setAvatar } = setup();
    const cut = vi.fn(() => firstValueFrom(picture));

    actions.save(cut).subscribe(subscriber);
    expect(cut).toHaveBeenCalledOnce();
    expect(actions.current()).toBe('uploading');
    expect(setAvatar).not.toHaveBeenCalled();

    picture.next(PICTURE);
    await vi.waitFor(() =>
      expect(setAvatar).toHaveBeenCalledExactlyOnceWith(PICTURE),
    );
    expect(actions.current()).toBe('uploading');

    upload.next();
    upload.complete();
    expect(actions.current()).toBeNull();
    expect(subscriber.complete).toHaveBeenCalledOnce();
  });

  it('hands a failed upload to the subscriber instead of a toast', async () => {
    const { actions, subscriber, picture, upload, setAvatar, showToast } =
      setup();
    const failure = new Error('The server said no');

    actions.save(() => firstValueFrom(picture)).subscribe(subscriber);
    picture.next(PICTURE);
    await vi.waitFor(() => expect(setAvatar).toHaveBeenCalled());
    upload.error(failure);

    expect(subscriber.error).toHaveBeenCalledExactlyOnceWith(failure);
    expect(actions.current()).toBeNull();
    expect(showToast).not.toHaveBeenCalled();
  });

  it('ends with the error of a picture that could not be cut out', async () => {
    const { actions, subscriber, picture, setAvatar } = setup();
    const failure = new Error('No canvas');

    actions.save(() => firstValueFrom(picture)).subscribe(subscriber);
    picture.error(failure);

    await vi.waitFor(() =>
      expect(subscriber.error).toHaveBeenCalledExactlyOnceWith(failure),
    );
    expect(actions.current()).toBeNull();
    expect(setAvatar).not.toHaveBeenCalled();
  });

  it('uploads nothing when the account changed before the picture was ready', async () => {
    const { actions, subscriber, picture, activeUserId, setAvatar } = setup();

    actions.save(() => firstValueFrom(picture)).subscribe(subscriber);
    activeUserId.set('@bob:hs');
    picture.next(PICTURE);

    await vi.waitFor(() => expect(subscriber.complete).toHaveBeenCalledOnce());
    expect(setAvatar).not.toHaveBeenCalled();
    expect(subscriber.error).not.toHaveBeenCalled();
    activeUserId.set('@alice:hs');
    expect(actions.current()).toBeNull();
  });
});
