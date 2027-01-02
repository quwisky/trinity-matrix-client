import { inject } from '@angular/core';
import {
  TrnSurfaceService,
  type TrnDialogRef,
} from '@trinity/components/overlay';
import {
  IdentityServerService,
  type IdentityPolicy,
  type IdentityServerChoice,
  type IdentityServerRefused,
} from '@trinity/data-access/contact-addresses';
import {
  EMPTY,
  filter,
  ignoreElements,
  map,
  of,
  switchMap,
  take,
  takeUntil,
  tap,
  type Observable,
} from 'rxjs';
import { settingsTranslator } from '../../shared/settings-translator';
import { ShownAccount } from '../../shared/shown-account';
import {
  hostOf,
  identityRefusalMessage,
  shownAddress,
} from './email-addresses.copy';
import { IdentityTermsDialogComponent } from './identity-terms-dialog.component';
import {
  PublishEmailDialogComponent,
  type PublishEmailClosed,
} from './publish-email-dialog.component';

/** What `ContactAddressesState` does with the steps of a change. */
interface PublishingSteps {
  /** The server is the account's own choice from now on. */
  chosen(accountId: string, url: string): void;
  failed(accountId: string, message: string): void;
  /** Asks the server again what it lists. */
  reread(accountId: string): Observable<unknown>;
  isPublished(address: string): boolean;
  say(message: string): void;
}

/** Turns on and off that people can find the account by one of its addresses. */
export class AddressPublishing {
  private readonly identityServer = inject(IdentityServerService);
  private readonly surfaces = inject(TrnSurfaceService);
  private readonly account = inject(ShownAccount);
  private readonly translate = settingsTranslator();

  constructor(private readonly steps: PublishingSteps) {}

  /**
   * Stops before its next dialog once `sheetOpen` says no, so none opens out of nowhere. A server
   * that is only suggested isn't saved then either, unless its terms were accepted here.
   */
  turnOn(
    accountId: string,
    address: string,
    choice: Extract<IdentityServerChoice, { kind: 'set' }>,
    sheetOpen: () => boolean,
  ): Observable<unknown> {
    const host = hostOf(choice.url);
    const refused = (result: IdentityServerRefused) => {
      this.failWith(accountId, result, host);
      return EMPTY;
    };
    const stopped = () => this.steps.reread(accountId).pipe(ignoreElements());
    const url = choice.url;
    // A well-known server becomes the person's choice only once its terms are accepted.
    const chosen$ = (): Observable<string> =>
      choice.source === 'account'
        ? of(url)
        : this.identityServer.use(accountId, url).pipe(
            switchMap((saved) => {
              if (saved.kind === 'refused') return refused(saved);
              this.steps.chosen(accountId, saved.url);
              return of(saved.url);
            }),
          );
    return this.identityServer.terms(accountId, url).pipe(
      switchMap((terms) => {
        if (terms.kind === 'refused') return refused(terms);
        if (!sheetOpen()) return stopped();
        if (terms.kind === 'accepted') return of(true);
        return this.askTerms(accountId, host, terms.policies).pipe(
          filter(Boolean),
          switchMap(() =>
            this.identityServer.acceptTerms(accountId, url, terms.policies),
          ),
          switchMap((accepted) =>
            accepted.kind === 'refused' ? refused(accepted) : of(true),
          ),
        );
      }),
      switchMap(chosen$),
      switchMap((saved) =>
        sheetOpen() ? this.publish(accountId, address, saved) : stopped(),
      ),
    );
  }

  turnOff(
    accountId: string,
    address: string,
    url: string,
  ): Observable<unknown> {
    return this.identityServer.unpublish(accountId, url, address).pipe(
      switchMap((result) => {
        if (result.kind === 'refused') {
          this.failWith(accountId, result, hostOf(url));
        }
        return this.steps.reread(accountId).pipe(
          tap(() => {
            if (result.kind === 'refused') return;
            // A server without unbind support reports success and keeps listing the address.
            if (this.steps.isPublished(address)) {
              this.steps.failed(
                accountId,
                this.translate()('settings.account.emails.stillFindable', {
                  host: hostOf(url),
                  email: shownAddress(address),
                }),
              );
            } else {
              this.steps.say(
                this.translate()('settings.account.emails.unpublished', {
                  email: shownAddress(address),
                }),
              );
            }
          }),
        );
      }),
    );
  }

  private askTerms(
    accountId: string,
    host: string,
    policies: readonly IdentityPolicy[],
  ): Observable<boolean> {
    const ref = this.surfaces.open<true, IdentityTermsDialogComponent>(
      IdentityTermsDialogComponent,
      {
        ariaDescribedBy: 'identity-terms-body',
        autoFocus: '[data-autofocus]',
        inputs: { host, policies },
      },
    );
    this.closeWithAccount(ref, accountId);
    return ref.closed.pipe(
      take(1),
      map((accepted) => accepted === true),
    );
  }

  private publish(
    accountId: string,
    address: string,
    url: string,
  ): Observable<unknown> {
    const ref = this.surfaces.open<
      PublishEmailClosed,
      PublishEmailDialogComponent
    >(PublishEmailDialogComponent, {
      ariaDescribedBy: 'publish-email-body',
      inputs: { accountId, url, address },
      dismissGuard: (dialog) => dialog?.canDismiss() ?? true,
    });
    this.closeWithAccount(ref, accountId);
    return ref.closed.pipe(
      take(1),
      tap((result) => {
        if (result?.kind === 'published')
          this.steps.say(
            this.translate()('settings.account.emails.published', {
              email: shownAddress(address),
            }),
          );
      }),
      switchMap(() => this.steps.reread(accountId)),
    );
  }

  /** Without a result, so the guard of a dialog that is sending keeps it until the answer. */
  private closeWithAccount(
    ref: TrnDialogRef<unknown>,
    accountId: string,
  ): void {
    this.account
      .switchedFrom(accountId)
      .pipe(takeUntil(ref.closed))
      .subscribe(() => ref.close());
  }

  private failWith(
    accountId: string,
    { reason, retryAfterMs }: IdentityServerRefused,
    host: string,
  ): void {
    this.steps.failed(
      accountId,
      identityRefusalMessage(this.translate(), reason, host, retryAfterMs),
    );
  }
}
