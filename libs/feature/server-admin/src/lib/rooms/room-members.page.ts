import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { TranslocoDirective } from '@jsverse/transloco';
import { AvatarComponent } from '@trinity/components/generic-content';
import { serverNameOfUserId } from '@trinity/data-access/room-administration';
import {
  PAGE_SIZE,
  ServerAdminRoomsService,
  type AdminPage,
} from '@trinity/data-access/server-admin';
import { encodeRoomSegment, initialOf } from '@trinity/util/matrix';
import { Observable, forkJoin, map, of } from 'rxjs';
import { ServerAdminNavigation } from '../server-admin-navigation';
import { AdminListRequests } from '../shared/admin-list-requests';
import { AdminListRowComponent } from '../shared/admin-list-row.component';
import { AdminListStatusComponent } from '../shared/admin-list-status.component';
import { KeepListFocusDirective } from '../shared/keep-list-focus.directive';
import { PagedList } from '../shared/paged-list';
import { isNotFound } from '../shared/server-admin-failure';
import { serverAdminTranslator } from '../shared/server-admin-translator';
import { injectRoomAddress } from './room-state';
import { roomLabel } from './room-text';

/** Who is in a room. The server sends every ID at once; the page draws them in parts. */
@Component({
  selector: 'trn-server-admin-room-members',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './room-members.page.html',
  imports: [
    AdminListRowComponent,
    AdminListStatusComponent,
    AvatarComponent,
    KeepListFocusDirective,
    TranslocoDirective,
  ],
})
export class RoomMembersPage {
  private readonly rooms = inject(ServerAdminRoomsService);
  private readonly nav = inject(ServerAdminNavigation);
  private readonly translate = serverAdminTranslator();
  private readonly address = injectRoomAddress();
  private readonly requests = new AdminListRequests(
    'load the members of a room',
    'serverAdmin.room.membersFailed',
  );

  /** What the server answered for the room in the address; null until then. */
  protected readonly answer = signal<{
    readonly room: string;
    readonly members: readonly string[];
  } | null>(null);
  protected readonly list = new PagedList<string>(
    (from) => (from === null ? this.load() : of(this.pageFrom(Number(from)))),
    (userId) => userId,
  );
  protected readonly failure = computed(() => {
    const error = this.list.error();
    return isNotFound(error)
      ? this.translate()('serverAdmin.room.notFound')
      : this.requests.failureText(error);
  });

  protected readonly encodeRoomSegment = encodeRoomSegment;
  protected readonly initialOf = initialOf;
  protected readonly serverNameOfUserId = serverNameOfUserId;

  constructor() {
    effect(() => {
      this.address();
      untracked(() => this.list.reload());
    });
    effect(() => {
      const text = this.translate();
      this.nav.itemTitle.set(
        this.answer() ? text('serverAdmin.room.members') : null,
      );
    });
  }

  /** Whether the acting account's server has a page for this member. */
  protected isLocal(userId: string): boolean {
    const server = serverNameOfUserId(this.nav.accountId() ?? '');
    return userId.startsWith('@') && serverNameOfUserId(userId) === server;
  }

  private load(): Observable<AdminPage<string>> {
    this.answer.set(null);
    const roomId = this.address()?.roomId ?? '';
    return this.requests.load((accountId) =>
      forkJoin({
        room: this.rooms.room(accountId, roomId).pipe(map(roomLabel)),
        members: this.rooms.members(accountId, roomId),
      }).pipe(
        map((answer) => {
          this.answer.set(answer);
          return this.pageFrom(0);
        }),
      ),
    );
  }

  private pageFrom(start: number): AdminPage<string> {
    const members = this.answer()?.members ?? [];
    const end = start + PAGE_SIZE;
    return {
      items: members.slice(start, end),
      next: end < members.length ? String(end) : null,
    };
  }
}
