import { inject } from '@angular/core';
import { TrnSurfaceService } from '@trinity/components/overlay';
import {
  IdentityServerService,
  type IdentityPolicy,
  type IdentityServerChoice,
  type IdentityServerRefused,
} from '@trinity/data-access/contact-addresses';
import {
  EMPTY,
  filter,
  map,
  of,
  switchMap,
  take,
  tap,
  type Observable,
} from 'rxjs';
import { settingsTranslator } from '../../shared/settings-translator';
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
  private readonly translate = settingsTranslator();

  constructor(private readonly steps: PublishingSteps) {}

  turnOn(
    accountId: string,
    address: string,
    choice: Extract<IdentityServerChoice, { kind: 'set' }>,
  ): Observable<unknown> {
    const host = hostOf(choice.url);
    const refused = (result: IdentityServerRefused) => {
      this.failWith(accountId, result, host);
      return EMPTY;
    };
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
        if (terms.kind === 'accepted') return of(true);
        return this.askTerms(host, terms.policies).pipe(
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
      switchMap((saved) => this.publish(accountId, address, saved)),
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
    host: string,
    policies: readonly IdentityPolicy[],
  ): Observable<boolean> {
    return this.surfaces
      .open<true, IdentityTermsDialogComponent>(IdentityTermsDialogComponent, {
        ariaDescribedBy: 'identity-terms-body',
        autoFocus: '[data-autofocus]',
        inputs: { host, policies },
      })
      .closed.pipe(
        take(1),
        map((accepted) => accepted === true),
      );
  }

  private publish(
    accountId: string,
    address: string,
    url: string,
  ): Observable<unknown> {
    return this.surfaces
      .open<PublishEmailClosed, PublishEmailDialogComponent>(
        PublishEmailDialogComponent,
        {
          ariaDescribedBy: 'publish-email-body',
          inputs: { accountId, url, address },
          dismissGuard: (dialog) => dialog?.canDismiss() ?? true,
        },
      )
      .closed.pipe(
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
