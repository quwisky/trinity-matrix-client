import { Component, inject } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  TrnAlertService,
  TrnSurfaceService,
  TrnToastService,
} from '@trinity/components/overlay';
import type {
  ContactAddressRemoveResult,
  IdentityServerChoice,
} from '@trinity/data-access/contact-addresses';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { render, screen } from '@trinity/testing';
import { MockProvider } from 'ng-mocks';
import { NEVER, Subject, of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ShownAccount } from '../../shared/shown-account';
import { ContactAddressesState } from './contact-addresses-state';
import {
  ALICE,
  BOB,
  CHOSEN,
  EMAIL,
  PHONE,
  SERVER,
  fakeAddressServers,
  found,
  loaded,
  type AccountAddresses,
} from './contact-addresses.testing';
import { IdentityTermsDialogComponent } from './identity-terms-dialog.component';
import { PublishEmailDialogComponent } from './publish-email-dialog.component';

const WELL_KNOWN: IdentityServerChoice = { ...CHOSEN, source: 'well-known' };
const POLICIES = [
  { id: 'tos', name: 'Terms', url: `${SERVER}/tos`, version: '1' },
];

const sheetIsOpen = () => true;

@Component({
  providers: [ContactAddressesState, ShownAccount],
  template: '',
})
class GroupComponent {
  readonly state = inject(ContactAddressesState);
}

async function setup(addresses: AccountAddresses = {}) {
  const { activeUserId, identity, providers, workflow } =
    fakeAddressServers(addresses);
  const confirmed = new Subject<boolean>();
  /** One for each dialog, in the order they were opened. */
  const dialogs: Subject<unknown>[] = [];
  const open = vi.fn((_component: unknown, _options: object) => {
    const closed = new Subject<unknown>();
    dialogs.push(closed);
    return { closed, close: vi.fn() };
  });
  const { fixture } = await render(GroupComponent, {
    providers: [
      provideI18nTesting(['common', 'settings']),
      ...providers,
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
    activeUserId,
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
      state.toggle('a@b.c', false, sheetIsOpen);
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

  it('forgets on a switch why the other account’s identity server can’t be read', async () => {
    const { activeUserId, state, workflow } = await setup({
      choice: { kind: 'refused', reason: 'unreachable' },
    });
    expect(state.identityError()).not.toBe('');

    workflow.load.mockReturnValue(NEVER);
    activeUserId.set(BOB);
    TestBed.tick();

    expect(state.identityError()).toBe('');
  });

  it('forgets why the identity server can’t be read when the addresses can’t be either', async () => {
    const { state, workflow } = await setup({
      choice: { kind: 'refused', reason: 'unreachable' },
    });
    expect(state.identityError()).not.toBe('');

    workflow.load.mockReturnValue(of({ kind: 'refused', reason: 'failed' }));
    state.refresh();
    TestBed.tick();

    expect(state.identityError()).toBe('');
  });

  it('changes nothing between an account switch and the next read', async () => {
    const { activeUserId, confirm, identity, state } = await setup({
      findable: found('a@b.c'),
    });

    activeUserId.set(BOB);

    state.toggle('a@b.c', false, sheetIsOpen);
    state.remove(EMAIL);

    expect(identity.unpublish).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
  });

  it('empties the announcement with the error, so the same words are read out again', async () => {
    const { state } = await setup();
    state.fail('Something went wrong. Try again.');

    state.clearError();

    expect(state.error()).toBe('');
    expect(state.announcement()).toBe('');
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
        closeWhen: expect.anything(),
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

    it('keeps the address busy from the question to the answer', async () => {
      const { confirm, confirmed, identity, state, workflow } = await setup();
      const removed = new Subject<ContactAddressRemoveResult>();
      workflow.remove.mockReturnValue(removed);

      state.remove(EMAIL);
      expect(state.busyAddresses().has('a@b.c')).toBe(true);
      confirmed.next(true);
      state.remove(EMAIL);
      state.toggle('a@b.c', true, sheetIsOpen);

      expect(confirm).toHaveBeenCalledOnce();
      expect(workflow.remove).toHaveBeenCalledOnce();
      expect(identity.terms).not.toHaveBeenCalled();
      expect(state.busyAddresses().has('a@b.c')).toBe(true);

      removed.next({ kind: 'refused', reason: 'failed' });
      removed.complete();
      expect(state.busyAddresses().size).toBe(0);
    });

    it('is not busy after the question is cancelled', async () => {
      const { confirmed, state } = await setup();

      state.remove(EMAIL);
      confirmed.next(false);
      confirmed.complete();

      expect(state.busyAddresses().size).toBe(0);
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

    it('withdraws the question once another account is active', async () => {
      const { confirm, state, switchTo } = await setup();
      const withdrawn = vi.fn();
      state.remove(EMAIL);
      confirm.mock.calls[0][0].closeWhen?.subscribe(withdrawn);
      expect(withdrawn).not.toHaveBeenCalled();

      await switchTo(BOB);

      expect(withdrawn).toHaveBeenCalled();
    });

    it('finishes a removal that was running on a switch, without reading the other list', async () => {
      const { confirmed, fixture, showToast, state, switchTo, workflow } =
        await setup();
      const removed = new Subject<ContactAddressRemoveResult>();
      workflow.remove.mockReturnValue(removed);
      state.remove(EMAIL);
      confirmed.next(true);
      await switchTo(BOB);
      workflow.load.mockClear();

      removed.next({ kind: 'removed', unbind: 'success' });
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

      state.toggle('a@b.c', true, sheetIsOpen);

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

      state.toggle('a@b.c', true, sheetIsOpen);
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

      state.toggle('a@b.c', true, sheetIsOpen);

      expect(open.mock.calls[0][1]).toMatchObject({
        autoFocus: '[data-autofocus]',
      });
    });

    it('saves the consent, then opens the publish dialog', async () => {
      const { dialogs, identity, needConsent, open, state } = await setup();
      needConsent();

      state.toggle('a@b.c', true, sheetIsOpen);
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

      state.toggle('a@b.c', true, sheetIsOpen);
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

      state.toggle('a@b.c', true, sheetIsOpen);
      dialogs[0].next(undefined);

      expect(identity.use).not.toHaveBeenCalled();
    });

    it('saves a well-known server after its terms are accepted, before publishing', async () => {
      const { dialogs, identity, needConsent, open, state } = await setup({
        choice: WELL_KNOWN,
      });
      needConsent();

      state.toggle('a@b.c', true, sheetIsOpen);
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

      state.toggle('a@b.c', true, sheetIsOpen);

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

      state.toggle('a@b.c', true, sheetIsOpen);

      expect(open).not.toHaveBeenCalled();
      expect(state.error()).toBe(
        'Trinity Chat couldn’t reach vector.im. Try again later.',
      );
    });
  });

  describe('when the sheet is closed meanwhile', () => {
    it('opens no dialog when the sheet closed before the terms came', async () => {
      const { identity, open, state } = await setup();
      const terms = new Subject();
      identity.terms.mockReturnValue(terms);
      let sheetOpen = true;
      state.toggle('a@b.c', true, () => sheetOpen);
      identity.findable.mockClear();

      sheetOpen = false;
      terms.next({ kind: 'needs-consent', policies: POLICIES });
      terms.complete();

      expect(open).not.toHaveBeenCalled();
      expect(identity.acceptTerms).not.toHaveBeenCalled();
      expect(identity.findable).toHaveBeenCalledOnce();
      expect(state.busyAddresses().size).toBe(0);
    });

    it.each([
      ['wants consent', { kind: 'needs-consent', policies: POLICIES }],
      ['has it already', { kind: 'accepted' }],
    ])(
      'neither asks nor saves a server that is only suggested: it %s',
      async (_what, answer) => {
        const { identity, open, state } = await setup({ choice: WELL_KNOWN });
        const before = state.identity();
        const terms = new Subject();
        identity.terms.mockReturnValue(terms);
        let sheetOpen = true;
        state.toggle('a@b.c', true, () => sheetOpen);

        sheetOpen = false;
        terms.next(answer);
        terms.complete();

        expect(open).not.toHaveBeenCalled();
        expect(identity.use).not.toHaveBeenCalled();
        expect(identity.findable).not.toHaveBeenCalled();
        expect(state.identity()).toEqual(before);
        expect(state.busyAddresses().size).toBe(0);
      },
    );

    it('asks nothing when a suggested server the person accepted can’t be saved', async () => {
      const { dialogs, identity, needConsent, open, state } = await setup({
        choice: WELL_KNOWN,
      });
      needConsent();
      const saved = new Subject();
      identity.use.mockReturnValue(saved);
      let sheetOpen = true;
      state.toggle('a@b.c', true, () => sheetOpen);
      dialogs[0].next(true);

      sheetOpen = false;
      saved.next({ kind: 'refused', reason: 'unreachable' });
      saved.complete();

      expect(open).toHaveBeenCalledOnce();
      expect(identity.findable).not.toHaveBeenCalled();
      expect(state.identity()?.choice).toEqual(WELL_KNOWN);
    });

    it('opens no dialog when the sheet closed before the link dialog', async () => {
      const { dialogs, identity, needConsent, open, state } = await setup();
      needConsent();
      const consent = new Subject();
      identity.acceptTerms.mockReturnValue(consent);
      let sheetOpen = true;
      state.toggle('a@b.c', true, () => sheetOpen);
      dialogs[0].next(true);
      identity.findable.mockClear();

      sheetOpen = false;
      consent.next({ kind: 'accepted' });
      consent.complete();

      expect(open).toHaveBeenCalledOnce();
      expect(identity.findable).toHaveBeenCalledOnce();
      expect(state.busyAddresses().size).toBe(0);
    });

    it('a closed sheet doesn’t stop switching off', async () => {
      const { identity, showToast, state } = await setup({
        findable: found('a@b.c'),
      });
      const unpublished = new Subject();
      identity.unpublish.mockReturnValue(unpublished);
      let sheetOpen = true;
      state.toggle('a@b.c', false, () => sheetOpen);
      identity.findable.mockReturnValue(found());

      sheetOpen = false;
      unpublished.next({ kind: 'unpublished' });
      unpublished.complete();

      expect(state.isPublished('a@b.c')).toBe(false);
      expect(showToast).toHaveBeenCalledExactlyOnceWith(
        'People can no longer find you by a@b.c.',
      );
    });
  });

  describe('no longer letting people find an address', () => {
    it('asks the server again and says so', async () => {
      const { identity, showToast, state } = await setup({
        findable: found('a@b.c'),
      });
      identity.findable.mockReturnValue(found());

      state.toggle('a@b.c', false, sheetIsOpen);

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

      state.toggle('a@b.c', false, sheetIsOpen);

      const message = 'vector.im may still let people find you by a@b.c.';
      expect(showToast).not.toHaveBeenCalled();
      expect(state.error()).toBe(message);
      expect(state.announcement()).toBe(message);
      expect(state.isPublished('a@b.c')).toBe(true);
    });
  });

  describe('closes terms, link and question when the addresses are no longer on screen', () => {
    afterEach(() => TestBed.inject(TrnSurfaceService).closeAll());

    const dialog = () => screen.queryByRole('dialog');

    async function openOnScreen() {
      const servers = fakeAddressServers();
      const { fixture } = await render(GroupComponent, {
        providers: [
          provideI18nTesting(['common', 'settings']),
          ...servers.providers,
          MockProvider(TrnToastService),
        ],
      });
      await fixture.whenStable();
      return { ...servers, fixture, state: fixture.componentInstance.state };
    }

    it('the terms', async () => {
      const { fixture, identity, state } = await openOnScreen();
      identity.terms.mockReturnValue(
        of({ kind: 'needs-consent', policies: POLICIES }),
      );
      state.toggle('a@b.c', true, sheetIsOpen);
      await fixture.whenStable();
      expect(dialog()).toHaveAccessibleName('Accept vector.im’s terms');
      identity.findable.mockClear();

      fixture.destroy();

      expect(dialog()).toBeNull();
      expect(identity.findable).not.toHaveBeenCalled();
    });

    it('the link', async () => {
      const { fixture, identity, state } = await openOnScreen();
      state.toggle('a@b.c', true, sheetIsOpen);
      await fixture.whenStable();
      expect(dialog()).toHaveAccessibleName('Check your email');
      identity.findable.mockClear();

      fixture.destroy();

      expect(dialog()).toBeNull();
      expect(identity.findable).not.toHaveBeenCalled();
    });

    it('but not a link dialog that is sending', async () => {
      const { fixture, identity, state } = await openOnScreen();
      identity.sendPublishCheck.mockReturnValue(NEVER);
      state.toggle('a@b.c', true, sheetIsOpen);
      await fixture.whenStable();

      fixture.destroy();

      expect(dialog()).not.toBeNull();
    });

    it('the question', async () => {
      const { fixture, state, workflow } = await openOnScreen();
      state.remove(EMAIL);
      await fixture.whenStable();
      expect(dialog()).toHaveAccessibleName('Remove a@b.c?');

      fixture.destroy();

      expect(dialog()).toBeNull();
      expect(workflow.remove).not.toHaveBeenCalled();
    });
  });
});
