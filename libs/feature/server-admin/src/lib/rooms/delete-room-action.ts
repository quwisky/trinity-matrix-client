import { computed, effect, inject, signal, untracked } from '@angular/core';
import { TrnSurfaceService } from '@trinity/components/overlay';
import {
  ServerAdminRoomsService,
  type AdminRoom,
  type RoomDeletion,
} from '@trinity/data-access/server-admin';
import {
  describeMatrixRequestFailure,
  reportMatrixRequestFailure,
} from '@trinity/util/matrix';
import {
  EMPTY,
  Observable,
  Subscription,
  catchError,
  map,
  of,
  switchMap,
  tap,
  throwError,
} from 'rxjs';
import { ReportsStore } from '../reports/reports-store';
import type { AdminAction } from '../shared/admin-action';
import { askInDialog$ } from '../shared/ask-in-dialog';
import { isRefusal } from '../shared/server-admin-failure';
import { serverAdminTranslator } from '../shared/server-admin-translator';
import { UserRoomsStore } from '../users/user-rooms-store';
import {
  DeleteRoomDialogComponent,
  type DeleteRoomChoice,
} from './delete-room-dialog.component';
import type { RoomAddress, RoomState } from './room-state';
import { RoomsStore } from './rooms-store';

/** How a deletion stands; `uncertain` when the server may or may not have begun it. */
type Progress = RoomDeletion | { readonly kind: 'uncertain' };

/** What came of the request to delete. */
type Answer =
  | { readonly kind: 'started'; readonly deleteId: string }
  /** The server may or may not have begun. */
  | { readonly kind: 'lost' }
  /** Synapse's refusal while another deletion of the room runs, with no code of its own. */
  | { readonly kind: 'bad-request' };

/** The texts under `serverAdmin.room.delete` for a deletion that did not visibly succeed. */
const PROBLEMS = new Set<Progress['kind']>(['failed', 'unknown', 'uncertain']);

/**
 * Deletes the room of a page and follows how that goes, also for a deletion that was under way
 * when the page opened. Only following ends with the page: the server carries on. Build it in an
 * injection context.
 */
export class DeleteRoomAction {
  private readonly rooms = inject(ServerAdminRoomsService);
  private readonly store = inject(RoomsStore);
  private readonly userRooms = inject(UserRoomsStore);
  private readonly reports = inject(ReportsStore);
  private readonly surfaces = inject(TrnSurfaceService);
  private readonly translate = serverAdminTranslator();
  /** Kept with its address, so that it is never shown for another room. */
  private readonly latest = signal<{
    readonly address: RoomAddress;
    readonly progress: Progress;
  } | null>(null);
  private readonly shown = computed(() => {
    const latest = this.latest();
    return latest?.address === this.state.address() ? latest : null;
  });
  /** Where the server refused the last try because a deletion was already running. */
  private readonly refusedAt = signal<RoomAddress | null>(null);

  /** Null when the page knows of no deletion. */
  readonly progress = computed(() => this.shown()?.progress ?? null);
  /**
   * Whether the last try was refused because a deletion was already running, however that one
   * goes on. It may be an earlier try of the same admin, with another choice about the block.
   */
  readonly isBlockInDoubt = computed(() => {
    const refusedAt = this.refusedAt();
    return refusedAt !== null && refusedAt === this.state.address();
  });
  /** What went wrong with the deletion, in the user's language. */
  readonly problem = computed(() => {
    const kind = this.progress()?.kind;
    return kind !== undefined &&
      PROBLEMS.has(kind) &&
      this.state.view().kind !== 'not-found'
      ? this.translate()(`serverAdmin.room.delete.${kind}`)
      : null;
  });

  constructor(
    private readonly action: AdminAction,
    private readonly state: RoomState,
  ) {
    const found = computed(() => {
      const view = state.view();
      return view.kind === 'loaded' ? view.deleteId : null;
    });
    let following = Subscription.EMPTY;
    effect((onCleanup) => {
      state.address();
      onCleanup(() => following.unsubscribe());
    });
    effect(() => {
      const address = state.address();
      const deleteId = found();
      // A later reading without one does not say how the deletion ended; following it does.
      if (address === null || deleteId === null) return;
      following.unsubscribe();
      following = untracked(() => this.follow(address, deleteId).subscribe());
    });
    effect(() => {
      const address = state.address();
      // Such as a deletion that ended while nobody had its page open.
      if (address !== null && state.view().kind === 'not-found') {
        untracked(() => this.forget(address));
      }
    });
  }

  run(address: RoomAddress, room: AdminRoom, server: string): void {
    const text = this.translate();
    this.action.run({
      operation: 'delete a room',
      subject: address.roomId,
      confirm$: (left$) =>
        askInDialog$<DeleteRoomChoice>(
          this.surfaces,
          DeleteRoomDialogComponent,
          { room, server },
          left$,
        ).pipe(
          // Or a screen reader would not announce the same problem again.
          tap((choice) => {
            if (!choice) return;
            this.latest.set(null);
            this.refusedAt.set(null);
          }),
        ),
      request: (choice) => this.start(address, choice),
      done: (answer) => this.settle(address, answer),
      // A page returned to meanwhile finds the deletion by reading the room again.
      change: () => null,
      afterLeaving: ({ kind }) => {
        if (kind === 'started') return null;
        return text(
          `serverAdmin.room.delete.${kind === 'lost' ? 'uncertain' : 'blockInDoubt'}`,
        );
      },
      fallback: text('serverAdmin.room.delete.failed'),
    });
  }

  /**
   * The admin has moved on from a failure and from the earlier choice about the block. What is
   * uncertain stays so, and is still said.
   */
  blockChanged(): void {
    this.refusedAt.set(null);
    if (this.progress()?.kind === 'failed') this.latest.set(null);
  }

  private start(
    { accountId, roomId }: RoomAddress,
    choice: DeleteRoomChoice,
  ): Observable<Answer> {
    return this.rooms.startDeletion(accountId, roomId, choice).pipe(
      map((deleteId): Answer => ({ kind: 'started', deleteId })),
      catchError((error: unknown) => {
        const isBadRequest = isRefusal(error) && httpStatusOf(error) === 400;
        if (isRefusal(error) && !isBadRequest) return throwError(() => error);
        reportMatrixRequestFailure('start a room deletion', error);
        return of<Answer>({ kind: isBadRequest ? 'bad-request' : 'lost' });
      }),
    );
  }

  private settle(address: RoomAddress, answer: Answer): Observable<unknown> {
    switch (answer.kind) {
      case 'started':
        return this.follow(address, answer.deleteId);
      case 'lost':
        this.show(address, { kind: 'uncertain' });
        return EMPTY;
      case 'bad-request':
        this.refusedAt.set(address);
        return this.followRunning(address);
    }
  }

  /** Follows the deletion because of which the server refused this one, if there is one. */
  private followRunning(address: RoomAddress): Observable<unknown> {
    const { accountId, roomId } = address;
    return this.rooms.runningDeletion(accountId, roomId).pipe(
      catchError((error: unknown) => {
        reportMatrixRequestFailure('look for a room deletion', error);
        this.show(address, { kind: 'uncertain' });
        return EMPTY;
      }),
      switchMap((deleteId) => {
        if (deleteId !== null) return this.follow(address, deleteId);
        this.show(address, { kind: 'failed' });
        return EMPTY;
      }),
    );
  }

  private follow(
    address: RoomAddress,
    deleteId: string,
  ): Observable<RoomDeletion> {
    return this.rooms.followDeletion(address.accountId, deleteId).pipe(
      catchError((error: unknown) => {
        reportMatrixRequestFailure('follow a room deletion', error);
        return of<RoomDeletion>({ kind: 'unknown' });
      }),
      tap((deletion) => this.show(address, deletion)),
    );
  }

  private show(address: RoomAddress, progress: Progress): void {
    this.latest.set({ address, progress });
    if (progress.kind === 'done') this.forget(address);
    // The room may be gone, blocked or without members all the same, or a deletion under way.
    else if (progress.kind !== 'running') this.state.load();
  }

  /** The server no longer lists the reports about the room's messages. */
  private forget({ accountId, roomId }: RoomAddress): void {
    this.store.remove(accountId, roomId);
    this.userRooms.remove(accountId, roomId);
    this.reports.reloadMessages(accountId);
  }
}

function httpStatusOf(error: unknown): number {
  return describeMatrixRequestFailure(error).diagnostic.httpStatus ?? 0;
}
