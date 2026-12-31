import { Injectable, computed, effect, inject, untracked } from '@angular/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import {
  ServerAdminSignUpCodesService,
  type SignUpCode,
  type SignUpMode,
} from '@trinity/data-access/server-admin';
import {
  NEVER,
  Observable,
  catchError,
  map,
  of,
  startWith,
  switchMap,
} from 'rxjs';
import { actingOffer } from '../shared/acting-offer';
import { AdminListRequests } from '../shared/admin-list-requests';
import { PagedList } from '../shared/paged-list';

export interface ListedCode extends SignUpCode {
  readonly state: 'usable' | 'used-up' | 'expired';
}

/** The acting account's sign-up codes, and what signing up on its server asks for. */
@Injectable()
export class SignUpCodesStore {
  private readonly codes = inject(ServerAdminSignUpCodesService);
  private readonly offer = actingOffer();
  private readonly requests = new AdminListRequests(
    'load sign-up codes',
    'serverAdmin.codes.loadFailed',
  );

  /** A sign-in service keeps codes of its own, which can't be managed yet. */
  readonly management = computed(() => {
    const { accounts, by } = this.offer() ?? { accounts: 'checking' };
    return accounts === 'available' && by === 'sign-in-service'
      ? 'unreachable'
      : accounts;
  });

  /** Null also while codes can't be managed, so that nothing is asked for. */
  private readonly accountId = computed(() =>
    this.management() === 'available' ? this.requests.adminId() : null,
  );

  /** Usable codes first, otherwise in the server's order. */
  readonly list = new PagedList<ListedCode>(
    () =>
      this.accountId() === null
        ? NEVER
        : this.requests.load((accountId) =>
            this.codes.codes(accountId).pipe(
              map((codes) => ({
                items: usableFirst(codes.map(withState)),
                next: null,
              })),
            ),
          ),
    ({ code }) => code,
  );
  readonly failure = computed(() =>
    this.requests.failureText(this.list.error()),
  );
  /** Null until the server has said. Not asked again with the list, as servers limit how often. */
  readonly mode = toSignal(
    toObservable(this.accountId).pipe(
      switchMap((accountId) =>
        accountId === null ? of(null) : this.modeOf(accountId),
      ),
    ),
    { initialValue: null },
  );

  constructor() {
    effect(() => {
      this.accountId();
      untracked(() => this.list.reload());
    });
  }

  /** Read the codes again, showing the old ones until then. */
  reload(): void {
    this.list.reload({ keepItems: true });
  }

  private modeOf(accountId: string): Observable<SignUpMode | null> {
    return this.codes.signUpMode(accountId).pipe(
      startWith(null),
      catchError(() => of(null)),
    );
  }
}

/** Sign-ups still under way don't count, as they may be given up. */
export function withState(code: SignUpCode): ListedCode {
  const { accountsAllowed, accountsCreated, endsAt } = code;
  if (accountsAllowed !== null && accountsCreated >= accountsAllowed) {
    return { ...code, state: 'used-up' };
  }
  const hasEnded = endsAt !== null && endsAt <= Date.now();
  return { ...code, state: hasEnded ? 'expired' : 'usable' };
}

function usableFirst(codes: readonly ListedCode[]): readonly ListedCode[] {
  return [
    ...codes.filter(({ state }) => state === 'usable'),
    ...codes.filter(({ state }) => state !== 'usable'),
  ];
}
