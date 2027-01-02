import { Component, inject, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  TrnAlertService,
  TrnSurfaceService,
  TrnToastService,
  type ConfirmOptions,
} from '@trinity/components/overlay';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { fireEvent, render, screen } from '@trinity/testing';
import { MockProvider } from 'ng-mocks';
import { NEVER, Subject, of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PageFocus } from '../../shared/page-focus';
import { ShownAccount } from '../../shared/shown-account';
import { ContactAddressesState } from './contact-addresses-state';
import {
  ALICE,
  BOB,
  CHOSEN,
  EMAIL,
  SERVER,
  fakeAddressServers,
  found,
  loaded,
  type AccountAddresses,
} from './contact-addresses.testing';
import { IdentityServerRowComponent } from './identity-server-row.component';
import { IdentityServerSheetComponent } from './identity-server-sheet.component';

const SUGGESTED = { ...CHOSEN, source: 'well-known' } as const;
const UNREACHABLE = { kind: 'refused', reason: 'unreachable' } as const;
const TWO_PUBLISHED: AccountAddresses = {
  load: loaded([EMAIL, { medium: 'email', address: 'd@e.f' }]),
  findable: found('a@b.c', 'd@e.f'),
};

/** The parts of the page and the group that the row needs. */
@Component({
  selector: 'trn-test-page',
  providers: [PageFocus, ContactAddressesState, ShownAccount],
  imports: [IdentityServerRowComponent],
  template: `@if (showsRow() && state.identity()) {
    <trn-identity-server-row />
  }`,
})
class PageComponent {
  readonly state = inject(ContactAddressesState);
  readonly showsRow = signal(true);
}

@Component({
  imports: [PageComponent],
  template: `<section aria-label="Account">
    <h1 tabindex="-1">Account</h1>
    <trn-test-page />
  </section>`,
})
class InSettingsLayoutComponent {}

async function setup(addresses: AccountAddresses = {}, dialogs: object[] = []) {
  const servers = fakeAddressServers(addresses);
  const { fixture } = await render(InSettingsLayoutComponent, {
    providers: [
      provideI18nTesting(['common', 'settings']),
      ...servers.providers,
      MockProvider(TrnToastService),
      dialogs,
    ],
  });
  await fixture.whenStable();
  const page = fixture.debugElement.query(
    ({ componentInstance }) => componentInstance instanceof PageComponent,
  );
  const press = async (control: HTMLElement) => {
    control.focus();
    fireEvent.click(control);
    await fixture.whenStable();
  };
  servers.workflow.load.mockClear();
  return {
    ...servers,
    fixture,
    page: page.componentInstance as PageComponent,
    state: page.injector.get(ContactAddressesState),
    press,
  };
}

/** With a sheet and questions that only record that they were opened. */
async function setupWithFakeDialogs(addresses: AccountAddresses = {}) {
  const closed = new Subject<unknown>();
  const confirmed = new Subject<boolean>();
  const open = vi.fn(
    (_component: unknown, _options: Record<string, unknown>) => ({
      closed,
      close: vi.fn(),
    }),
  );
  const confirm = vi.fn((_options: ConfirmOptions) => confirmed.asObservable());
  const test = await setup(addresses, [
    MockProvider(TrnSurfaceService, {
      open: open as unknown as TrnSurfaceService['open'],
    }),
    MockProvider(TrnAlertService, { confirm$: confirm }),
  ]);
  return {
    ...test,
    closed,
    confirm,
    open,
    async answer(yes: boolean) {
      confirmed.next(yes);
      await test.fixture.whenStable();
    },
    async openSheet() {
      await test.press(row());
    },
    /** Presses Turn off in the sheet. */
    async turnOff() {
      await test.press(row());
      closed.next({ kind: 'turn-off' });
      await test.fixture.whenStable();
    },
  };
}

const row = () => screen.getByTestId('identity-server-change');

describe('IdentityServerRowComponent', () => {
  it.each([
    [CHOSEN, 'vector.im'],
    [SUGGESTED, 'vector.im'],
    [{ kind: 'off' }, 'Off'],
    [{ kind: 'none' }, 'None'],
  ] as const)('shows %j as %s', async (choice, value) => {
    await setup({ choice });

    expect(row()).toHaveAccessibleName(
      new RegExp(`^Identity server\\s*${value}$`),
    );
  });

  describe('the sheet', () => {
    it.each([
      [
        'the server in use',
        CHOSEN,
        { current: SERVER, published: ['a@b.c'], suggested: '' },
      ],
      [
        'the suggested server, which is not an old one',
        SUGGESTED,
        { current: '', published: [], suggested: SERVER },
      ],
      [
        'no server',
        { kind: 'off' },
        { current: '', published: [], suggested: '' },
      ],
    ] as const)('opens with %s', async (_what, choice, inputs) => {
      const { identity, open, openSheet } = await setupWithFakeDialogs({
        choice,
        findable: found('a@b.c'),
      });
      await openSheet();

      expect(open).toHaveBeenCalledExactlyOnceWith(
        IdentityServerSheetComponent,
        expect.objectContaining({ inputs: { accountId: ALICE, ...inputs } }),
      );
      expect(identity.findable).toHaveBeenCalledTimes(
        choice === CHOSEN ? 1 : 0,
      );
    });

    it.each([
      [CHOSEN, 'dialog'],
      [SUGGESTED, 'dialog'],
      [{ kind: 'off' }, '[data-autofocus]'],
      [{ kind: 'none' }, '[data-autofocus]'],
    ] as const)(
      'focuses the sheet when a server is set, and the field otherwise (%j)',
      async (choice, autoFocus) => {
        const { open, openSheet } = await setupWithFakeDialogs({ choice });
        await openSheet();

        expect(open.mock.calls[0][1]['autoFocus']).toBe(autoFocus);
      },
    );

    it('reads everything again after a saved server', async () => {
      const { closed, openSheet, workflow } = await setupWithFakeDialogs();
      await openSheet();
      closed.next({ kind: 'changed' });
      TestBed.tick();

      expect(workflow.load).toHaveBeenCalledOnce();
    });

    it('does nothing when it is dismissed', async () => {
      const { closed, confirm, openSheet, workflow } =
        await setupWithFakeDialogs();
      await openSheet();
      closed.next(undefined);
      TestBed.tick();

      expect(workflow.load).not.toHaveBeenCalled();
      expect(confirm).not.toHaveBeenCalled();
    });

    it('a failure and a partial change go to the one error line', async () => {
      const { answer, closed, identity, openSheet, state, turnOff, workflow } =
        await setupWithFakeDialogs();
      await openSheet();
      closed.next({ kind: 'partial', message: 'Couldn’t reach x.' });
      TestBed.tick();
      expect(state.error()).toBe('Couldn’t reach x.');
      expect(workflow.load).toHaveBeenCalledOnce();

      identity.turnOff.mockReturnValue(
        of({ kind: 'refused', reason: 'failed' }),
      );
      await turnOff();
      expect(state.error()).toBe('');
      await answer(true);

      expect(state.error()).toBe(
        'Trinity Chat couldn’t save that change on example.org. Try again.',
      );
      expect(workflow.load).toHaveBeenCalledOnce();
    });
  });

  describe('turning off', () => {
    it('only asks when nothing is published', async () => {
      const { answer, confirm, identity, turnOff, workflow } =
        await setupWithFakeDialogs();
      await turnOff();

      expect(confirm).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          header: 'Turn off the identity server?',
          message:
            'Nobody will be able to find you by email or phone until you choose one again.',
          confirmText: 'Turn off',
        }),
      );
      expect(identity.turnOff).not.toHaveBeenCalled();
      await answer(true);

      expect(identity.unpublishAll).not.toHaveBeenCalled();
      expect(identity.turnOff).toHaveBeenCalledExactlyOnceWith(ALICE);
      expect(workflow.load).toHaveBeenCalledOnce();
    });

    it('turns a suggested server off without contacting it', async () => {
      const { answer, identity, turnOff } = await setupWithFakeDialogs({
        choice: SUGGESTED,
      });
      await turnOff();
      await answer(true);

      expect(identity.turnOff).toHaveBeenCalledExactlyOnceWith(ALICE);
      expect(identity.unpublishAll).not.toHaveBeenCalled();
      expect(identity.findable).not.toHaveBeenCalled();
    });

    it('names the count, then unpublishes before turning off', async () => {
      const { answer, confirm, identity, turnOff } =
        await setupWithFakeDialogs(TWO_PUBLISHED);
      await turnOff();

      expect(confirm).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          message:
            'Trinity Chat will first stop vector.im from finding you by 2 addresses.',
        }),
      );
      const unpublished = new Subject();
      identity.unpublishAll.mockReturnValue(unpublished);
      await answer(true);

      expect(identity.unpublishAll).toHaveBeenCalledExactlyOnceWith(
        ALICE,
        SERVER,
        ['a@b.c', 'd@e.f'],
      );
      expect(identity.turnOff).not.toHaveBeenCalled();
      unpublished.next({ kind: 'unpublished' });

      expect(identity.turnOff).toHaveBeenCalledOnce();
    });

    it('uses the singular for one published address', async () => {
      const { confirm, turnOff } = await setupWithFakeDialogs({
        findable: found('a@b.c'),
      });
      await turnOff();

      expect(confirm).toHaveBeenCalledWith(
        expect.objectContaining({
          message:
            'Trinity Chat will first stop vector.im from finding you by 1 address.',
        }),
      );
    });

    it('asks to turn off anyway when unpublishing is refused, and cancelling leaves the server', async () => {
      const { answer, confirm, identity, state, turnOff, workflow } =
        await setupWithFakeDialogs({ findable: found('a@b.c') });
      identity.unpublishAll.mockReturnValue(of(UNREACHABLE));
      await turnOff();
      await answer(true);

      expect(confirm).toHaveBeenLastCalledWith(
        expect.objectContaining({
          header: 'Turn off anyway?',
          message:
            'vector.im may still let people find you by your email addresses and phone numbers.',
          confirmText: 'Turn off anyway',
          cancelText: 'Cancel',
          variant: 'danger',
        }),
      );
      await answer(false);

      expect(identity.turnOff).not.toHaveBeenCalled();
      expect(workflow.load).toHaveBeenCalledOnce();
      expect(state.error()).toBe(
        'Trinity Chat couldn’t reach vector.im. Try again later.',
      );
      expect(state.serverBusy()).toBe(false);
    });

    it('turns off anyway when that is confirmed after a refused unpublish', async () => {
      const { answer, identity, state, turnOff, workflow } =
        await setupWithFakeDialogs({ findable: found('a@b.c') });
      identity.unpublishAll.mockReturnValue(of(UNREACHABLE));
      await turnOff();
      await answer(true);
      await answer(true);

      expect(identity.turnOff).toHaveBeenCalledExactlyOnceWith(ALICE);
      expect(workflow.load).toHaveBeenCalledOnce();
      expect(state.error()).toBe('');
    });

    it('does nothing when the question is cancelled', async () => {
      const { answer, identity, state, turnOff, workflow } =
        await setupWithFakeDialogs({ findable: found('a@b.c') });
      await turnOff();
      await answer(false);

      expect(identity.unpublishAll).not.toHaveBeenCalled();
      expect(identity.turnOff).not.toHaveBeenCalled();
      expect(workflow.load).not.toHaveBeenCalled();
      expect(state.serverBusy()).toBe(false);
    });
  });

  describe('in real dialogs', () => {
    afterEach(() => TestBed.inject(TrnSurfaceService).closeAll());

    const dialogs = () => screen.queryAllByRole('dialog');
    const heading = () => screen.getByRole('heading', { level: 1 });
    const typeAndUse = async (
      { press }: Awaited<ReturnType<typeof setup>>,
      value: string,
    ) => {
      fireEvent.input(screen.getByTestId('identity-server-url-input'), {
        target: { value },
      });
      await press(screen.getByTestId('identity-server-save'));
    };

    it('focus returns to the row after turning off', async () => {
      const { identity, press } = await setup();
      await press(row());
      expect(dialogs()[0]).toHaveAccessibleName('Identity server');
      await press(screen.getByTestId('identity-server-turn-off'));
      expect(dialogs()).toHaveLength(1);
      expect(dialogs()[0]).toHaveAccessibleName(
        'Turn off the identity server?',
      );

      identity.choice.mockReturnValue(of({ kind: 'off' }) as never);
      await press(screen.getByTestId('alert-confirm'));

      expect(dialogs()).toEqual([]);
      expect(row()).toHaveTextContent('Off');
      expect(row()).toHaveFocus();
    });

    it('an idle sheet closes when the addresses are no longer on screen', async () => {
      const { fixture, page, press } = await setup();
      await press(row());

      page.showsRow.set(false);
      await fixture.whenStable();

      expect(dialogs()).toEqual([]);
      expect(heading()).toHaveFocus();
    });

    it('a working sheet stays until its answer', async () => {
      const test = await setup();
      const { fixture, identity, page, press } = test;
      const checked = new Subject();
      identity.check.mockReturnValue(checked);
      await press(row());
      await typeAndUse(test, 'https://new.example');

      page.showsRow.set(false);
      await fixture.whenStable();
      expect(dialogs()).toHaveLength(1);

      checked.next({ kind: 'ok', url: 'https://new.example' });
      await fixture.whenStable();

      expect(identity.use).toHaveBeenCalledExactlyOnceWith(
        ALICE,
        'https://new.example',
      );
      expect(dialogs()).toEqual([]);
    });

    it('the question closes too', async () => {
      const { fixture, identity, page, press, state } = await setup();
      await press(row());
      await press(screen.getByTestId('identity-server-turn-off'));

      page.showsRow.set(false);
      await fixture.whenStable();

      expect(dialogs()).toEqual([]);
      expect(identity.turnOff).not.toHaveBeenCalled();
      expect(state.serverBusy()).toBe(false);
      expect(heading()).toHaveFocus();
    });

    describe('on an account switch', () => {
      const NEW = 'https://new.example';

      /** Makes Bob the active account, whose addresses are still being read. */
      async function switchAccount({
        activeUserId,
        fixture,
        workflow,
      }: Awaited<ReturnType<typeof setup>>) {
        workflow.load.mockReturnValue(NEVER);
        activeUserId.set(BOB);
        await fixture.whenStable();
      }

      it('a withdrawn “Turn off anyway?” is no failure of the new account', async () => {
        const test = await setup({ findable: found('a@b.c') });
        const { identity, press, state, workflow } = test;
        identity.unpublishAll.mockReturnValue(of(UNREACHABLE));
        await press(row());
        await press(screen.getByTestId('identity-server-turn-off'));
        await press(screen.getByTestId('alert-confirm'));
        expect(dialogs()[0]).toHaveAccessibleName('Turn off anyway?');

        await switchAccount(test);

        expect(dialogs()).toEqual([]);
        expect(state.error()).toBe('');
        expect(state.announcement()).toBe('');
        expect(workflow.load).toHaveBeenCalledExactlyOnceWith(BOB);
      });

      it('a withdrawn “Change anyway?” is no failure of the new account', async () => {
        const test = await setup({ findable: found('a@b.c') });
        const { identity, press, state, workflow } = test;
        identity.unpublishAll.mockReturnValue(of(UNREACHABLE));
        await press(row());
        await typeAndUse(test, NEW);
        await press(screen.getByTestId('alert-confirm'));
        expect(dialogs()[1]).toHaveAccessibleName('Change anyway?');

        await switchAccount(test);

        expect(dialogs()).toEqual([]);
        expect(state.error()).toBe('');
        expect(state.announcement()).toBe('');
        expect(workflow.load).toHaveBeenCalledExactlyOnceWith(BOB);
      });

      it.each([
        ['is refused', UNREACHABLE],
        ['would lead to a question', { kind: 'ok', url: NEW }],
      ])('a working sheet closes when its answer %s', async (_what, answer) => {
        const test = await setup({ findable: found('a@b.c') });
        const { fixture, identity, press, state } = test;
        const checked = new Subject();
        identity.check.mockReturnValue(checked);
        await press(row());
        await typeAndUse(test, NEW);

        await switchAccount(test);
        expect(dialogs()).toHaveLength(1);

        checked.next(answer);
        await fixture.whenStable();

        expect(dialogs()).toEqual([]);
        expect(identity.unpublishAll).not.toHaveBeenCalled();
        expect(state.error()).toBe('');
      });
    });

    it('the sheet’s own question closes with it', async () => {
      const test = await setup({ findable: found('a@b.c') });
      const { fixture, identity, page, press } = test;
      await press(row());
      await typeAndUse(test, 'https://new.example');
      expect(dialogs()).toHaveLength(2);

      page.showsRow.set(false);
      await fixture.whenStable();

      expect(dialogs()).toEqual([]);
      expect(identity.unpublishAll).not.toHaveBeenCalled();
    });
  });
});
