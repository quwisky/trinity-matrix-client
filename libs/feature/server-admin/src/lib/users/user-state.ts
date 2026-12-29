import {
  DestroyRef,
  Injectable,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute } from '@angular/router';
import {
  ServerAdminUsersService,
  type AdminDevice,
  type AdminUser,
} from '@trinity/data-access/server-admin';
import {
  decodeUserSegment,
  reportMatrixRequestFailure,
} from '@trinity/util/matrix';
import {
  EMPTY,
  Observable,
  Subscription,
  catchError,
  forkJoin,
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

/** Which user the address names, and the account they are read as. */
interface UserAddress {
  readonly accountId: string;
  readonly userId: string;
}

type View =
  | { readonly kind: 'loading' | 'not-found' }
  | { readonly kind: 'failed'; readonly text: string }
  | {
      readonly kind: 'loaded';
      readonly user: AdminUser;
      /** Newest first; null when they could not load. */
      readonly devices: readonly AdminDevice[] | null;
      /** Said when a change was made but the user could not be read again. */
      readonly outdated: string | null;
    };

/** The user the address names. Provided by UserPage. */
@Injectable()
export class UserState {
  private readonly users = inject(ServerAdminUsersService);
  private readonly nav = inject(ServerAdminNavigation);
  private readonly destroyRef = inject(DestroyRef);
  private readonly translate = serverAdminTranslator();
  private readonly reportFailure = loadFailureReporter();
  private readonly params = toSignal(inject(ActivatedRoute).paramMap, {
    requireSync: true,
  });

  /** Kept with its address, so one user is never shown, or acted on, under another's. */
  private readonly answer = signal<{
    readonly address: UserAddress;
    readonly view: View;
  } | null>(null);
  private request = Subscription.EMPTY;

  readonly address = computed<UserAddress | null>(
    () => {
      const accountId = this.nav.accountId();
      const userId = decodeUserSegment(this.params().get('user') ?? '');
      return accountId === null || userId === null
        ? null
        : { accountId, userId };
    },
    {
      equal: (a, b) => a?.accountId === b?.accountId && a?.userId === b?.userId,
    },
  );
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
              'load a server user',
              'serverAdmin.user.loadFailed',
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
   * Read the user again after a change the server accepted. Never fails: it keeps the user, with
   * that change, and says so instead.
   */
  reload(change: Partial<AdminUser> = {}): Observable<unknown> {
    const address = this.address();
    const shown = this.view();
    if (address === null || shown.kind !== 'loaded') return EMPTY;
    return this.read(address).pipe(
      catchError((error: unknown) => {
        reportMatrixRequestFailure('reload a server user', error);
        const outdated = this.translate()('serverAdmin.reloadFailed');
        const user = { ...shown.user, ...change };
        // Deactivating signs out every device.
        const devices = user.deactivated ? [] : shown.devices;
        return of<View>({ ...shown, user, devices, outdated });
      }),
      tap((view) => this.answer.set({ address, view })),
    );
  }

  private read({ accountId, userId }: UserAddress): Observable<View> {
    return forkJoin({
      user: this.users.user(accountId, userId),
      devices: this.readDevices(accountId, userId),
    }).pipe(
      map(({ user, devices }): View => ({
        kind: 'loaded',
        user,
        devices,
        outdated: null,
      })),
      catchError((error: unknown) => {
        if (isNotFound(error)) return of<View>({ kind: 'not-found' });
        throw error;
      }),
    );
  }

  /** Never fails: the user is worth showing without them. */
  private readDevices(
    accountId: string,
    userId: string,
  ): Observable<readonly AdminDevice[] | null> {
    return this.users.devices(accountId, userId).pipe(
      catchError((error: unknown) => {
        if (!isNotFound(error)) {
          reportMatrixRequestFailure("load a user's devices", error);
        }
        return of(null);
      }),
    );
  }
}
