import { Component, signal, type Injector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  TrnAlertService,
  TrnSurfaceService,
  TrnToastService,
} from '@trinity/components/overlay';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { fireEvent, render, screen, within } from '@trinity/testing';
import axe from 'axe-core';
import { MockProvider } from 'ng-mocks';
import { NEVER, Subject, of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PageFocus } from '../../shared/page-focus';
import { AddressSheetComponent } from '../address-sheet/address-sheet.component';
import { AddEmailDialogComponent } from './add-email-dialog.component';
import { AddPhoneDialogComponent } from './add-phone-dialog.component';
import { ChangeIdentityServerDialogComponent } from './change-identity-server-dialog.component';
import { ContactAddressesState } from './contact-addresses-state';
import {
  ALICE,
  EMAIL,
  PHONE,
  SERVER,
  fakeAddressServers,
  found,
  loaded,
  type AccountAddresses,
} from './contact-addresses.testing';
import { EmailAddressesGroupComponent } from './email-addresses-group.component';

const NO_SERVER = { kind: 'none' } as const;
const UNREACHABLE = { kind: 'refused', reason: 'unreachable' } as const;

@Component({
  selector: 'trn-test-page',
  providers: [PageFocus],
  imports: [EmailAddressesGroupComponent],
  template: `@if (showsAddresses()) {
    <trn-email-addresses-group />
  }`,
})
class PageComponent {
  readonly showsAddresses = signal(true);
}

/** The page inside a detail pane shaped like the settings layout's. */
@Component({
  imports: [PageComponent],
  template: `<section aria-label="Account">
    <h1 tabindex="-1">Account</h1>
    <trn-test-page />
  </section>`,
})
class InSettingsLayoutComponent {}

async function setup(
  addresses: AccountAddresses = {},
  dialogs = [] as object[],
) {
  const servers = fakeAddressServers(addresses);
  const { container, fixture } = await render(InSettingsLayoutComponent, {
    providers: [
      provideI18nTesting(['common', 'settings']),
      ...servers.providers,
      MockProvider(TrnToastService),
      dialogs,
    ],
  });
  await fixture.whenStable();
  const childOf = <T>(type: new () => T) =>
    fixture.debugElement.query(
      ({ componentInstance }) => componentInstance instanceof type,
    );
  return {
    ...servers,
    container,
    fixture,
    page: childOf(PageComponent).componentInstance as PageComponent,
    state: childOf(EmailAddressesGroupComponent).injector.get(
      ContactAddressesState,
    ),
    toast: TestBed.inject(TrnToastService),
    async press(control: HTMLElement) {
      control.focus();
      fireEvent.click(control);
      await fixture.whenStable();
    },
  };
}

/** With dialogs and questions that only record that they were opened. */
async function setupWithFakeDialogs(addresses: AccountAddresses = {}) {
  const closed = new Subject<unknown>();
  const confirmed = new Subject<boolean>();
  const open = vi.fn(
    (_component: unknown, _options: Record<string, unknown>) => ({
      closed,
      close: vi.fn(),
    }),
  );
  const confirm = vi.fn((_options: object) => confirmed.asObservable());
  const test = await setup(addresses, [
    MockProvider(TrnSurfaceService, {
      open: open as unknown as TrnSurfaceService['open'],
    }),
    MockProvider(TrnAlertService, { confirm$: confirm }),
  ]);
  return { ...test, closed, confirm, confirmed, open };
}

const rows = () => screen.queryAllByTestId('contact-address');
const row = (address: string) =>
  rows().find((element) => element.dataset['address'] === address)!;

describe('EmailAddressesGroupComponent', () => {
  let scrolledTo: Element[];

  beforeEach(() => {
    scrolledTo = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolledTo.push(this);
    };
  });
  afterEach(() => Reflect.deleteProperty(Element.prototype, 'scrollIntoView'));

  describe('the rows', () => {
    it('lists each address as a button that says whether people find you with it', async () => {
      const { container, workflow } = await setup({
        load: loaded([EMAIL, { medium: 'email', address: 'd@e.f' }, PHONE]),
        findable: found('a@b.c'),
      });

      expect(workflow.load).toHaveBeenCalledExactlyOnceWith(ALICE);
      expect(rows().map(({ localName }) => localName)).toEqual([
        'button',
        'button',
        'button',
      ]);
      expect(row('a@b.c')).toHaveTextContent(
        /^a@b\.c\s*People can find you with it$/,
      );
      expect(row('d@e.f')).toHaveTextContent(/^d@e\.f$/);
      expect(row('4912345')).toHaveTextContent(/^\+4912345$/);
      const { violations } = await axe.run(container, {
        rules: {
          'color-contrast': { enabled: false },
          region: { enabled: false },
        },
      });
      expect(violations.map(({ id }) => id)).toEqual([]);
    });

    it('keeps phone numbers in a group of their own', async () => {
      await setup({ load: loaded([EMAIL, PHONE]) });

      const group = (name: string) =>
        within(screen.getByRole('region', { name }));
      expect(group('Email addresses').getByText('a@b.c')).toBeTruthy();
      expect(group('Phone numbers').getByText('+4912345')).toBeTruthy();
      expect(
        group('Email addresses').getByText('Used to reset your password.'),
      ).toBeTruthy();
      expect(
        group('Phone numbers').getByText(
          'Your server checks each one with a text message.',
        ),
      ).toBeTruthy();
    });

    it('asks for an address while there is none', async () => {
      await setup({ load: loaded([]) });

      expect(screen.getByTestId('email-addresses-empty')).toHaveTextContent(
        'Add one so you can reset your password.',
      );
      expect(screen.queryByText('Used to reset your password.')).toBeNull();
      expect(
        screen.getByRole('button', { name: 'Add email address' }),
      ).toBeTruthy();
      expect(
        screen.getByRole('button', { name: 'Add phone number' }),
      ).toBeTruthy();
    });

    it('a read-only list keeps its buttons only for the switch', async () => {
      await setup({ load: loaded([EMAIL], false) });

      expect(row('a@b.c').localName).toBe('button');
      expect(screen.queryByTestId('email-addresses-add')).toBeNull();
      expect(screen.getByTestId('email-addresses-read-only')).toHaveTextContent(
        'example.org manages the addresses on this account.',
      );
      expect(screen.queryByText('Used to reset your password.')).toBeNull();
    });

    it('a read-only list without an identity server has no buttons', async () => {
      const { container } = await setup({
        load: loaded([EMAIL, PHONE], false),
        choice: NO_SERVER,
      });

      expect(rows().map(({ localName }) => localName)).toEqual(['div', 'div']);
      expect(rows().some((element) => element.querySelector('svg'))).toBe(
        false,
      );
      const identityServer = screen.getByTestId('identity-server-row');
      expect(
        screen
          .queryAllByRole('button')
          .filter((button) => !identityServer.contains(button)),
      ).toEqual([]);
      expect(
        screen.getAllByText(
          'example.org manages the addresses on this account.',
        ),
      ).toHaveLength(2);
      expect(container.querySelectorAll('[trnInsetGroup]')).toHaveLength(2);
    });

    it('read-only and empty shows only the sentence', async () => {
      const { container } = await setup({
        load: loaded([], false),
        choice: NO_SERVER,
      });

      expect(
        screen.getByText('example.org manages the addresses on this account.'),
      ).toBeTruthy();
      expect(container.querySelector('[trnInsetGroup]')).toBeNull();
      expect(
        screen.queryByRole('heading', { name: 'Phone numbers' }),
      ).toBeNull();
    });

    it('says that the list couldn’t be loaded, and Try again reads it again', async () => {
      const { press, workflow } = await setup({ load: UNREACHABLE });
      expect(
        screen.getByText(
          'Trinity Chat couldn’t load your email addresses from example.org.',
        ),
      ).toBeTruthy();

      workflow.load.mockReturnValue(of(loaded([EMAIL])));
      await press(screen.getByRole('button', { name: 'Try again' }));

      expect(workflow.load).toHaveBeenCalledTimes(2);
      expect(row('a@b.c')).toBeTruthy();
    });
  });

  describe('adding', () => {
    it('reads the list again and announces the added address', async () => {
      const { closed, fixture, open, press, toast, workflow } =
        await setupWithFakeDialogs({ load: loaded([]) });
      await press(screen.getByTestId('email-addresses-add'));

      expect(open).toHaveBeenCalledExactlyOnceWith(
        AddEmailDialogComponent,
        expect.objectContaining({
          ariaDescribedBy: 'add-email-body',
          inputs: { accountId: ALICE },
        }),
      );
      const dismissGuard = open.mock.calls[0][1]['dismissGuard'] as (
        dialog: object,
      ) => boolean;
      expect(dismissGuard({ canDismiss: () => false })).toBe(false);

      workflow.load.mockReturnValue(of(loaded([EMAIL])));
      closed.next({ kind: 'added', email: 'a@b.c' });
      await fixture.whenStable();

      expect(row('a@b.c')).toBeTruthy();
      expect(toast.show).toHaveBeenCalledExactlyOnceWith('a@b.c was added.');
      expect(screen.getByRole('status')).toHaveTextContent('a@b.c was added.');
    });

    it('names the added address once even when reading again fails', async () => {
      const { closed, fixture, press, toast, workflow } =
        await setupWithFakeDialogs();
      await press(screen.getByTestId('email-addresses-add'));
      workflow.load.mockReturnValue(of(UNREACHABLE));
      closed.next({ kind: 'added', email: 'new@b.c' });
      await fixture.whenStable();

      workflow.load.mockReturnValue(of(loaded([EMAIL])));
      await press(screen.getByTestId('email-addresses-retry'));

      expect(toast.show).toHaveBeenCalledExactlyOnceWith('new@b.c was added.');
    });

    it('confirms an added address that was already listed', async () => {
      const { closed, press, toast } = await setupWithFakeDialogs();
      await press(screen.getByTestId('email-addresses-add'));

      closed.next({ kind: 'added', email: 'a@b.c' });

      expect(toast.show).toHaveBeenCalledExactlyOnceWith('a@b.c was added.');
    });

    it('does not read again when the dialog was dismissed', async () => {
      const { closed, fixture, press, workflow } = await setupWithFakeDialogs();
      await press(screen.getByTestId('email-addresses-add'));

      closed.next(undefined);
      await fixture.whenStable();

      expect(workflow.load).toHaveBeenCalledOnce();
    });

    it('announces an added number', async () => {
      const { closed, fixture, open, press, toast, workflow } =
        await setupWithFakeDialogs();
      await press(screen.getByTestId('phone-numbers-add'));
      expect(open).toHaveBeenCalledExactlyOnceWith(
        AddPhoneDialogComponent,
        expect.objectContaining({ inputs: { accountId: ALICE } }),
      );

      closed.next({ kind: 'added', number: '+49 12345' });
      await fixture.whenStable();

      expect(toast.show).toHaveBeenCalledExactlyOnceWith(
        '+49 12345 was added.',
      );
      expect(workflow.load).toHaveBeenCalledTimes(2);
    });
  });

  describe('the address sheet', () => {
    it('opens the sheet with its own state', async () => {
      const { open, press, state } = await setupWithFakeDialogs();

      await press(row('a@b.c'));

      expect(open).toHaveBeenCalledExactlyOnceWith(
        AddressSheetComponent,
        expect.objectContaining({ inputs: { address: 'a@b.c' } }),
      );
      const injector = open.mock.calls[0][1]['injector'] as Injector;
      expect(injector.get(ContactAddressesState)).toBe(state);
    });

    it('clears an old error when a sheet opens', async () => {
      const { fixture, press, state } = await setupWithFakeDialogs();
      state.fail('Something went wrong. Try again.');
      await fixture.whenStable();
      const error = screen.getByTestId('email-addresses-error');
      expect(error).toHaveTextContent('Something went wrong. Try again.');
      expect(scrolledTo).toEqual([error]);

      await press(row('a@b.c'));

      expect(screen.queryByTestId('email-addresses-error')).toBeNull();
    });

    describe('in a real dialog', () => {
      afterEach(() => TestBed.inject(TrnSurfaceService).closeAll());

      const dialog = () => screen.queryByRole('dialog');
      const heading = () => screen.getByRole('heading', { level: 1 });

      it('Escape gives focus back to the row', async () => {
        const { fixture, press } = await setup();
        await press(row('a@b.c'));
        expect(dialog()).toHaveAccessibleName('a@b.c');

        fireEvent.keyDown(document.activeElement!, {
          key: 'Escape',
          keyCode: 27,
        });
        await fixture.whenStable();

        expect(dialog()).toBeNull();
        expect(row('a@b.c')).toHaveFocus();
      });

      it('asks before removing after the sheet closed', async () => {
        const { press, workflow } = await setup();
        await press(row('a@b.c'));
        await press(screen.getByTestId('address-remove'));

        expect(screen.getAllByRole('dialog')).toHaveLength(1);
        expect(dialog()).toHaveAccessibleName('Remove a@b.c?');

        await press(screen.getByTestId('alert-cancel'));

        expect(dialog()).toBeNull();
        expect(workflow.remove).not.toHaveBeenCalled();
        expect(row('a@b.c')).toHaveFocus();
      });

      it('focus goes to the heading when the removed row had it', async () => {
        const { press, workflow } = await setup();
        await press(row('a@b.c'));
        await press(screen.getByTestId('address-remove'));

        workflow.load.mockReturnValue(of(loaded([])));
        await press(screen.getByTestId('alert-confirm'));

        expect(workflow.remove).toHaveBeenCalledExactlyOnceWith(ALICE, EMAIL);
        expect(rows()).toEqual([]);
        expect(heading()).toHaveFocus();
      });

      it('closes with the addresses, and focus goes to the heading', async () => {
        const { fixture, page, press } = await setup();
        await press(row('a@b.c'));

        page.showsAddresses.set(false);
        await fixture.whenStable();

        expect(dialog()).toBeNull();
        expect(heading()).toHaveFocus();
      });
    });
  });

  describe('the identity server', () => {
    const value = () => screen.getByTestId('identity-server-value');

    it('says why the choice can’t be read, and Try again reads it again', async () => {
      const { identity, press } = await setup({ choice: UNREACHABLE });
      expect(screen.queryByTestId('identity-server-row')).toBeNull();
      expect(row('a@b.c')).toBeTruthy();
      expect(screen.getByTestId('identity-server-error')).toHaveTextContent(
        'Trinity Chat couldn’t reach example.org. Try again later.',
      );

      identity.choice.mockReturnValue(of({ kind: 'off' }));
      await press(screen.getByTestId('identity-server-retry'));

      expect(identity.choice).toHaveBeenCalledTimes(2);
      expect(value()).toHaveTextContent('Off');
      expect(screen.queryByTestId('identity-server-error')).toBeNull();
    });

    it('lists the addresses while what is findable is still loading', async () => {
      await setup({ findable: NEVER });

      expect(row('a@b.c')).toBeTruthy();
      expect(screen.queryByTestId('identity-server-row')).toBeNull();
    });

    it('reads everything again when the row changed something', async () => {
      const { confirmed, fixture, press, workflow } =
        await setupWithFakeDialogs();
      workflow.load.mockClear();

      await press(screen.getByTestId('identity-server-turn-off'));
      confirmed.next(true);
      await fixture.whenStable();

      expect(workflow.load).toHaveBeenCalledOnce();
    });

    it('asks an identity server that is off nothing', async () => {
      const { identity } = await setup({ choice: { kind: 'off' } });

      expect(identity.findable).not.toHaveBeenCalled();
      expect(value()).toHaveTextContent('Off');
    });

    it('offers Try again when the server can’t be reached', async () => {
      const { identity, press, workflow } = await setup({
        findable: of(UNREACHABLE),
      });
      expect(screen.getByTestId('findable-error')).toHaveTextContent(
        'Trinity Chat couldn’t reach vector.im. Try again later.',
      );

      identity.findable.mockReturnValue(found('a@b.c'));
      await press(screen.getByTestId('findable-retry'));

      expect(workflow.load).toHaveBeenCalledTimes(2);
      expect(row('a@b.c')).toHaveTextContent('People can find you with it');
      expect(screen.queryByTestId('findable-error')).toBeNull();
    });

    it('unpublishes every address first when the server wants its terms accepted', async () => {
      const { confirm, confirmed, identity, open, press } =
        await setupWithFakeDialogs({
          load: loaded([EMAIL, PHONE]),
          findable: of({ kind: 'terms-needed' }),
        });
      expect(screen.queryByTestId('findable-error')).toBeNull();

      await press(screen.getByTestId('identity-server-change'));
      expect(open).toHaveBeenCalledExactlyOnceWith(
        ChangeIdentityServerDialogComponent,
        expect.objectContaining({
          inputs: {
            accountId: ALICE,
            current: SERVER,
            published: ['a@b.c', '4912345'],
          },
        }),
      );

      await press(screen.getByTestId('identity-server-turn-off'));
      expect(confirm).toHaveBeenCalledWith(
        expect.objectContaining({
          message:
            'Trinity Chat will first stop vector.im from finding you by 2 addresses.',
        }),
      );
      confirmed.next(true);
      expect(identity.unpublishAll).toHaveBeenCalledExactlyOnceWith(
        ALICE,
        SERVER,
        ['a@b.c', '4912345'],
      );
    });

    it('can’t be changed while an address is switched', async () => {
      const { fixture, identity, state } = await setup({
        findable: found('a@b.c'),
      });
      identity.unpublish.mockReturnValue(NEVER);

      state.toggle('a@b.c', false, () => true);
      await fixture.whenStable();

      expect(screen.getByTestId('identity-server-change')).toBeDisabled();
      expect(screen.getByTestId('identity-server-turn-off')).toBeDisabled();
    });

    it('keeps an address from being switched while it is turned off', async () => {
      const { confirmed, fixture, identity, press, state } =
        await setupWithFakeDialogs({ findable: found('a@b.c') });
      identity.unpublishAll.mockReturnValue(NEVER);
      await press(screen.getByTestId('identity-server-turn-off'));
      confirmed.next(true);
      await fixture.whenStable();

      state.toggle('a@b.c', false, () => true);

      expect(state.serverBusy()).toBe(true);
      expect(identity.unpublish).not.toHaveBeenCalled();
    });

    it('blocks nothing any more when its row goes while it is turned off', async () => {
      const { confirmed, fixture, identity, press, state, workflow } =
        await setupWithFakeDialogs({ findable: found('a@b.c') });
      identity.unpublishAll.mockReturnValue(NEVER);
      await press(screen.getByTestId('identity-server-turn-off'));
      confirmed.next(true);
      await fixture.whenStable();
      expect(state.serverBusy()).toBe(true);

      workflow.load.mockReturnValue(of(UNREACHABLE));
      state.refresh();
      await fixture.whenStable();

      expect(screen.queryByTestId('identity-server-row')).toBeNull();
      expect(state.serverBusy()).toBe(false);
    });

    it('blocks nothing any more when turning it off was refused', async () => {
      const { confirmed, fixture, identity, press, state } =
        await setupWithFakeDialogs();
      const answer = new Subject();
      identity.turnOff.mockReturnValue(answer);
      await press(screen.getByTestId('identity-server-turn-off'));
      confirmed.next(true);
      await fixture.whenStable();
      expect(state.serverBusy()).toBe(true);

      answer.next({ kind: 'refused', reason: 'failed' });
      await fixture.whenStable();

      expect(state.serverBusy()).toBe(false);
    });
  });
});
