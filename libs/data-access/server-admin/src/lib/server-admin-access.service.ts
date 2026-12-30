import {
  Injectable,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  HTTPError,
  MatrixError,
  Method,
  type MatrixClient,
} from 'matrix-js-sdk';
import {
  Observable,
  Subject,
  catchError,
  defer,
  finalize,
  firstValueFrom,
  forkJoin,
  map,
  of,
  raceWith,
  shareReplay,
  switchMap,
  take,
  timeout,
} from 'rxjs';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { FeatureFlagsService } from '@trinity/platform-native';
import { READ_TIMEOUT_MS, adminRequest } from './admin-request';
import { authorizedRequest } from './admin-session-client';
import { ServerAdminError } from './server-admin-error';
import { ServerAdminSessionsService } from './server-admin-sessions.service';
import { SERVER_SIGN_IN, type ServerSignInKind } from './server-sign-in.port';

/** What an account's homeserver answered when asked whether the account is its admin. */
export type ServerAdminAccess =
  | 'admin'
  | 'not-admin'
  /** An admin sign-in through its sign-in service is what gives the rights. */
  | 'sign-in-needed'
  /** The same, but not one that Trinity can do. */
  | 'separate-sign-in'
  | 'unavailable'
  | 'unreachable';

/** An answer, kept with the client that got it. */
interface CheckedAccess {
  readonly client: MatrixClient;
  readonly access: ServerAdminAccess;
}

/** A check still waiting for its answer, kept with the client that asked. */
interface RunningCheck {
  readonly client: MatrixClient;
  readonly done: Observable<void>;
}

/** A server that signs in through OAuth refuses admins too: their token lacks the admin scope. */
const FORBIDDEN_MEANS: Record<ServerSignInKind, ServerAdminAccess> = {
  legacy: 'not-admin',
  oauth: 'separate-sign-in',
  unknown: 'unreachable',
};

/**
 * Whether each signed-in account is an admin on its homeserver, held in memory only. Sends
 * nothing while the server administration flag is off, and never fails: a check that could not
 * be made is `unreachable`.
 */
@Injectable({ providedIn: 'root' })
export class ServerAdminAccessService {
  private readonly matrix = inject(MatrixClientService);
  private readonly sessions = inject(ServerAdminSessionsService);
  private readonly serverSignIn = inject(SERVER_SIGN_IN);
  private readonly flags = inject(FeatureFlagsService);

  private readonly checked = signal<ReadonlyMap<string, CheckedAccess>>(
    new Map(),
  );
  private readonly running = new Map<string, RunningCheck>();
  /** Every running check no longer matters. */
  private readonly forgotten$ = new Subject<void>();

  /** No entry: not checked yet. */
  readonly access = computed<ReadonlyMap<string, ServerAdminAccess>>(
    () => new Map([...this.checked()].map(([id, { access }]) => [id, access])),
  );

  constructor() {
    effect(() => {
      if (!this.flags.serverAdmin()) untracked(() => this.forgetAll());
    });
    // Re-adding an account gives the same ID a new client; either signal can be what changes.
    effect(() => {
      this.matrix.activeUserId();
      for (const accountId of this.matrix.accountIds()) {
        // An admin sign-in, too, gives the account another client.
        this.sessions.sessionOf(accountId);
      }
      this.forgetReplacedClients();
    });
    this.sessions.ended$.pipe(takeUntilDestroyed()).subscribe((accountId) => {
      this.forgetReplacedClients();
      this.storeWithChatClient(accountId, 'sign-in-needed');
    });
  }

  /** Check the account unless its answer is already held. Cold. */
  load(accountId: string): Observable<void> {
    return defer(() => {
      const held = this.checked().get(accountId);
      return held && held.client === this.sessions.clientFor(accountId)
        ? of(undefined)
        : this.refresh(accountId);
    });
  }

  /** Check the account again, or join its running check. Cold. */
  refresh(accountId: string): Observable<void> {
    return defer(() => {
      const client = this.sessions.clientFor(accountId);
      if (!client || !this.flags.serverAdmin()) return of(undefined);
      const running = this.running.get(accountId);
      return running?.client === client
        ? running.done
        : this.startCheck(accountId, client);
    });
  }

  /** Check every signed-in account that has no answer yet. Cold. */
  loadAll(): Observable<void> {
    return this.forEachAccount((accountId) => this.load(accountId));
  }

  /** Check every signed-in account again. Cold. */
  refreshAll(): Observable<void> {
    return this.forEachAccount((accountId) => this.refresh(accountId));
  }

  private forEachAccount(
    check: (accountId: string) => Observable<void>,
  ): Observable<void> {
    return defer(() => {
      const accountIds = this.matrix.accountIds();
      return accountIds.length
        ? forkJoin(accountIds.map(check)).pipe(map(() => undefined))
        : of(undefined);
    });
  }

  private startCheck(
    accountId: string,
    client: MatrixClient,
  ): Observable<void> {
    const isLatest = () => this.running.get(accountId) === check;
    const check: RunningCheck = {
      client,
      done: this.askServer(accountId, client).pipe(
        map((access) => {
          if (isLatest()) this.store(accountId, { client, access });
        }),
        // A stalled server must not keep whoever waits busy with a check that was forgotten.
        raceWith(this.forgotten$),
        take(1),
        finalize(() => {
          if (isLatest()) this.running.delete(accountId);
        }),
        // `refCount: false`: a caller that leaves must not cancel the check for the others.
        shareReplay({ bufferSize: 1, refCount: false }),
      ),
    };
    this.running.set(accountId, check);
    return check.done;
  }

  private askServer(
    accountId: string,
    client: MatrixClient,
  ): Observable<ServerAdminAccess> {
    const session = this.sessions.sessionOf(accountId);
    const request = adminRequest<Blob>(
      client,
      Method.Get,
      `/v2/users/${encodeURIComponent(accountId)}`,
      undefined,
      undefined,
      // Parsed by the SDK, a web page and a server error with a broken body fail alike.
      { rawResponseBody: true, headers: { Accept: 'application/json' } },
    );
    return (
      session
        ? authorizedRequest(session, Method.Get, () => firstValueFrom(request))
        : request
    ).pipe(
      switchMap((body) => body.text()),
      map((body) => (userIdIn(body) === accountId ? 'admin' : 'unavailable')),
      catchError((error: unknown) =>
        error instanceof MatrixError &&
        error.httpStatus === 403 &&
        error.errcode === 'M_FORBIDDEN'
          ? this.accessWhenForbidden(accountId)
          : of(accessAfterFailure(error)),
      ),
    );
  }

  private accessWhenForbidden(
    accountId: string,
  ): Observable<ServerAdminAccess> {
    // Such an access has every right the person has.
    if (this.sessions.sessionOf(accountId)) return of('not-admin');
    return this.serverSignIn.accountManagementFor(accountId).pipe(
      // Nothing else bounds the lookup, and every later check would join a stalled one.
      timeout(READ_TIMEOUT_MS),
      map(({ kind, isMas }) =>
        isMas ? 'sign-in-needed' : FORBIDDEN_MEANS[kind],
      ),
      catchError(() => of<ServerAdminAccess>('unreachable')),
    );
  }

  /** An answer can arrive before the effects above have seen the change that outdates it. */
  private store(accountId: string, answer: CheckedAccess): void {
    if (
      !this.flags.serverAdmin() ||
      this.sessions.clientFor(accountId) !== answer.client
    ) {
      return;
    }
    if (answer.access === 'not-admin' && this.sessions.sessionOf(accountId)) {
      // First, because the end of an access is itself stored, as `sign-in-needed`.
      this.sessions.end(accountId);
      this.storeWithChatClient(accountId, 'not-admin');
      return;
    }
    this.checked.update((current) => new Map(current).set(accountId, answer));
  }

  private storeWithChatClient(
    accountId: string,
    access: ServerAdminAccess,
  ): void {
    const client = this.matrix.clientFor(accountId);
    if (client) this.store(accountId, { client, access });
  }

  private forgetAll(): void {
    this.running.clear();
    this.forgotten$.next();
    this.checked.update((held) => (held.size ? new Map() : held));
  }

  private forgetReplacedClients(): void {
    this.checked.update((held) => {
      const current = [...held].filter(
        ([accountId, { client }]) =>
          this.sessions.clientFor(accountId) === client,
      );
      return current.length < held.size ? new Map(current) : held;
    });
  }
}

/** Undefined for anything but a user of the admin interface, such as a web page. */
function userIdIn(body: string): unknown {
  try {
    return (JSON.parse(body) as { readonly name?: unknown } | null)?.name;
  } catch {
    return undefined;
  }
}

function accessAfterFailure(error: unknown): ServerAdminAccess {
  return error instanceof ServerAdminError || isRefusedByProxy(error)
    ? 'unavailable'
    : 'unreachable';
}

/** Synapse always names a reason; a 403 without one comes from something in front of it. */
function isRefusedByProxy(error: unknown): boolean {
  return (
    error instanceof HTTPError &&
    error.httpStatus === 403 &&
    !(error instanceof MatrixError && error.errcode)
  );
}
