import {
  DestroyRef,
  Injectable,
  computed,
  effect,
  inject,
  signal,
  untracked,
  type Signal,
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute } from '@angular/router';
import {
  ServerAdminRoomsService,
  type AdminRoom,
} from '@trinity/data-access/server-admin';
import {
  decodeRoomSegment,
  reportMatrixRequestFailure,
} from '@trinity/util/matrix';
import {
  EMPTY,
  Observable,
  Subscription,
  catchError,
  map,
  of,
  tap,
} from 'rxjs';
import { ServerAdminNavigation } from '../server-admin-navigation';
import {
  isNotFound,
  loadFailureReporter,
} from '../shared/server-admin-failure';
import { serverAdminTranslator } from '../shared/server-admin-translator';

/** Which room the address names, and the account it is read as. */
export interface RoomAddress {
  readonly accountId: string;
  readonly roomId: string;
}

type View =
  | { readonly kind: 'loading' | 'not-found' }
  | { readonly kind: 'failed'; readonly text: string }
  | {
      readonly kind: 'loaded';
      readonly room: AdminRoom;
      /** Said when a change was made but the room could not be read again. */
      readonly outdated: string | null;
    };

/** The room in the address of a page; a new object only for another room or account. */
export function injectRoomAddress(): Signal<RoomAddress | null> {
  const { accountId } = inject(ServerAdminNavigation);
  const params = toSignal(inject(ActivatedRoute).paramMap, {
    requireSync: true,
  });
  return computed(
    () => {
      const acting = accountId();
      const roomId = decodeRoomSegment(params().get('room') ?? '');
      return acting === null || roomId === null
        ? null
        : { accountId: acting, roomId };
    },
    {
      equal: (a, b) => a?.accountId === b?.accountId && a?.roomId === b?.roomId,
    },
  );
}

/** The room the address names. Provided by each page that shows it. */
@Injectable()
export class RoomState {
  private readonly rooms = inject(ServerAdminRoomsService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly translate = serverAdminTranslator();
  private readonly reportFailure = loadFailureReporter();

  /** Kept with its address, so one room is never shown, or acted on, under another's. */
  private readonly answer = signal<{
    readonly address: RoomAddress;
    readonly view: View;
  } | null>(null);
  private request = Subscription.EMPTY;

  readonly address = injectRoomAddress();
  readonly loading = signal(false);
  readonly view = computed<View>(() => {
    const answer = this.answer();
    return answer !== null && answer.address === this.address()
      ? answer.view
      : { kind: 'loading' };
  });

  constructor() {
    effect(() => {
      this.address();
      untracked(() => this.load());
    });
  }

  /** Keeps what is shown until the answer, so Try again keeps focus. */
  load(): void {
    this.request.unsubscribe();
    const address = this.address();
    if (address === null) return;
    this.loading.set(true);
    this.request = this.read(address)
      .pipe(
        catchError((error: unknown) =>
          of<View>({
            kind: 'failed',
            text: this.reportFailure(
              error,
              'load a server room',
              'serverAdmin.room.loadFailed',
            ),
          }),
        ),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((view) => {
        this.loading.set(false);
        this.answer.set({ address, view });
      });
  }

  /**
   * Read the room again after a change the server accepted. Never fails: it keeps the room, with
   * that change, and says so instead.
   */
  reload(change: Partial<AdminRoom>): Observable<unknown> {
    const address = this.address();
    const shown = this.view();
    if (address === null || shown.kind !== 'loaded') return EMPTY;
    return this.read(address).pipe(
      catchError((error: unknown) => {
        reportMatrixRequestFailure('reload a server room', error);
        return of<View>({
          kind: 'loaded',
          room: { ...shown.room, ...change },
          outdated: this.translate()('serverAdmin.reloadFailed'),
        });
      }),
      tap((view) => this.answer.set({ address, view })),
    );
  }

  private read({ accountId, roomId }: RoomAddress): Observable<View> {
    return this.rooms.room(accountId, roomId).pipe(
      map((room): View => ({ kind: 'loaded', room, outdated: null })),
      catchError((error: unknown) => {
        if (isNotFound(error)) return of<View>({ kind: 'not-found' });
        throw error;
      }),
    );
  }
}
