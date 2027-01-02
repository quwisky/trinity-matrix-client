import { Component, inject, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  TrnAlertService,
  TrnSurfaceService,
  TrnToastService,
} from '@trinity/components/overlay';
import {
  ContactAddressesWorkflow,
  IdentityServerService,
  type ContactAddress,
  type ContactAddressesLoad,
  type ContactAddressRemoveResult,
  type IdentityServerChoice,
} from '@trinity/data-access/contact-addresses';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { render } from '@trinity/testing';
import { MockProvider } from 'ng-mocks';
import { Subject, of, type Observable } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { ShownAccount } from '../../shared/shown-account';
import { ContactAddressesState } from './contact-addresses-state';
import { IdentityTermsDialogComponent } from './identity-terms-dialog.component';
import { PublishEmailDialogComponent } from './publish-email-dialog.component';

const ALICE = '@alice:example.org';
const BOB = '@bob:example.org';
const EMAIL: ContactAddress = { medium: 'email', address: 'a@b.c' };
const PHONE: ContactAddress = { medium: 'msisdn', address: '4912345' };
const SERVER = 'https://vector.im';
const CHOSEN: IdentityServerChoice = {
  kind: 'set',
  url: SERVER,
  source: 'account',
};
const WELL_KNOWN: IdentityServerChoice = { ...CHOSEN, source: 'well-known' };
const POLICIES = [
  { id: 'tos', name: 'Terms', url: `${SERVER}/tos`, version: '1' },
];

const loaded = (
  addresses: readonly ContactAddress[],
  canChange = true,
): ContactAddressesLoad => ({ kind: 'loaded', addresses, canChange });
const found = (...addresses: string[]) =>
  of({ kind: 'loaded', published: new Set(addresses) } as const);

@Component({
  providers: [ContactAddressesState, ShownAccount],
  template: '',
})
class GroupComponent {
  readonly state = inject(ContactAddressesState);
}

async function setup({
  load = loaded([EMAIL]),
  choice = CHOSEN,
  findable = found(),
}: {
  load?: ContactAddressesLoad;
  choice?: IdentityServerChoice;
  findable?: Observable<unknown>;
} = {}) {
  const activeUserId = signal(ALICE);
  const confirmed = new Subject<boolean>();
  /** One for each dialog, in the order they were opened. */
  const dialogs: Subject<unknown>[] = [];
  const open = vi.fn((_component: unknown, _options: object) => {
    const closed = new Subject<unknown>();
    dialogs.push(closed);
    return { closed };
  });
  const workflow = {
    load: vi.fn((_accountId: string) => of(load)),
    remove: vi.fn((): Observable<ContactAddressRemoveResult> =>
      of({ kind: 'removed', unbind: 'success' }),
    ),
  };
  const identity = {
    choice: vi.fn(() => of(choice)),
    use: vi.fn((): Observable<unknown> => of({ kind: 'saved', url: SERVER })),
    terms: vi.fn((): Observable<unknown> => of({ kind: 'accepted' })),
    acceptTerms: vi.fn((): Observable<unknown> => of({ kind: 'accepted' })),
    unpublish: vi.fn((): Observable<unknown> => of({ kind: 'unpublished' })),
    findable: vi.fn(() => findable),
  };
  const { fixture } = await render(GroupComponent, {
    providers: [
      provideI18nTesting(['common', 'settings']),
      MockProvider(MatrixClientService, {
        activeUserId: activeUserId.asReadonly(),
      }),
      { provide: ContactAddressesWorkflow, useValue: workflow },
      { provide: IdentityServerService, useValue: identity },
      MockProvider(TrnSurfaceService, {
        open: open as unknown as TrnSurfaceService['open'],
      }),
      MockProvider(TrnAlertService, {
        confirm$: vi.fn(() => confirmed.asObservable()),
      }),
      MockProvider(TrnToastService),
    ],
  });
  await fixture.whenStable();
  return {
    fixture,
    state: fixture.componentInstance.state,
    workflow,
    identity,
    open,
    dialogs,
    confirmed,
    confirm: vi.mocked(TestBed.inject(TrnAlertService).confirm$),
    showToast: vi.mocked(TestBed.inject(TrnToastService).show),
    needConsent: () =>
      identity.terms.mockReturnValue(
        of({ kind: 'needs-consent', policies: POLICIES }),
      ),
    async switchTo(accountId: string) {
      activeUserId.set(accountId);
      await fixture.whenStable();
    },
  };
}

describe('ContactAddressesState', () => {
  describe('reading', () => {
    it('asks a chosen server about every address of the account', async () => {
      const { identity, state, workflow } = await setup({
        load: loaded([EMAIL, PHONE]),
        findable: found('4912345'),
      });

      expect(workflow.load).toHaveBeenCalledExactlyOnceWith(ALICE);
      expect(identity.findable).toHaveBeenCalledExactlyOnceWith(ALICE, SERVER, [
        'a@b.c',
        '4912345',
      ]);
      expect(state.emails()).toEqual([EMAIL]);
      expect(state.phones()).toEqual([PHONE]);
      expect(state.isPublished('a@b.c')).toBe(false);
      expect(state.isPublished('4912345')).toBe(true);
      expect(state.toUnpublish()).toEqual(['4912345']);
    });

    it('does not contact a well-known server', async () => {
      const { identity, state } = await setup({ choice: WELL_KNOWN });

      expect(identity.findable).not.toHaveBeenCalled();
      expect(state.identity()).toEqual({
        choice: WELL_KNOWN,
        published: [],
        failed: false,
      });
    });

    it('offers every address to unpublish when the server can’t be asked', async () => {
      const { state } = await setup({
        load: loaded([EMAIL, PHONE]),
        findable: of({ kind: 'refused', reason: 'unreachable' }),
      });

      expect(state.identity()?.failed).toBe(true);
      expect(state.toUnpublish()).toEqual(['a@b.c', '4912345']);
    });

    it('forgets everything of the other account on a switch', async () => {
      const { identity, state, switchTo, workflow } = await setup({
        findable: found('a@b.c'),
      });
      identity.unpublish.mockReturnValue(new Subject());
      state.toggle('a@b.c', false);
      state.fail('Something went wrong.');
      workflow.load.mockReturnValue(new Subject<never>());

      await switchTo(BOB);

      expect(workflow.load).toHaveBeenLastCalledWith(BOB);
      expect(state.accountId()).toBe(BOB);
      expect(state.load()).toEqual({ kind: 'loading' });
      expect(state.emails()).toEqual([]);
      expect(state.identity()).toBeNull();
      expect(state.busyAddresses().size).toBe(0);
      expect(state.error()).toBe('');
    });
  });

  describe('removing', () => {
    it('confirms, then reads the list again and says so', async () => {
      const { confirm, confirmed, fixture, showToast, state, workflow } =
        await setup();

      state.remove(EMAIL);
      expect(confirm).toHaveBeenCalledExactlyOnceWith({
        header: 'Remove a@b.c?',
        message: 'You won’t be able to reset your password with it.',
        confirmText: 'Remove',
        cancelText: 'Cancel',
        variant: 'danger',
      });
      expect(workflow.remove).not.toHaveBeenCalled();

      workflow.load.mockReturnValue(of(loaded([])));
      confirmed.next(true);
      await fixture.whenStable();

      expect(workflow.remove).toHaveBeenCalledExactlyOnceWith(ALICE, EMAIL);
      expect(state.emails()).toEqual([]);
      expect(showToast).toHaveBeenCalledExactlyOnceWith('a@b.c was removed.');
      expect(state.announcement()).toBe('a@b.c was removed.');
    });

    it('says what removing a number means', async () => {
      const { confirm, state } = await setup({ load: loaded([PHONE]) });

      state.remove(PHONE);

      expect(confirm).toHaveBeenCalledWith(
        expect.objectContaining({
          header: 'Remove +4912345?',
          message: 'It will no longer be linked to your account.',
        }),
      );
    });

    it('removes nothing when the question is cancelled', async () => {
      const { confirmed, state, workflow } = await setup();

      state.remove(EMAIL);
      confirmed.next(false);

      expect(workflow.remove).not.toHaveBeenCalled();
    });

    it('says why it was refused and keeps the list', async () => {
      const { confirmed, fixture, state, workflow } = await setup();
      workflow.remove.mockReturnValue(
        of({ kind: 'refused', reason: 'failed' }),
      );

      state.remove(EMAIL);
      confirmed.next(true);
      await fixture.whenStable();

      expect(state.error()).toBe('Something went wrong. Try again.');
      expect(state.announcement()).toBe('Something went wrong. Try again.');
      expect(workflow.load).toHaveBeenCalledOnce();
    });

    it('removes from the account the question was opened for', async () => {
      const { confirmed, fixture, showToast, state, switchTo, workflow } =
        await setup();
      state.remove(EMAIL);
      await switchTo(BOB);
      workflow.load.mockClear();

      confirmed.next(true);
      await fixture.whenStable();

      expect(workflow.remove).toHaveBeenCalledExactlyOnceWith(ALICE, EMAIL);
      expect(showToast).toHaveBeenCalledWith('a@b.c was removed.');
      expect(workflow.load).not.toHaveBeenCalled();
    });

    it.each([
      [
        'names the server that may still list it',
        CHOSEN,
        'a@b.c was removed. vector.im may still let people find you by it.',
      ],
      [
        'warns without a host when no server is chosen',
        { kind: 'none' } as const,
        'a@b.c was removed. An identity server may still let people find you by it.',
      ],
    ])('%s', async (_what, choice, message) => {
      const { confirmed, showToast, state, workflow } = await setup({ choice });
      workflow.remove.mockReturnValue(
        of({ kind: 'removed', unbind: 'no-support' }),
      );

      state.remove(EMAIL);
      confirmed.next(true);

      expect(showToast).toHaveBeenCalledExactlyOnceWith(message);
      expect(state.announcement()).toBe(message);
    });
  });

  describe('letting people find an address', () => {
    it('goes straight to the publish dialog when the terms are accepted', async () => {
      const { identity, open, state } = await setup();

      state.toggle('a@b.c', true);

      expect(identity.terms).toHaveBeenCalledExactlyOnceWith(ALICE, SERVER);
      expect(open).toHaveBeenCalledExactlyOnceWith(
        PublishEmailDialogComponent,
        expect.objectContaining({
          ariaDescribedBy: 'publish-email-body',
          inputs: { accountId: ALICE, url: SERVER, address: 'a@b.c' },
        }),
      );
      expect(state.busyAddresses().has('a@b.c')).toBe(true);
    });

    it('sends nothing further after Not now', async () => {
      const { dialogs, identity, needConsent, open, state } = await setup();
      needConsent();

      state.toggle('a@b.c', true);
      expect(open).toHaveBeenCalledExactlyOnceWith(
        IdentityTermsDialogComponent,
        expect.objectContaining({
          ariaDescribedBy: 'identity-terms-body',
          inputs: { host: 'vector.im', policies: POLICIES },
        }),
      );
      dialogs[0].next(undefined);

      expect(identity.acceptTerms).not.toHaveBeenCalled();
      expect(open).toHaveBeenCalledOnce();
      expect(state.isPublished('a@b.c')).toBe(false);
      expect(state.busyAddresses().size).toBe(0);
    });

    it('starts the terms dialog on Not now, not on Accept', async () => {
      const { needConsent, open, state } = await setup();
      needConsent();

      state.toggle('a@b.c', true);

      expect(open.mock.calls[0][1]).toMatchObject({
        autoFocus: '[data-autofocus]',
      });
    });

    it('saves the consent, then opens the publish dialog', async () => {
      const { dialogs, identity, needConsent, open, state } = await setup();
      needConsent();

      state.toggle('a@b.c', true);
      dialogs[0].next(true);

      expect(identity.acceptTerms).toHaveBeenCalledExactlyOnceWith(
        ALICE,
        SERVER,
        POLICIES,
      );
      expect(open.mock.calls[1][0]).toBe(PublishEmailDialogComponent);
    });

    it('says so once it is published and asks the server again', async () => {
      const { dialogs, identity, showToast, state } = await setup();

      state.toggle('a@b.c', true);
      identity.findable.mockReturnValue(found('a@b.c'));
      dialogs[0].next({ kind: 'published' });

      expect(showToast).toHaveBeenCalledExactlyOnceWith(
        'People who know a@b.c can now find you.',
      );
      expect(identity.findable).toHaveBeenCalledTimes(2);
      expect(state.isPublished('a@b.c')).toBe(true);
      expect(state.busyAddresses().size).toBe(0);
    });

    it('does not save a well-known server when its terms get Not now', async () => {
      const { dialogs, identity, needConsent, state } = await setup({
        choice: WELL_KNOWN,
      });
      needConsent();

      state.toggle('a@b.c', true);
      dialogs[0].next(undefined);

      expect(identity.use).not.toHaveBeenCalled();
    });

    it('saves a well-known server after its terms are accepted, before publishing', async () => {
      const { dialogs, identity, needConsent, open, state } = await setup({
        choice: WELL_KNOWN,
      });
      needConsent();

      state.toggle('a@b.c', true);
      dialogs[0].next(true);

      expect(open.mock.calls.map(([component]) => component)).toEqual([
        IdentityTermsDialogComponent,
        PublishEmailDialogComponent,
      ]);
      const order = [
        open.mock.invocationCallOrder[0],
        identity.acceptTerms.mock.invocationCallOrder[0],
        identity.use.mock.invocationCallOrder[0],
        open.mock.invocationCallOrder[1],
      ];
      expect(order).toEqual([...order].sort((a, b) => a - b));
    });

    it('makes a well-known server the account’s choice first', async () => {
      const { identity, open, state } = await setup({ choice: WELL_KNOWN });
      expect(identity.findable).not.toHaveBeenCalled();

      state.toggle('a@b.c', true);

      expect(identity.use).toHaveBeenCalledExactlyOnceWith(ALICE, SERVER);
      expect(identity.terms).toHaveBeenCalledBefore(identity.use);
      expect(identity.use).toHaveBeenCalledBefore(open);
      expect(state.identity()?.choice).toEqual(CHOSEN);
    });

    it('stops with the reason when the well-known server can’t be saved', async () => {
      const { identity, open, state } = await setup({ choice: WELL_KNOWN });
      identity.use.mockReturnValue(
        of({ kind: 'refused', reason: 'unreachable' }),
      );

      state.toggle('a@b.c', true);

      expect(open).not.toHaveBeenCalled();
      expect(state.error()).toBe(
        'Trinity Chat couldn’t reach vector.im. Try again later.',
      );
    });
  });

  describe('no longer letting people find an address', () => {
    it('asks the server again and says so', async () => {
      const { identity, showToast, state } = await setup({
        findable: found('a@b.c'),
      });
      identity.findable.mockReturnValue(found());

      state.toggle('a@b.c', false);

      expect(identity.unpublish).toHaveBeenCalledExactlyOnceWith(
        ALICE,
        SERVER,
        'a@b.c',
      );
      expect(showToast).toHaveBeenCalledExactlyOnceWith(
        'People can no longer find you by a@b.c.',
      );
      expect(state.isPublished('a@b.c')).toBe(false);
    });

    it('claims no success when the server still lists the address', async () => {
      const { showToast, state } = await setup({ findable: found('a@b.c') });

      state.toggle('a@b.c', false);

      const message = 'vector.im may still let people find you by a@b.c.';
      expect(showToast).not.toHaveBeenCalled();
      expect(state.error()).toBe(message);
      expect(state.announcement()).toBe(message);
      expect(state.isPublished('a@b.c')).toBe(true);
    });
  });
});
