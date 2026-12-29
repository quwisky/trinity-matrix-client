import { computed, effect, inject, signal, untracked } from '@angular/core';
import { TrnSurfaceService } from '@trinity/components/overlay';
import {
  ServerAdminError,
  ServerAdminRoomsService,
  type AdminRoom,
  type RoomDeletion,
} from '@trinity/data-access/server-admin';
import {
  describeMatrixRequestFailure,
  reportMatrixRequestFailure,
} from '@trinity/util/matrix';
import { EMPTY, Observable, catchError, map, of, tap, throwError } from 'rxjs';
import { ReportsStore } from '../reports/reports-store';
import type { AdminAction } from '../shared/admin-action';
import { askInDialog$ } from '../shared/ask-in-dialog';
import { serverAdminTranslator } from '../shared/server-admin-translator';
import {
  DeleteRoomDialogComponent,
  type DeleteRoomChoice,
} from './delete-room-dialog.component';
import type { RoomAddress, RoomState } from './room-state';
import { RoomsStore } from './rooms-store';

/** How a deletion stands; `uncertain` when the server may or may not have begun it. */
type Progress = RoomDeletion | { readonly kind: 'uncertain' };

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
  private readonly reports = inject(ReportsStore);
  private readonly surfaces = inject(TrnSurfaceService);
  private readonly translate = serverAdminTranslator();
  /** Kept with its address, so that it is never shown for another room. */
  private readonly latest = signal<{
    readonly address: RoomAddress;
    readonly progress: Progress;
  } | null>(null);

  /** Null when the page knows of no deletion. */
  readonly progress = computed(() => {
    const latest = this.latest();
    return latest !== null && latest.address === this.state.address()
      ? latest.progress
      : null;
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
    effect((onCleanup) => {
      const address = state.address();
      const deleteId = found();
      if (address === null || deleteId === null) return;
      const following = untracked(() =>
        this.follow(address, deleteId).subscribe(),
      );
      onCleanup(() => following.unsubscribe());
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
        ),
      request: (choice) => this.start(address, choice),
      done: (deleteId) => {
        if (deleteId !== null) return this.follow(address, deleteId);
        this.show(address, { kind: 'uncertain' });
        // Looks for the deletion too.
        this.state.load();
        return EMPTY;
      },
      afterLeaving: (deleteId) =>
        deleteId === null ? text('serverAdmin.room.delete.uncertain') : null,
      fallback: text('serverAdmin.room.delete.failed'),
    });
  }

  /** The deletion's ID; null when it is unknown whether the server began one. */
  private start(
    { accountId, roomId }: RoomAddress,
    choice: DeleteRoomChoice,
  ): Observable<string | null> {
    return this.rooms.startDeletion(accountId, roomId, choice).pipe(
      catchError((error: unknown) => {
        if (!isRefusal(error)) {
          reportMatrixRequestFailure('start a room deletion', error);
          return of(null);
        }
        if (httpStatusOf(error) !== 400) return throwError(() => error);
        // Synapse answers so while another deletion of the room runs, with no code of its own.
        return this.rooms.runningDeletion(accountId, roomId).pipe(
          catchError(() => of(null)),
          map((deleteId) => {
            if (deleteId === null) throw error;
            return deleteId;
          }),
        );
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
      tap((deletion) => {
        this.show(address, deletion);
        if (deletion.kind === 'done') this.forget(address);
        // Members may be gone, or the room blocked, without the rest having worked.
        else if (deletion.kind !== 'running') this.state.load();
      }),
    );
  }

  private show(address: RoomAddress, progress: Progress): void {
    this.latest.set({ address, progress });
  }

  /** The reports about a room's messages go with it. */
  private forget({ accountId, roomId }: RoomAddress): void {
    this.store.remove(accountId, roomId);
    this.reports.reloadMessages(accountId);
  }
}

/**
 * Whether the server itself said no. Any other failure, a proxy's error page included, leaves
 * open whether it began to delete.
 */
function isRefusal(error: unknown): boolean {
  if (error instanceof ServerAdminError) return true;
  const { errcode } = describeMatrixRequestFailure(error).diagnostic;
  const status = httpStatusOf(error);
  return errcode !== undefined && status >= 400 && status < 500;
}

function httpStatusOf(error: unknown): number {
  return describeMatrixRequestFailure(error).diagnostic.httpStatus ?? 0;
}
