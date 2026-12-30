import { Injectable, inject } from '@angular/core';
import {
  EMPTY,
  Observable,
  catchError,
  concatMap,
  expand,
  last,
  map,
  of,
  throwError,
  timeout,
} from 'rxjs';
import { READ_TIMEOUT_MS } from './admin-request';
import { followJob } from './follow-job';
import { changeOther } from './own-account';
import { ChangeNotSentError, ServerAdminError } from './server-admin-error';
import { ServerAdminRequests } from './server-admin-requests.service';

export type MessageRemoval =
  | { readonly kind: 'running' }
  | { readonly kind: 'done'; readonly notRemoved: number }
  | { readonly kind: 'failed' }
  /** The server no longer knows this removal. */
  | { readonly kind: 'unknown' };

/** A removal of a user's messages in the server's own list, which forgets old ones. */
export type KnownRemoval =
  | { readonly kind: 'running'; readonly id: string }
  | {
      readonly kind: 'ended';
      /** In milliseconds. */
      readonly endedAt: number;
      readonly result: MessageRemoval;
    };

interface RawTask {
  readonly id?: unknown;
  readonly status?: unknown;
  /** When the status last changed. */
  readonly timestamp_ms?: unknown;
  readonly result?: Pick<RawRedaction, 'failed_redactions'> | null;
}

interface RawRedaction {
  readonly status?: unknown;
  /** The reason for each event that stayed. */
  readonly failed_redactions?: Readonly<Record<string, unknown>> | null;
}

/** The server's own default is lower. */
const REDACTION_LIMIT = 10_000;

/** What a user put on a homeserver, to remove it. Every command is cold. */
@Injectable({ providedIn: 'root' })
export class ServerAdminUserContentService {
  private readonly requests = inject(ServerAdminRequests);

  /**
   * Start removing what a user sent in the rooms the server still lists for them. Answers the
   * removal's ID; null when it lists none, and then nothing was sent. Fails with a
   * ChangeNotSentError when the rooms could not be read.
   */
  startMessageRemoval(
    accountId: string,
    userId: string,
  ): Observable<string | null> {
    return changeOther(accountId, userId, () =>
      this.roomsEverIn(accountId, userId).pipe(
        // The server succeeds without doing anything when it gets no room.
        concatMap((rooms) =>
          rooms.length ? this.redact(accountId, userId, rooms) : of(null),
        ),
      ),
    );
  }

  /** The removal that is scheduled or under way, or else the last one that ended. */
  latestMessageRemoval(
    accountId: string,
    userId: string,
  ): Observable<KnownRemoval | null> {
    return this.requests
      .get<{ readonly scheduled_tasks: readonly RawTask[] }>(
        accountId,
        '/v1/scheduled_tasks',
        { resource_id: userId, action_name: 'redact_all_events' },
      )
      .pipe(
        map(({ scheduled_tasks }) => {
          const running = scheduled_tasks.find(
            ({ status }) => status === 'scheduled' || status === 'active',
          );
          return typeof running?.id === 'string'
            ? { kind: 'running', id: running.id }
            : lastEnded(scheduled_tasks);
        }),
      );
  }

  followMessageRemoval(
    accountId: string,
    removalId: string,
  ): Observable<MessageRemoval> {
    return followJob(() =>
      this.requests
        .get<RawRedaction>(
          accountId,
          `/v1/user/redact_status/${encodeURIComponent(removalId)}`,
        )
        .pipe(map(toRemoval)),
    );
  }

  fileCount(accountId: string, userId: string): Observable<number> {
    return this.requests
      .get<{ readonly total?: unknown }>(accountId, mediaPath(userId), {
        limit: 1,
      })
      .pipe(
        map(({ total }) => {
          if (typeof total !== 'number') {
            throw new ServerAdminError('unsupported');
          }
          return total;
        }),
      );
  }

  /**
   * Delete until the server has nothing more to delete; answers how many files are left. Fails
   * with a ServerAdminError only when the first request does, so that nothing was deleted.
   */
  deleteFiles(accountId: string, userId: string): Observable<number> {
    return changeOther(accountId, userId, () => {
      const deleteBatch = () =>
        this.requests.send<{ readonly deleted_media?: unknown }>(
          accountId,
          'DELETE',
          mediaPath(userId),
        );
      return deleteBatch().pipe(
        concatMap((first) =>
          of(first).pipe(
            // Ends on a batch that deleted nothing: files the server can't delete stay listed.
            expand(({ deleted_media }) =>
              Array.isArray(deleted_media) && deleted_media.length
                ? deleteBatch()
                : EMPTY,
            ),
            last(),
            concatMap(() => this.fileCount(accountId, userId)),
            catchError((error: unknown) =>
              throwError(() => afterDeleting(error)),
            ),
          ),
        ),
      );
    });
  }

  /** Also rooms the user has left, but not all: the server leaves out some without saying so. */
  private roomsEverIn(
    accountId: string,
    userId: string,
  ): Observable<readonly string[]> {
    return this.requests
      .get<{ readonly memberships?: unknown }>(
        accountId,
        `/v1/users/${encodeURIComponent(userId)}/memberships`,
      )
      .pipe(
        map(({ memberships }) => {
          if (
            !memberships ||
            typeof memberships !== 'object' ||
            Array.isArray(memberships)
          ) {
            throw new ServerAdminError('unsupported');
          }
          return Object.keys(memberships);
        }),
        catchError((error: unknown) =>
          throwError(() => new ChangeNotSentError(error)),
        ),
      );
  }

  private redact(
    accountId: string,
    userId: string,
    rooms: readonly string[],
  ): Observable<string> {
    return this.requests
      .send<{ readonly redact_id?: unknown }>(
        accountId,
        'POST',
        `/v1/user/${encodeURIComponent(userId)}/redact`,
        { rooms, limit: REDACTION_LIMIT },
      )
      .pipe(
        map(({ redact_id }) => {
          // Not a ServerAdminError: the server may be removing all the same.
          if (typeof redact_id !== 'string') {
            throw new Error('The answer to the removal has no ID.');
          }
          return redact_id;
        }),
        timeout(READ_TIMEOUT_MS),
      );
  }
}

function mediaPath(userId: string): string {
  return `/v1/users/${encodeURIComponent(userId)}/media`;
}

/** A ServerAdminError says that nothing was done, which is untrue once files were deleted. */
function afterDeleting(error: unknown): unknown {
  return error instanceof ServerAdminError
    ? new Error('Deleting files stopped part of the way.', { cause: error })
    : error;
}

function lastEnded(tasks: readonly RawTask[]): KnownRemoval | null {
  let last: (KnownRemoval & { kind: 'ended' }) | null = null;
  for (const { status, timestamp_ms: endedAt, result: details } of tasks) {
    const result = toRemoval({ ...details, status });
    if (result.kind === 'running' || typeof endedAt !== 'number') continue;
    if (last === null || endedAt > last.endedAt) {
      last = { kind: 'ended', endedAt, result };
    }
  }
  return last;
}

function toRemoval({
  status,
  failed_redactions,
}: RawRedaction): MessageRemoval {
  switch (status) {
    case 'complete':
      return {
        kind: 'done',
        notRemoved: Object.keys(failed_redactions ?? {}).length,
      };
    case 'failed':
    case 'cancelled':
      return { kind: 'failed' };
    default:
      return { kind: 'running' };
  }
}
