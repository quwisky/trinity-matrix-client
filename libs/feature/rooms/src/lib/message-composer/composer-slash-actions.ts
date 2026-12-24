import { DestroyRef, inject, type Signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { TrnToastService } from '@trinity/components/overlay';
import {
  MAX_OWN_ROOM_DISPLAY_NAME_LENGTH,
  RoomOwnProfileService,
} from '@trinity/data-access/room-administration';
import { parseSlashAction } from '@trinity/util/matrix';
import { injectRoomsTranslate } from '../shared/rooms-translator';

export interface ComposerSlashActionPorts {
  readonly accountId: Signal<string | null>;
  readonly roomId: Signal<string | null>;
  /** Show where the person picks their picture for this room. */
  readonly openOwnRoomProfile: () => void;
  /** The command took effect; `text` is what ran, so the box can let go of it. */
  readonly done: (text: string) => void;
}

/**
 * Runs the slash commands that act on the room instead of sending a message. A command that
 * fails says why in a toast and leaves its text in the box. Construct it in an injection context.
 */
export class ComposerSlashActions {
  private readonly ownProfile = inject(RoomOwnProfileService);
  private readonly toast = inject(TrnToastService);
  private readonly translate = injectRoomsTranslate();
  private readonly destroyRef = inject(DestroyRef);

  constructor(private readonly ports: ComposerSlashActionPorts) {}

  /** Run `text` when it is an action command; false when it is not one and should be sent. */
  run(text: string): boolean {
    const action = parseSlashAction(text);
    if (!action) return false;
    if (action.command === 'myroomavatar') {
      this.ports.openOwnRoomProfile();
      this.ports.done(text);
    } else {
      this.setOwnRoomName(action.arg, text);
    }
    return true;
  }

  private setOwnRoomName(typed: string, text: string): void {
    // A name is one line: a line break typed with Shift+Enter becomes a space.
    const name = typed.replace(/\s+/g, ' ');
    if (name.length > MAX_OWN_ROOM_DISPLAY_NAME_LENGTH) {
      this.showError('composer.slash.nameTooLong', {
        max: MAX_OWN_ROOM_DISPLAY_NAME_LENGTH,
      });
      return;
    }
    const accountId = this.ports.accountId();
    const roomId = this.ports.roomId();
    if (!accountId || !roomId) {
      this.showError('composer.slash.nameNotChanged');
      return;
    }
    const target = { accountId, roomId };
    const write = name
      ? this.ownProfile.setOwnRoomProfile(target, { displayName: name })
      : this.ownProfile.resetOwnRoomProfile(target, 'name');
    write.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: () => this.ports.done(text),
      error: () => this.showError('composer.slash.nameNotChanged'),
    });
  }

  private showError(key: string, params?: Record<string, unknown>): void {
    this.toast.show(this.translate(key, params), {
      duration: 6000,
      variant: 'danger',
    });
  }
}
