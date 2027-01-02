import {
  DestroyRef,
  Injectable,
  computed,
  inject,
  signal,
  type Signal,
} from '@angular/core';
import { takeUntilDestroyed, toObservable } from '@angular/core/rxjs-interop';
import { TrnAlertService, TrnToastService } from '@trinity/components/overlay';
import {
  ContactAddressesWorkflow,
  IdentityServerService,
  type ContactAddress,
  type ContactAddressesLoad,
  type IdentityServerChoice,
} from '@trinity/data-access/contact-addresses';
import {
  filter,
  finalize,
  map,
  of,
  switchMap,
  take,
  takeUntil,
  tap,
  type Observable,
  type ObservedValueOf,
} from 'rxjs';
import { settingsTranslator } from '../../shared/settings-translator';
import { ShownAccount } from '../../shared/shown-account';
import { serverNameOf } from '../delete-account/delete-account.copy';
import { AddressPublishing } from './address-publishing';
import {
  hostOf,
  identityRefusalMessage,
  refusalMessage,
  shownAddress,
} from './email-addresses.copy';

export type AddressesLoad = { readonly kind: 'loading' } | ContactAddressesLoad;

/** The identity server in use and which of the account's addresses it lets people find it by. */
export interface IdentityState {
  readonly choice: IdentityServerChoice;
  /** 'unknown' while the server wants its terms signed or can't answer; it may still list addresses. */
  readonly published: readonly string[] | 'unknown';
  /** The server could not say what it lists, so the switches are off and disabled. */
  readonly failed: boolean;
}

function foundState(
  found: ObservedValueOf<ReturnType<IdentityServerService['findable']>>,
): Pick<IdentityState, 'published' | 'failed'> {
  if (found.kind === 'loaded') {
    return { published: [...found.published], failed: false };
  }
  return { published: 'unknown', failed: found.kind !== 'terms-needed' };
}

function allAddresses(
  load: Extract<ContactAddressesLoad, { kind: 'loaded' }>,
): string[] {
  return load.addresses.map(({ address }) => address);
}

/**
 * The shown account's email addresses, phone numbers and identity server, and every change to
 * them. Provide it together with `ShownAccount`.
 */
@Injectable()
export class ContactAddressesState {
  private readonly workflow = inject(ContactAddressesWorkflow);
  private readonly identityServer = inject(IdentityServerService);
  private readonly alert = inject(TrnAlertService);
  private readonly toast = inject(TrnToastService);
  private readonly account = inject(ShownAccount);
  private readonly destroyRef = inject(DestroyRef);
  private readonly translate = settingsTranslator();
  private readonly reloads = signal(0);
  private readonly loadState = signal<AddressesLoad>({ kind: 'loading' });
  private readonly identityState = signal<IdentityState | null>(null);
  private readonly identityErrorState = signal('');
  private readonly errorState = signal('');
  private readonly announcementState = signal('');
  private readonly busyState = signal<ReadonlySet<string>>(new Set());
  private readonly publishing = new AddressPublishing({
    chosen: (accountId, url) => this.chosen(accountId, url),
    failed: (accountId, message) => {
      if (this.accountId() === accountId) this.fail(message);
    },
    reread: (accountId) => this.reread(accountId),
    isPublished: (address) => this.isPublished(address),
    say: (message) => this.say(message),
  });
  /** Whose addresses these are; `accountId` is ahead of it between a switch and the next read. */
  private readId: string | null = null;

  readonly accountId = this.account.id;
  readonly server = computed(() => serverNameOf(this.accountId() ?? ''));
  readonly load = this.loadState.asReadonly();
  readonly emails = computed(() => this.addressesOf('email'));
  readonly phones = computed(() => this.addressesOf('msisdn'));
  readonly canChange = computed(() => {
    const load = this.load();
    return load.kind === 'loaded' && load.canChange;
  });
  readonly identity = this.identityState.asReadonly();
  /** Why the identity server choice couldn't be read, or empty. */
  readonly identityError = this.identityErrorState.asReadonly();
  /** Why the last action failed, or empty; the newest counts. */
  readonly error = this.errorState.asReadonly();
  /** What a screen reader hears about changes; toasts alone aren't reliably announced. */
  readonly announcement = this.announcementState.asReadonly();
  /** Addresses with a request or dialog open; a second change to one is ignored. */
  readonly busyAddresses = this.busyState.asReadonly();
  /** Set while the identity server is being turned off, from the question to the answer. */
  readonly serverBusy = signal(false);
  /** What Turn off and Change unpublish first: when unsure, every address on the account. */
  readonly toUnpublish: Signal<readonly string[]> = computed(() => {
    const published = this.identity()?.published ?? [];
    if (published !== 'unknown') return published;
    const load = this.load();
    return load.kind === 'loaded' ? allAddresses(load) : [];
  });

  constructor() {
    toObservable(computed(() => ({ id: this.accountId(), n: this.reloads() })))
      .pipe(
        map(({ id }) => id),
        filter((id) => id !== null),
        tap((id) => this.forgetOtherAccount(id)),
        switchMap((id) =>
          this.workflow.load(id).pipe(
            // The list must not wait on the identity server.
            tap((load) => {
              this.loadState.set(load);
              if (load.kind === 'refused') this.identityErrorState.set('');
            }),
            switchMap((load) =>
              load.kind === 'loaded' ? this.loadIdentity(id, load) : of(null),
            ),
          ),
        ),
        takeUntilDestroyed(),
      )
      .subscribe((identity) => {
        this.identityState.set(identity);
        // Only now, so that Try again keeps the old message and the focus while it asks.
        if (identity) this.identityErrorState.set('');
      });
  }

  isPublished(address: string): boolean {
    const published = this.identity()?.published;
    return Array.isArray(published) && published.includes(address);
  }

  /**
   * Lets people find the account by `address`, or stops it; one request at a time. Once
   * `sheetOpen` says no, turning on stops before its next dialog.
   */
  toggle(address: string, on: boolean, sheetOpen: () => boolean): void {
    const accountId = this.accountId();
    const identity = this.identity();
    const choice = identity?.choice;
    if (
      !accountId ||
      choice?.kind !== 'set' ||
      identity?.failed ||
      !this.canStart(accountId, address)
    ) {
      return;
    }
    this.clearError();
    this.setBusy(address, true);
    (on
      ? this.publishing.turnOn(accountId, address, choice, sheetOpen)
      : this.publishing.turnOff(accountId, address, choice.url)
    )
      .pipe(
        finalize(() => this.setBusy(address, false)),
        // Ends before its dialogs close, which would start one more read.
        takeUntil(this.account.switchedFrom(accountId)),
      )
      .subscribe();
  }

  /** Asks first, then removes the address from the account. */
  remove(address: ContactAddress): void {
    const accountId = this.accountId();
    if (!accountId || !this.canStart(accountId, address.address)) return;
    const text = this.translate();
    const shown = shownAddress(address.address);
    this.setBusy(address.address, true);
    this.alert
      .confirm$({
        header: text('settings.account.emails.removeTitle', {
          address: shown,
        }),
        message: text(
          address.medium === 'msisdn'
            ? 'settings.account.phones.removeBody'
            : 'settings.account.emails.removeBody',
        ),
        confirmText: text('settings.account.emails.remove'),
        cancelText: text('settings.account.cancel'),
        variant: 'danger',
        closeWhen: this.account.switchedFrom(accountId),
      })
      .pipe(
        take(1),
        filter(Boolean),
        switchMap(() => this.workflow.remove(accountId, address)),
        tap((result) => {
          const current = this.accountId() === accountId;
          if (result.kind === 'removed') {
            const choice = this.identity()?.choice;
            if (current) this.clearError();
            this.say(
              result.unbind !== 'no-support'
                ? text('settings.account.emails.removed', {
                    address: shown,
                  })
                : choice?.kind === 'set'
                  ? text('settings.account.emails.removedStillFindable', {
                      address: shown,
                      host: hostOf(choice.url),
                    })
                  : text('settings.account.emails.removedMayStillFindable', {
                      address: shown,
                    }),
            );
            if (current) this.refresh();
          } else if (current) {
            this.fail(
              refusalMessage(
                text,
                result.reason,
                this.server(),
                result.retryAfterMs,
              ),
            );
          }
        }),
        finalize(() => this.setBusy(address.address, false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe();
  }

  /** Says that `address` was added to `accountId`, and reads the list again if it is still shown. */
  added(accountId: string, address: string): void {
    this.say(
      this.translate()('settings.account.emails.added', { email: address }),
    );
    if (this.accountId() === accountId) this.refresh();
  }

  fail(message: string): void {
    this.errorState.set(message);
    this.announcementState.set(message);
  }

  /** Empties the announcement too, so the same words are read out again next time. */
  clearError(): void {
    this.errorState.set('');
    this.announcementState.set('');
  }

  /** Reads everything again and says so. */
  retry(): void {
    this.clearError();
    this.announcementState.set(
      this.translate()('settings.account.tryingAgain'),
    );
    this.refresh();
  }

  refresh(): void {
    this.reloads.update((n) => n + 1);
  }

  private canStart(accountId: string, address: string): boolean {
    return (
      accountId === this.readId &&
      !this.serverBusy() &&
      !this.busyAddresses().has(address)
    );
  }

  private forgetOtherAccount(id: string): void {
    if (id === this.readId) return;
    this.readId = id;
    this.loadState.set({ kind: 'loading' });
    this.identityState.set(null);
    this.identityErrorState.set('');
    this.busyState.set(new Set());
    this.clearError();
  }

  private loadIdentity(
    accountId: string,
    load: Extract<ContactAddressesLoad, { kind: 'loaded' }>,
  ): Observable<IdentityState | null> {
    return this.identityServer.choice(accountId).pipe(
      switchMap((choice) => {
        if (choice.kind === 'refused') {
          this.identityErrorState.set(
            identityRefusalMessage(
              this.translate(),
              choice.reason,
              this.server(),
              choice.retryAfterMs,
            ),
          );
          return of(null);
        }
        // Only a server the person chose is asked; a well-known one is not contacted until they act.
        if (choice.kind !== 'set' || choice.source !== 'account') {
          return of({ choice, published: [], failed: false });
        }
        return this.identityServer
          .findable(accountId, choice.url, allAddresses(load))
          .pipe(map((found) => ({ choice, ...foundState(found) })));
      }),
    );
  }

  /**
   * Asks the identity server again what it lists, so the switches show the real state. As in
   * `loadIdentity`, only a server the person chose is asked.
   */
  private reread(accountId: string): Observable<unknown> {
    const identity = this.identity();
    const load = this.load();
    if (
      this.accountId() !== accountId ||
      identity?.choice.kind !== 'set' ||
      identity.choice.source !== 'account' ||
      load.kind !== 'loaded'
    ) {
      return of(null);
    }
    const { choice } = identity;
    return this.identityServer
      .findable(accountId, choice.url, allAddresses(load))
      .pipe(
        tap((found) => {
          if (this.accountId() !== accountId) return;
          this.identityState.set({ choice, ...foundState(found) });
        }),
      );
  }

  private chosen(accountId: string, url: string): void {
    if (this.accountId() !== accountId) return;
    this.identityState.update((identity) =>
      identity
        ? { ...identity, choice: { kind: 'set', url, source: 'account' } }
        : identity,
    );
  }

  private setBusy(address: string, busy: boolean): void {
    this.busyState.update((current) => {
      const next = new Set(current);
      if (busy) next.add(address);
      else next.delete(address);
      return next;
    });
  }

  private addressesOf(medium: ContactAddress['medium']): ContactAddress[] {
    const load = this.load();
    return load.kind === 'loaded'
      ? load.addresses.filter((address) => address.medium === medium)
      : [];
  }

  private say(message: string): void {
    this.announcementState.set(message);
    this.toast.show(message);
  }
}
