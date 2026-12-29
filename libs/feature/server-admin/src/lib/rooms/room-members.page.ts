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
import {
  AvatarComponent,
  EmptyStateComponent,
} from '@trinity/components/generic-content';
import { serverNameOfUserId } from '@trinity/data-access/room-administration';
import {
  PAGE_SIZE,
  ServerAdminRoomsService,
  type AdminPage,
} from '@trinity/data-access/server-admin';
import {
  encodeRoomSegment,
  initialOf,
  reportMatrixRequestFailure,
} from '@trinity/util/matrix';
import { Observable, catchError, forkJoin, map, of, throwError } from 'rxjs';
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

interface Answer {
  /** The room's name, or what stands in for it. */
  readonly room: string;
  readonly members: readonly string[];
}

/** Who is in a room. The server sends every ID at once; the page draws them in parts. */
@Component({
  selector: 'trn-server-admin-room-members',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './room-members.page.html',
  imports: [
    AdminListRowComponent,
    AdminListStatusComponent,
    AvatarComponent,
    EmptyStateComponent,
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

  /** What the server answered for the room in the address; null until then, or when it failed. */
  protected readonly answer = signal<Answer | 'not-found' | null>(null);
  protected readonly loaded = computed(() => {
    const answer = this.answer();
    return answer === 'not-found' ? null : answer;
  });
  protected readonly list = new PagedList<string>(
    (from) => (from === null ? this.load() : of(this.pageFrom(Number(from)))),
    (userId) => userId,
  );
  protected readonly failure = computed(() =>
    this.requests.failureText(this.list.error()),
  );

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
        this.loaded() ? text('serverAdmin.room.members') : null,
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
        room: this.readLabel(accountId, roomId),
        members: this.rooms.members(accountId, roomId),
      }).pipe(
        catchError((error: unknown) =>
          isNotFound(error)
            ? of('not-found' as const)
            : throwError(() => error),
        ),
        map((answer) => {
          this.answer.set(answer);
          return this.pageFrom(0);
        }),
      ),
    );
  }

  /** The members are worth showing without the room's name, unless the room is gone. */
  private readLabel(accountId: string, roomId: string): Observable<string> {
    return this.rooms.room(accountId, roomId).pipe(
      map(roomLabel),
      catchError((error: unknown) => {
        if (isNotFound(error)) throw error;
        reportMatrixRequestFailure("load a room's name", error);
        return of(roomId);
      }),
    );
  }

  private pageFrom(start: number): AdminPage<string> {
    const members = this.loaded()?.members ?? [];
    const end = start + PAGE_SIZE;
    return {
      items: members.slice(start, end),
      next: end < members.length ? String(end) : null,
    };
  }
}
