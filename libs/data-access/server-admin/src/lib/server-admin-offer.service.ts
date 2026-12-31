import {
  Injectable,
  inject,
  signal,
  untracked,
  type WritableSignal,
} from '@angular/core';
import {
  Observable,
  catchError,
  defer,
  finalize,
  map,
  of,
  shareReplay,
} from 'rxjs';
import type { AdminSession } from './admin-session-client';
import {
  MasAdminRequests,
  reportMasFailure,
} from './mas-admin-requests.service';
import { ServerAdminError } from './server-admin-error';
import { ServerAdminSessionsService } from './server-admin-sessions.service';
import type { SignUpMode } from './sign-up-codes.model';
import { splitUserId } from './user-id';

export interface ServerAdminOffer {
  /** Whether accounts and sign-up codes can be managed. */
  readonly accounts: 'checking' | 'available' | 'unreachable';
  /** Whether people sign in with passwords. */
  readonly passwords: boolean;
  /** Who does it, which changes what some actions mean. */
  readonly by: 'homeserver' | 'sign-in-service';
}

/** What a sign-in service (MAS) says about itself; as it answered, so it may hold more. */
interface SiteConfig {
  readonly server_name: string;
  readonly password_login_enabled: boolean;
  readonly password_registration_enabled?: unknown;
  /** From MAS 1.19 on; before that the next one says it. */
  readonly password_registration_token_required?: unknown;
  readonly registration_token_required?: unknown;
}

/** What the sign-in service answered to one admin access. */
interface Asked {
  /** Null until it has answered. */
  readonly answer: WritableSignal<SiteConfig | 'unreachable' | null>;
  running: Observable<void> | null;
}

const BY_HOMESERVER: ServerAdminOffer = {
  accounts: 'available',
  passwords: true,
  by: 'homeserver',
};

/** What an account can manage on its server. */
@Injectable({ providedIn: 'root' })
export class ServerAdminOfferService {
  private readonly sessions = inject(ServerAdminSessionsService);
  private readonly requests = inject(MasAdminRequests);

  /** An answer, a late one too, is gone with the access it was asked with. */
  private readonly asked = new WeakMap<AdminSession, Asked>();

  /** Reads signals. */
  offerOf(accountId: string): ServerAdminOffer {
    const session = this.sessions.sessionOf(accountId);
    if (!session) return BY_HOMESERVER;
    const answer = this.askedWith(session).answer();
    if (answer === null) return bySignInService('checking');
    if (answer === 'unreachable') return bySignInService('unreachable');
    return bySignInService('available', answer.password_login_enabled);
  }

  /** What signing up asks for, by the sign-in service's own word; null while unknown. Reads signals. */
  signUpModeOf(accountId: string): SignUpMode | null {
    const session = this.sessions.sessionOf(accountId);
    const answer = session && this.askedWith(session).answer();
    if (!answer || answer === 'unreachable') return null;
    if (answer.password_registration_enabled === false) return 'no-passwords';
    const asksForCode =
      answer.password_registration_token_required ??
      answer.registration_token_required;
    return asksForCode === true ? 'code' : 'not-reported';
  }

  /** Asks an account's sign-in service what it offers, unless that is known. Cold; never fails. */
  load(accountId: string): Observable<void> {
    return defer(() =>
      untracked(() => this.offerOf(accountId)).accounts === 'checking'
        ? this.retry(accountId)
        : of(undefined),
    );
  }

  /** Asks again. Cold; never fails. */
  retry(accountId: string): Observable<void> {
    return defer(() => {
      const session = untracked(() => this.sessions.sessionOf(accountId));
      if (!session) return of(undefined);
      const asked = this.askedWith(session);
      asked.running ??= this.ask(accountId, asked);
      return asked.running;
    });
  }

  private ask(accountId: string, asked: Asked): Observable<void> {
    return this.requests.get<unknown>(accountId, '/site-config').pipe(
      map((answer) => siteConfigIn(answer, accountId)),
      catchError((error: unknown) => {
        reportMasFailure('ask what the sign-in service offers', error);
        return of('unreachable' as const);
      }),
      map((answer) => asked.answer.set(answer)),
      finalize(() => (asked.running = null)),
      // `refCount: false`: a caller that leaves must not cancel the question for the others.
      shareReplay({ bufferSize: 1, refCount: false }),
    );
  }

  private askedWith(session: AdminSession): Asked {
    let asked = this.asked.get(session);
    if (!asked) {
      asked = { answer: signal(null), running: null };
      this.asked.set(session, asked);
    }
    return asked;
  }
}

function bySignInService(
  accounts: ServerAdminOffer['accounts'],
  passwords = true,
): ServerAdminOffer {
  return { accounts, passwords, by: 'sign-in-service' };
}

/** Fails for anything but the description of the sign-in service of the account's server. */
function siteConfigIn(answer: unknown, accountId: string): SiteConfig {
  const config = answer as Partial<SiteConfig> | null | undefined;
  if (
    config?.server_name !== splitUserId(accountId).server ||
    typeof config.password_login_enabled !== 'boolean'
  ) {
    throw new ServerAdminError('unsupported');
  }
  return config as SiteConfig;
}
