import { signal } from '@angular/core';
import { render } from '@trinity/testing';
import {
  RoomOwnProfileService,
  type OwnRoomProfile,
} from '@trinity/data-access/room-administration';
import { MockProvider } from 'ng-mocks';
import { Subject, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { RoomSettingsDraftService } from '../room-settings-draft.service';
import { RoomOwnProfileComponent } from './room-own-profile.component';

const TARGET = { accountId: '@opening:hs', roomId: '!room:hs' } as const;

async function build(
  ownProfile: OwnRoomProfile = {
    displayName: 'Ada',
    avatarMxc: null,
    differsFromAccount: false,
  },
) {
  const snapshot = signal({ target: TARGET, ownProfile });
  const targetAvailable = signal(true);
  const setOwnRoomProfile = vi.fn(() => of(undefined));
  const resetOwnRoomProfile = vi.fn(() => of(undefined));
  const { fixture, container } = await render(RoomOwnProfileComponent, {
    providers: [
      MockProvider(RoomSettingsDraftService, {
        snapshot: snapshot.asReadonly() as never,
        targetAvailable: targetAvailable.asReadonly(),
      }),
      MockProvider(RoomOwnProfileService, {
        setOwnRoomProfile,
        resetOwnRoomProfile,
      }),
    ],
  });
  const find = <T extends HTMLElement>(testId: string) =>
    container.querySelector<T>(`[data-testid="${testId}"]`);
  const typeName = (name: string) => {
    const input = find<HTMLInputElement>('room-own-profile-name');
    if (!input) throw new Error('The name field is missing.');
    input.value = name;
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  };
  return {
    fixture,
    find,
    typeName,
    snapshot,
    targetAvailable,
    setOwnRoomProfile,
    resetOwnRoomProfile,
  };
}

describe('RoomOwnProfileComponent', () => {
  it('shows the name this account has in the room and nothing to save or reset', async () => {
    const { find } = await build();

    expect(find<HTMLInputElement>('room-own-profile-name')?.value).toBe('Ada');
    expect(
      find<HTMLButtonElement>('room-own-profile-save-name')?.disabled,
    ).toBe(true);
    expect(find('room-own-profile-reset')).toBeNull();
  });

  it('saves a changed name for this room only', async () => {
    const { find, typeName, setOwnRoomProfile } = await build();

    typeName('  Countess ');
    find('room-own-profile-save-name')?.click();

    expect(setOwnRoomProfile).toHaveBeenCalledWith(TARGET, {
      displayName: 'Countess',
    });
  });

  it('saves on Enter, but not on the Enter that confirms an input method candidate', async () => {
    const { find, typeName, setOwnRoomProfile } = await build();
    const press = (init: KeyboardEventInit) =>
      find('room-own-profile-name')?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', ...init }),
      );

    typeName('エイダ');
    press({ isComposing: true });
    expect(setOwnRoomProfile).not.toHaveBeenCalled();

    press({});
    expect(setOwnRoomProfile).toHaveBeenCalledOnce();
  });

  it('does not offer to save a name that only differs by spaces', async () => {
    const { find, typeName } = await build();

    typeName(' Ada ');

    expect(
      find<HTMLButtonElement>('room-own-profile-save-name')?.disabled,
    ).toBe(true);
  });

  it('caps the name at 256 characters', async () => {
    const { find, typeName } = await build();

    typeName('a'.repeat(257));

    expect(
      find<HTMLButtonElement>('room-own-profile-save-name')?.disabled,
    ).toBe(true);
  });

  it('uploads a picked picture for this room only', async () => {
    const { fixture, setOwnRoomProfile } = await build();
    const file = new File(['x'], 'me.png', { type: 'image/png' });
    const input = (
      fixture.nativeElement as HTMLElement
    ).querySelector<HTMLInputElement>('input[type=file]');
    if (!input) throw new Error('The file input is missing.');
    Object.defineProperty(input, 'files', { value: [file] });

    input.dispatchEvent(new Event('change'));

    expect(setOwnRoomProfile).toHaveBeenCalledWith(TARGET, { avatar: file });
  });

  it('offers "Use my profile" when the room differs and resets on click', async () => {
    const { fixture, find, snapshot, resetOwnRoomProfile } = await build({
      displayName: 'Countess',
      avatarMxc: 'mxc://hs/room',
      differsFromAccount: true,
    });

    find('room-own-profile-reset')?.click();
    expect(resetOwnRoomProfile).toHaveBeenCalledWith(TARGET);

    snapshot.set({
      target: TARGET,
      ownProfile: {
        displayName: 'Ada',
        avatarMxc: null,
        differsFromAccount: false,
      },
    });
    fixture.detectChanges();

    expect(find<HTMLInputElement>('room-own-profile-name')?.value).toBe('Ada');
    expect(find('room-own-profile-reset')).toBeNull();
  });

  it('says so when the name could not be saved and keeps the edit', async () => {
    const { fixture, find, typeName, setOwnRoomProfile } = await build();
    setOwnRoomProfile.mockReturnValue(throwError(() => new Error('nope')));

    typeName('Countess');
    find('room-own-profile-save-name')?.click();
    fixture.detectChanges();

    expect(find('room-own-profile-feedback')?.textContent).toContain(
      'Could not',
    );
    expect(find<HTMLInputElement>('room-own-profile-name')?.value).toBe(
      'Countess',
    );
  });

  it('says so when the account profile could not be put back', async () => {
    const { fixture, find, resetOwnRoomProfile } = await build({
      displayName: 'Countess',
      avatarMxc: null,
      differsFromAccount: true,
    });
    resetOwnRoomProfile.mockReturnValue(throwError(() => new Error('nope')));

    find('room-own-profile-reset')?.click();
    fixture.detectChanges();

    expect(find('room-own-profile-feedback')?.textContent).toContain(
      'Could not restore',
    );
    expect(find('room-own-profile-reset')).not.toBeNull();
  });

  it('locks every control while the room is unavailable to the account', async () => {
    const { fixture, find, targetAvailable } = await build({
      displayName: 'Countess',
      avatarMxc: null,
      differsFromAccount: true,
    });

    targetAvailable.set(false);
    fixture.detectChanges();

    expect(find<HTMLInputElement>('room-own-profile-name')?.disabled).toBe(
      true,
    );
    expect(
      find<HTMLButtonElement>('room-own-profile-save-name')?.disabled,
    ).toBe(true);
    expect(find<HTMLButtonElement>('room-own-profile-reset')?.disabled).toBe(
      true,
    );
    expect(
      find('room-own-profile-picture')?.getAttribute('aria-disabled'),
    ).toBe('true');
  });

  it('holds the picture and the reset back while a name is being saved', async () => {
    const { fixture, find, typeName, setOwnRoomProfile } = await build({
      displayName: 'Ada',
      avatarMxc: null,
      differsFromAccount: true,
    });
    const saving = new Subject<undefined>();
    setOwnRoomProfile.mockReturnValue(saving);

    typeName('Countess');
    find('room-own-profile-save-name')?.click();
    fixture.detectChanges();

    expect(find<HTMLButtonElement>('room-own-profile-picture')?.disabled).toBe(
      true,
    );
    expect(find<HTMLButtonElement>('room-own-profile-reset')?.disabled).toBe(
      true,
    );

    saving.next(undefined);
    saving.complete();
    fixture.detectChanges();

    expect(find<HTMLButtonElement>('room-own-profile-picture')?.disabled).toBe(
      false,
    );
  });

  it('holds the name back while a picture is uploading', async () => {
    const { fixture, find, setOwnRoomProfile } = await build();
    setOwnRoomProfile.mockReturnValue(new Subject<undefined>());
    const input = (
      fixture.nativeElement as HTMLElement
    ).querySelector<HTMLInputElement>('input[type=file]');
    if (!input) throw new Error('The file input is missing.');
    Object.defineProperty(input, 'files', {
      value: [new File(['x'], 'me.png', { type: 'image/png' })],
    });

    input.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    expect(find<HTMLInputElement>('room-own-profile-name')?.disabled).toBe(
      true,
    );
  });

  it('reports a typed, unsaved name and can drop it', async () => {
    const { fixture, find, typeName } = await build();
    const component = fixture.componentInstance;
    expect(component.nameDirty()).toBe(false);

    typeName('Countess');
    expect(component.nameDirty()).toBe(true);

    component.discardName();
    fixture.detectChanges();
    expect(component.nameDirty()).toBe(false);
    expect(find<HTMLInputElement>('room-own-profile-name')?.value).toBe('Ada');
  });
});
