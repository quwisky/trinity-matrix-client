import { Injectable, inject } from '@angular/core';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import {
  UiaAttemptsExceededError,
  UiaCancelledError,
  UiaUnsupportedError,
  describeMatrixRequestFailure,
  driveUia,
} from '@trinity/util/matrix';
import { Observable, catchError, defer, forkJoin, from, map, of } from 'rxjs';
import type {
  ContactAddress,
  ContactAddressAddResult,
  ContactAddressRefused,
  ContactAddressStages,
  ContactAddressesLoad,
  EmailLinkResult,
  ContactAddressRemoveResult,
  PendingContactAddress,
  PendingEmail,
  PendingPhone,
  PhoneCodeCheck,
  PhoneCodeResult,
} from './contact-addresses.models';

/** Reads and changes the email addresses and phone numbers bound to one account on its homeserver. */
@Injectable({ providedIn: 'root' })
export class ContactAddressesWorkflow {
  private readonly matrix = inject(MatrixClientService);

  load(accountId: string): Observable<ContactAddressesLoad> {
    return defer(() => {
      const client = this.matrix.clientFor(accountId);
      if (!client) return of(refused('account-unavailable'));
      return forkJoin([
        defer(() => from(client.getThreePids())),
        defer(() => from(client.getCapabilities())),
      ]).pipe(
        map(([{ threepids }, capabilities]): ContactAddressesLoad => ({
          kind: 'loaded',
          addresses: threepids.flatMap(({ medium, address }) =>
            medium === 'email' || medium === 'msisdn'
              ? [{ medium, address } satisfies ContactAddress]
              : [],
          ),
          canChange: capabilities['m.3pid_changes']?.enabled !== false,
        })),
        catchError((err: unknown) => of(refusalOf(err))),
      );
    });
  }

  sendLink(accountId: string, email: string): Observable<EmailLinkResult> {
    const client = this.matrix.clientFor(accountId);
    return this.requestLink({
      accountId,
      email: email.trim(),
      sid: '',
      clientSecret: client?.generateClientSecret() ?? '',
      sendAttempt: 1,
    });
  }

  resend(pending: PendingEmail): Observable<EmailLinkResult> {
    return this.requestLink({
      ...pending,
      sendAttempt: pending.sendAttempt + 1,
    });
  }

  /** Texts a code to the number; `country` is the ISO code a national number is read in. */
  sendCode(
    accountId: string,
    country: string,
    number: string,
  ): Observable<PhoneCodeResult> {
    const client = this.matrix.clientFor(accountId);
    return this.requestCode({
      accountId,
      country,
      number: number.trim(),
      formatted: '',
      submitUrl: '',
      sid: '',
      clientSecret: client?.generateClientSecret() ?? '',
      sendAttempt: 1,
    });
  }

  resendCode(pending: PendingPhone): Observable<PhoneCodeResult> {
    return this.requestCode({
      ...pending,
      sendAttempt: pending.sendAttempt + 1,
    });
  }

  /** Hands the texted code to the server, which must accept it before `add` can bind the number. */
  submitCode(pending: PendingPhone, code: string): Observable<PhoneCodeCheck> {
    return defer(() => {
      const client = this.matrix.clientFor(pending.accountId);
      if (!client) return of(refused('account-unavailable'));
      return from(
        client.submitMsisdnTokenOtherUrl(
          pending.submitUrl,
          pending.sid,
          pending.clientSecret,
          code.trim(),
        ),
      ).pipe(
        map(({ success }): PhoneCodeCheck =>
          success ? { kind: 'verified' } : refused('wrong-code'),
        ),
        catchError((err: unknown) => of(codeRefusalOf(err))),
      );
    });
  }

  /** Binds the verified address, completing the re-authentication the homeserver asks for. */
  add<P extends PendingContactAddress>(
    pending: P,
    stages: ContactAddressStages,
  ): Observable<ContactAddressAddResult<P>> {
    return defer(() => {
      const client = this.matrix.clientFor(pending.accountId);
      if (!client) return of(refused('account-unavailable'));
      // Synapse checks re-authentication before the link, so an early Continue completes
      // the session; sending it back skips a second password prompt.
      let session = pending.uiaSession;
      return from(
        driveUia(
          (probe) => {
            const auth = probe ?? (session ? { session } : null);
            if (auth && 'session' in auth && typeof auth.session === 'string') {
              session = auth.session;
            }
            return client.addThreePidOnly({
              sid: pending.sid,
              client_secret: pending.clientSecret,
              // The SDK types `auth` as `{ type }`, but a fallback stage answers with `{ session }` alone.
              ...(auth
                ? {
                    auth: auth as Parameters<
                      typeof client.addThreePidOnly
                    >[0]['auth'],
                  }
                : {}),
            });
          },
          {
            password: { user: pending.accountId, prompt: stages.password },
            fallback: ({ stage, session, pending: stillPending }) =>
              stages.confirmInBrowser({
                url: client.getFallbackAuthUrl(stage, session),
                pending: stillPending,
              }),
          },
        ),
      ).pipe(
        map((): ContactAddressAddResult<P> => ({ kind: 'added' })),
        catchError((err: unknown): Observable<ContactAddressAddResult<P>> => {
          const refusal = refusalOf(err);
          return of(
            refusal.reason === 'not-verified'
              ? {
                  kind: 'not-verified',
                  pending: session
                    ? { ...pending, uiaSession: session }
                    : pending,
                }
              : refusal,
          );
        }),
      );
    });
  }

  remove(
    accountId: string,
    address: ContactAddress,
  ): Observable<ContactAddressRemoveResult> {
    return defer(() => {
      const client = this.matrix.clientFor(accountId);
      if (!client) return of(refused('account-unavailable'));
      return from(client.deleteThreePid(address.medium, address.address)).pipe(
        map(({ id_server_unbind_result }): ContactAddressRemoveResult => ({
          kind: 'removed',
          unbind: id_server_unbind_result ?? 'success',
        })),
        catchError((err: unknown) => of(refusalOf(err))),
      );
    });
  }

  private requestLink(pending: PendingEmail): Observable<EmailLinkResult> {
    return defer(() => {
      const client = this.matrix.clientFor(pending.accountId);
      if (!client) return of(refused('account-unavailable'));
      return from(
        client.requestAdd3pidEmailToken(
          pending.email,
          pending.clientSecret,
          pending.sendAttempt,
        ),
      ).pipe(
        map(({ sid }): EmailLinkResult => ({
          kind: 'sent',
          pending: { ...pending, sid },
        })),
        catchError((err: unknown) => of(refusalOf(err))),
      );
    });
  }

  private requestCode(pending: PendingPhone): Observable<PhoneCodeResult> {
    return defer(() => {
      const client = this.matrix.clientFor(pending.accountId);
      if (!client) return of(refused('account-unavailable'));
      return from(
        client.requestAdd3pidMsisdnToken(
          pending.country,
          pending.number,
          pending.clientSecret,
          pending.sendAttempt,
        ),
      ).pipe(
        map(({ sid, submit_url, intl_fmt, msisdn }): PhoneCodeResult => {
          // The code goes wherever the server says, so only an https address is trusted with it.
          // Without one the server expects another way of verifying that Trinity cannot offer.
          if (!submit_url || !isHttps(submit_url)) {
            return refused('not-supported');
          }
          return {
            kind: 'sent',
            pending: {
              ...pending,
              sid,
              submitUrl: submit_url,
              formatted: intl_fmt || `+${msisdn}`,
            },
          };
        }),
        catchError((err: unknown) => of(phoneRefusalOf(err))),
      );
    });
  }
}

const REFUSAL_BY_ERRCODE: Readonly<
  Record<string, ContactAddressRefused['reason']>
> = {
  M_THREEPID_IN_USE: 'in-use',
  M_THREEPID_DENIED: 'cannot-send',
  M_THREEPID_MEDIUM_NOT_SUPPORTED: 'cannot-send',
  M_SERVER_NOT_TRUSTED: 'cannot-send',
  M_INVALID_PARAM: 'invalid',
  M_INVALID_EMAIL: 'invalid',
  M_THREEPID_AUTH_FAILED: 'not-verified',
};

function refused(
  reason: ContactAddressRefused['reason'],
): ContactAddressRefused {
  return { kind: 'refused', reason };
}

function isHttps(value: string): boolean {
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}

const UNSUPPORTED_ERRCODES: readonly (string | undefined)[] = [
  'M_UNRECOGNIZED',
  'M_THREEPID_MEDIUM_NOT_SUPPORTED',
  // Synapse 1.161 without an SMS provider answers 400 M_UNKNOWN.
  'M_UNKNOWN',
];

function phoneRefusalOf(err: unknown): ContactAddressRefused {
  const { kind, diagnostic } = describeMatrixRequestFailure(err);
  return kind === 'http' && UNSUPPORTED_ERRCODES.includes(diagnostic.errcode)
    ? refused('not-supported')
    : refusalOf(err);
}

/** A code the server turns down is a wrong code, whatever errcode it picks for that. */
function codeRefusalOf(err: unknown): ContactAddressRefused {
  return describeMatrixRequestFailure(err).kind === 'http'
    ? refused('wrong-code')
    : refusalOf(err);
}

function refusalOf(err: unknown): ContactAddressRefused {
  if (err instanceof UiaCancelledError) return refused('cancelled');
  if (err instanceof UiaAttemptsExceededError) {
    return refused('attempts-exceeded');
  }
  if (err instanceof UiaUnsupportedError) return refused('no-usable-stage');
  const failure = describeMatrixRequestFailure(err);
  if (failure.kind === 'network' || failure.kind === 'timeout') {
    return refused('unreachable');
  }
  if (failure.kind === 'rate-limit') {
    const retryAfterMs = failure.diagnostic.retryAfterMs;
    return {
      ...refused('rate-limited'),
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    };
  }
  const errcode = failure.diagnostic.errcode;
  return refused(
    errcode && Object.hasOwn(REFUSAL_BY_ERRCODE, errcode)
      ? REFUSAL_BY_ERRCODE[errcode]
      : 'failed',
  );
}
