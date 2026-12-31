import { computed, effect, inject, signal, untracked } from '@angular/core';
import { TrnSurfaceService } from '@trinity/components/overlay';
import {
  ChangeNotSentError,
  ServerAdminUserContentService,
  type KnownRemoval,
  type MessageRemoval,
} from '@trinity/data-access/server-admin';
import {
  describeMatrixRequestFailure,
  reportMatrixRequestFailure,
  type MatrixRequestFailureTranslate,
} from '@trinity/util/matrix';
import {
  Observable,
  Subscription,
  catchError,
  map,
  of,
  switchMap,
  takeUntil,
  tap,
  throwError,
  timeout,
} from 'rxjs';
import { accountQuestion } from '../shared/account-question';
import type { AdminAction } from '../shared/admin-action';
import { askInDialog$ } from '../shared/ask-in-dialog';
import { isRefusal, isUnsupported } from '../shared/server-admin-failure';
import { serverAdminTranslator } from '../shared/server-admin-translator';
import {
  RemoveContentDialogComponent,
  type RemoveContentChoice,
} from './remove-content-dialog.component';
import type { UserTarget } from './user-actions';
import type { UserAddress, UserState } from './user-state';

export type EndedRemoval = Extract<KnownRemoval, { kind: 'ended' }>;

/** How the removal of messages stands; `uncertain` when the server may or may not have begun. */
export type MessagesProgress =
  | MessageRemoval
  /** One that this page did not follow to its end. */
  | EndedRemoval
  | { readonly kind: 'uncertain' }
  /** The server knows no room of theirs, so nothing was sent. */
  | { readonly kind: 'no-rooms' };

export type FilesProgress =
  | { readonly kind: 'running' }
  | { readonly kind: 'done' }
  | { readonly kind: 'left'; readonly count: number }
  /** Some or all may be left. */
  | { readonly kind: 'failed' }
  | { readonly kind: 'unsupported' };

interface Progress {
  readonly messages: MessagesProgress | null;
  readonly files: FilesProgress | null;
}

interface Start {
  readonly messages: MessagesProgress | null;
  /** Null when there is nothing to follow. */
  readonly removalId: string | null;
}

const NOT_CHOSEN: Start = { messages: null, removalId: null };
const NO_ROOMS: Start = { messages: { kind: 'no-rooms' }, removalId: null };
const UNCERTAIN: Start = { messages: { kind: 'uncertain' }, removalId: null };

/** The dialog also works without the number of files. */
const FILE_COUNT_TIMEOUT_MS = 5_000;

/**
 * Removes what the user of a page posted, and follows how that goes, also for a removal of
 * messages that was under way when the page opened; one that had ended is shown with its time.
 * Only following ends with the page: the server carries on, and files are deleted to the end.
 * Build it in an injection context.
 */
export class RemoveContentAction {
  private readonly content = inject(ServerAdminUserContentService);
  private readonly surfaces = inject(TrnSurfaceService);
  private readonly translate = serverAdminTranslator();
  /** Kept with its address, so that it is never shown for another user. */
  private readonly latest = signal<
    ({ readonly address: UserAddress } & Progress) | null
  >(null);
  private readonly shown = computed(() => {
    const latest = this.latest();
    return latest?.address === this.state.address() ? latest : null;
  });
  private following = Subscription.EMPTY;

  /** Null while the page knows of none. */
  readonly messages = computed(() => this.shown()?.messages ?? null);
  readonly files = computed(() => this.shown()?.files ?? null);
  readonly isRunning = computed(
    () =>
      this.messages()?.kind === 'running' || this.files()?.kind === 'running',
  );

  constructor(
    private readonly action: AdminAction,
    private readonly state: UserState,
  ) {
    const found = computed(() => {
      const view = state.view();
      return view.kind === 'loaded' ? view.removal : null;
    });
    const runningId = computed(() => {
      const removal = found();
      return removal?.kind === 'running' ? removal.id : null;
    });
    effect((onCleanup) => {
      state.address();
      onCleanup(() => this.following.unsubscribe());
    });
    effect(() => {
      const address = state.address();
      const removalId = runningId();
      // A later reading without one does not say how the removal ended; following it does.
      if (address === null || removalId === null) return;
      untracked(() => this.follow(address, removalId));
    });
    effect(() => {
      const address = state.address();
      const removal = found();
      if (address === null || removal?.kind !== 'ended') return;
      const shown = untracked(this.messages);
      // What the page followed itself, or could not make sure of, says more.
      if (shown !== null && shown.kind !== 'ended') return;
      untracked(() => this.show(address, { messages: removal, files: null }));
    });
  }

  run({ user }: UserTarget, canLock: boolean): void {
    const address = this.state.address();
    if (address === null) return;
    const text = this.translate();
    this.action.run({
      operation: "remove a user's messages and files",
      subject: user.userId,
      confirm$: (left$) =>
        this.countFiles(address).pipe(
          takeUntil(left$),
          switchMap((fileCount) =>
            askInDialog$<RemoveContentChoice>(
              this.surfaces,
              RemoveContentDialogComponent,
              {
                question: accountQuestion(text, 'removeContent', user, {
                  canLock,
                }),
                user,
                fileCount,
              },
              left$,
            ),
          ),
          tap((choice) => {
            if (choice) this.clearResults(choice);
          }),
        ),
      request: (choice) => this.remove(address, choice),
      done: ({ removalId, ...progress }) => {
        this.show(address, progress);
        // Not part of the run, so that the page's other actions don't wait for it.
        if (removalId !== null) this.follow(address, removalId);
      },
      // A page returned to meanwhile finds the removal by reading the user again.
      change: () => null,
      afterLeaving: ({ messages, files }) =>
        [
          // Silence would mean that the messages are being removed.
          messages?.kind === 'no-rooms'
            ? text('serverAdmin.user.remove.noRooms')
            : messagesProblem(text, messages),
          filesProblem(text, files),
        ]
          .filter(Boolean)
          .join(' ') || null,
      fallback: text('serverAdmin.user.remove.failed'),
      reason: (error) =>
        isUnsupported(error)
          ? text('serverAdmin.user.remove.unsupported')
          : null,
    });
  }

  /** Null when that is not known, or not soon enough. */
  private countFiles({
    accountId,
    userId,
  }: UserAddress): Observable<number | null> {
    return this.content.fileCount(accountId, userId).pipe(
      catchError((error: unknown) => {
        if (!isUnsupported(error)) {
          reportMatrixRequestFailure("count a user's files", error);
        }
        return of(null);
      }),
      timeout({ first: FILE_COUNT_TIMEOUT_MS, with: () => of(null) }),
    );
  }

  /**
   * So that a screen reader announces the same result again. A removal found while the dialog was
   * open stays: it runs on even if the server refuses the new one. So does what is known about
   * the messages when only files are chosen.
   */
  private clearResults({ messages }: RemoveContentChoice): void {
    this.latest.update((latest) =>
      latest && (!messages || latest.messages?.kind === 'running')
        ? { ...latest, files: null }
        : null,
    );
  }

  /** Fails when the server refuses the messages, and then deletes no file. */
  private remove(
    address: UserAddress,
    choice: RemoveContentChoice,
  ): Observable<Start & Progress> {
    const start$ = choice.messages ? this.start(address) : of(NOT_CHOSEN);
    return start$.pipe(
      tap(({ messages }) => {
        // The end of an earlier removal must not pass for that of this one.
        if (messages !== null && address === this.state.address()) {
          this.following.unsubscribe();
        }
      }),
      switchMap((start) => {
        if (!choice.files) return of({ ...start, files: null });
        this.show(address, {
          messages: start.messages,
          files: { kind: 'running' },
        });
        return this.deleteFiles(address).pipe(
          map((files) => ({ ...start, files })),
        );
      }),
    );
  }

  private start(address: UserAddress): Observable<Start> {
    const { accountId, userId } = address;
    return this.content.startMessageRemoval(accountId, userId).pipe(
      map((removalId) =>
        removalId === null ? NO_ROOMS : startedWith(removalId),
      ),
      catchError((error: unknown) => {
        if (isMaybeRunning(error)) return this.findRunning(address, error);
        if (error instanceof ChangeNotSentError || isRefusal(error)) {
          return throwError(() => error);
        }
        reportMatrixRequestFailure("start removing a user's messages", error);
        return of(UNCERTAIN);
      }),
    );
  }

  /** The removal because of which the server refused this one; fails with `refusal` without one. */
  private findRunning(
    { accountId, userId }: UserAddress,
    refusal: unknown,
  ): Observable<Start> {
    return this.content.latestMessageRemoval(accountId, userId).pipe(
      map((removal) =>
        removal?.kind === 'running' ? startedWith(removal.id) : null,
      ),
      catchError((error: unknown) => {
        reportMatrixRequestFailure('look for a removal of messages', error);
        return of(UNCERTAIN);
      }),
      switchMap((start) =>
        start === null ? throwError(() => refusal) : of(start),
      ),
    );
  }

  private deleteFiles({
    accountId,
    userId,
  }: UserAddress): Observable<FilesProgress> {
    return this.content.deleteFiles(accountId, userId).pipe(
      map((count): FilesProgress =>
        count === 0 ? { kind: 'done' } : { kind: 'left', count },
      ),
      catchError((error: unknown) => {
        reportMatrixRequestFailure("delete a user's files", error);
        return of<FilesProgress>({
          kind: isUnsupported(error) ? 'unsupported' : 'failed',
        });
      }),
    );
  }

  private follow(address: UserAddress, removalId: string): void {
    this.following.unsubscribe();
    this.following = this.content
      .followMessageRemoval(address.accountId, removalId)
      .pipe(
        catchError((error: unknown) => {
          reportMatrixRequestFailure('follow a removal of messages', error);
          return of<MessageRemoval>({ kind: 'unknown' });
        }),
      )
      .subscribe((messages) => this.show(address, { messages, files: null }));
  }

  /** Null leaves what is shown as it is. */
  private show(address: UserAddress, { messages, files }: Progress): void {
    // A run goes on after its page has moved to another user, who may have results of their own.
    if (address !== this.state.address()) return;
    const shown = this.shown();
    this.latest.set({
      address,
      messages: messages ?? shown?.messages ?? null,
      files: files ?? shown?.files ?? null,
    });
  }
}

/** What went wrong with the messages, in the user's language. */
export function messagesProblem(
  text: MatrixRequestFailureTranslate,
  messages: MessagesProgress | null,
): string | null {
  switch (messages?.kind) {
    case 'done':
      return messages.notRemoved > 0
        ? text('serverAdmin.user.remove.messagesLeft', {
            count: messages.notRemoved,
          })
        : null;
    case 'failed':
      return text('serverAdmin.user.remove.messagesFailed');
    case 'unknown':
      return text('serverAdmin.user.remove.messagesUnknown');
    case 'uncertain':
      return text('serverAdmin.user.remove.messagesUncertain');
    default:
      return null;
  }
}

/** What went wrong with the files, in the user's language. */
export function filesProblem(
  text: MatrixRequestFailureTranslate,
  files: FilesProgress | null,
): string | null {
  switch (files?.kind) {
    case 'left':
      return text('serverAdmin.user.remove.filesLeft', { count: files.count });
    case 'failed':
      return text('serverAdmin.user.remove.filesFailed');
    case 'unsupported':
      return text('serverAdmin.user.remove.filesUnsupported');
    default:
      return null;
  }
}

function startedWith(removalId: string): Start {
  return { messages: { kind: 'running' }, removalId };
}

/** Synapse's refusal while another removal of the user runs, with no code of its own. */
function isMaybeRunning(error: unknown): boolean {
  const { errcode, httpStatus } =
    describeMatrixRequestFailure(error).diagnostic;
  return httpStatus === 400 && errcode === 'M_UNKNOWN';
}
