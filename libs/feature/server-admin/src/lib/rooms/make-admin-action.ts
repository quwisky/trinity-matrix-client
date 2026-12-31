import { inject, type Signal } from '@angular/core';
import { TrnAlertService } from '@trinity/components/overlay';
import {
  ServerAdminRoomAdminsService,
  type MadeAdmin,
  type RoomPerson,
} from '@trinity/data-access/server-admin';
import {
  M_USER_SUSPENDED,
  describeMatrixRequestFailure,
} from '@trinity/util/matrix';
import { tap } from 'rxjs';
import { ServerAdminNavigation } from '../server-admin-navigation';
import { AdminAction } from '../shared/admin-action';
import { isRefusal, isUncertain } from '../shared/server-admin-failure';
import { serverAdminTranslator } from '../shared/server-admin-translator';
import { RoomAdminsStore } from './room-admins-store';
import type { RoomAddress } from './room-state';

const NOT_DONE: Record<Exclude<MadeAdmin['outcome'], 'made'>, string> = {
  'not-in-room': 'serverAdmin.room.choose.notInRoom',
  'nobody-left': 'serverAdmin.room.choose.noHandover',
  'not-made': 'serverAdmin.room.choose.notMade',
};

/** Makes a member an admin of the room and goes back. Build it in an injection context. */
export class MakeAdminAction {
  private readonly service = inject(ServerAdminRoomAdminsService);
  private readonly store = inject(RoomAdminsStore);
  private readonly nav = inject(ServerAdminNavigation);
  private readonly alert = inject(TrnAlertService);
  private readonly translate = serverAdminTranslator();
  private readonly action: AdminAction;

  readonly busy: Signal<boolean>;
  /** Why the last try failed, in the user's language; null once another has started. */
  readonly error: Signal<string | null>;

  /** `address` names the room the page shows. */
  constructor(address: Signal<RoomAddress | null>) {
    this.action = new AdminAction(address);
    this.busy = this.action.busy;
    this.error = this.action.error;
  }

  choose(address: RoomAddress, person: RoomPerson): void {
    const handover = this.store.handover();
    if (handover?.kind !== 'possible') return;
    const text = this.translate();
    const name = nameOf(person);
    const search = this.store.search();
    this.action.run<true, MadeAdmin>({
      operation: 'make a member an admin of a room',
      subject: name,
      confirm$: (left$) =>
        this.alert.confirm$({
          ...this.question(person, handover.by),
          closeWhen: left$,
        }),
      request: () =>
        this.service
          .makeAdmin(address.accountId, address.roomId, person.userId)
          .pipe(
            tap({
              next: ({ outcome, admins }) => {
                this.store.accept(address, admins, null);
                if (outcome === 'made') this.store.clearSearch(address, search);
              },
              // Not in `reload`, which a page that was left skips.
              error: (error: unknown) => {
                if (isUncertain(error)) this.store.reloadRoom(address);
              },
            }),
          ),
      notDone: ({ outcome }) =>
        outcome === 'made' ? null : text(NOT_DONE[outcome]),
      done: ({ admins }) => {
        // Named only here: after the page was left, it would be announced on some later visit.
        this.store.accept(address, admins, name);
        this.nav.up();
      },
      fallback: text('serverAdmin.room.choose.failed'),
      uncertain: text('serverAdmin.room.choose.uncertain'),
      reason: (error) => this.refusalText(error),
    });
  }

  /** Gives the user ID too, because people choose their names and may choose someone else's. */
  private question(person: RoomPerson, by: RoomPerson) {
    const text = this.translate();
    const words = {
      name: nameOf(person),
      room: this.store.roomName(),
      by: nameOf(by),
    };
    const message = text('serverAdmin.question.makeAdmin.message', words);
    const userId = text('serverAdmin.question.userId', {
      userId: person.userId,
    });
    return {
      header: text('serverAdmin.question.makeAdmin.title', words),
      message:
        person.displayName === null ? message : `${message}\n\n${userId}`,
      confirmText: text('serverAdmin.question.makeAdmin.confirm'),
    };
  }

  /** The shared text for a suspension would say that the acting account is the suspended one. */
  private refusalText(error: unknown): string | null {
    const { errcode } = describeMatrixRequestFailure(error).diagnostic;
    if (errcode === M_USER_SUSPENDED) {
      return this.translate()('serverAdmin.room.choose.suspended');
    }
    return isRefusal(error)
      ? this.translate()('serverAdmin.room.choose.failed')
      : null;
  }
}

function nameOf({ displayName, userId }: RoomPerson): string {
  return displayName ?? userId;
}
