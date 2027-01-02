import { TestBed } from '@angular/core/testing';
import {
  TrnDialogRef,
  TrnSurfaceService,
  TrnToastService,
} from '@trinity/components/overlay';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { fireEvent, render, screen } from '@trinity/testing';
import axe from 'axe-core';
import { MockProvider } from 'ng-mocks';
import { NEVER, Subject, of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { ShownAccount } from '../../shared/shown-account';
import { ContactAddressesState } from '../email-addresses/contact-addresses-state';
import {
  ALICE,
  CHOSEN,
  EMAIL,
  PHONE,
  SERVER,
  fakeAddressServers,
  found,
  loaded,
  type AccountAddresses,
} from '../email-addresses/contact-addresses.testing';
import { AddressSheetComponent } from './address-sheet.component';

/** The sheet as the group opens it: once the addresses and the identity server are read. */
async function setup(
  addresses: AccountAddresses = {},
  address = EMAIL.address,
) {
  const servers = fakeAddressServers(addresses);
  const close = vi.fn();
  const published = new Subject<unknown>();
  const view = await render(AddressSheetComponent, {
    inputs: { address },
    providers: [
      provideI18nTesting(['common', 'settings']),
      ...servers.providers,
      ContactAddressesState,
      ShownAccount,
      MockProvider(TrnDialogRef, { close, titleId: 'title' }),
      MockProvider(TrnSurfaceService, {
        open: vi.fn(() => ({ closed: published, close: vi.fn() }) as never),
      }),
      MockProvider(TrnToastService),
    ],
    configureTestBed: (testBed) => {
      testBed.inject(ContactAddressesState);
      testBed.tick();
    },
  });
  return {
    ...view,
    ...servers,
    close,
    published,
    state: TestBed.inject(ContactAddressesState),
    async press(control: HTMLElement) {
      control.focus();
      fireEvent.click(control);
      await view.fixture.whenStable();
    },
  };
}

const findable = () => screen.getByRole<HTMLInputElement>('switch');
const remove = () => screen.getByTestId('address-remove');

describe('AddressSheetComponent', () => {
  it.each([
    ['set', CHOSEN, true, { switch: true, remove: true }],
    ['set', CHOSEN, false, { switch: true, remove: false }],
    ['off', { kind: 'off' }, true, { switch: false, remove: true }],
    ['off', { kind: 'off' }, false, { switch: false, remove: false }],
    ['none', { kind: 'none' }, true, { switch: false, remove: true }],
    ['none', { kind: 'none' }, false, { switch: false, remove: false }],
    [
      'not read',
      { kind: 'refused', reason: 'unreachable' },
      true,
      { switch: false, remove: true },
    ],
    [
      'not read',
      { kind: 'refused', reason: 'unreachable' },
      false,
      { switch: false, remove: false },
    ],
  ] as const)(
    'identity server %s (%j), changes allowed: %s, shows %j',
    async (_what, choice, canChange, rows) => {
      await setup({ load: loaded([EMAIL], canChange), choice });

      expect(screen.getByRole('heading', { name: 'a@b.c' })).toBeTruthy();
      expect(screen.queryByTestId('findable') !== null).toBe(rows.switch);
      expect(screen.queryByTestId('address-remove') !== null).toBe(rows.remove);
    },
  );

  it('closes with remove', async () => {
    const { close, press, workflow } = await setup();

    await press(remove());

    expect(close).toHaveBeenCalledExactlyOnceWith('remove');
    expect(workflow.remove).not.toHaveBeenCalled();
  });

  it('closes when the address leaves the list', async () => {
    const { close, fixture, state, workflow } = await setup();
    expect(close).not.toHaveBeenCalled();

    workflow.load.mockReturnValue(of(loaded([PHONE])));
    state.refresh();
    await fixture.whenStable();

    expect(close).toHaveBeenCalledExactlyOnceWith(null);
    expect(screen.getByRole('heading', { name: 'a@b.c' })).toBeTruthy();
  });

  it('shows the switch as the server lists it and keeps the sheet open', async () => {
    const { close, fixture, identity, press, published } = await setup();
    expect(findable()).not.toBeChecked();

    await press(findable());
    expect(findable()).not.toBeChecked();

    identity.findable.mockReturnValue(found('a@b.c'));
    published.next({ kind: 'published' });
    await fixture.whenStable();

    expect(findable()).toBeChecked();
    expect(close).not.toHaveBeenCalled();
  });

  it('neither row acts while the address is busy, and both keep focus', async () => {
    const { close, identity, press } = await setup({
      findable: found('a@b.c'),
    });
    identity.unpublish.mockReturnValue(NEVER);

    await press(findable());
    expect(findable()).toHaveFocus();
    expect(findable()).toHaveAttribute('aria-disabled', 'true');
    await press(findable());
    await press(remove());

    expect(remove()).toHaveFocus();
    expect(remove()).toHaveAttribute('aria-disabled', 'true');
    expect(identity.unpublish).toHaveBeenCalledExactlyOnceWith(
      ALICE,
      SERVER,
      'a@b.c',
    );
    expect(close).not.toHaveBeenCalled();
  });

  it('neither row acts while the identity server is turned off, and both keep focus', async () => {
    const { close, fixture, identity, press, state } = await setup({
      findable: found('a@b.c'),
    });
    state.serverBusy.set(true);
    await fixture.whenStable();

    for (const control of [findable(), remove()]) {
      await press(control);
      expect(control).toHaveFocus();
      expect(control).toHaveAttribute('aria-disabled', 'true');
    }

    expect(identity.unpublish).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
  });

  it('stops switching on once it is gone', async () => {
    const { fixture, identity, press } = await setup();
    const terms = new Subject();
    identity.terms.mockReturnValue(terms);
    await press(findable());

    fixture.destroy();
    terms.next({ kind: 'accepted' });

    expect(TestBed.inject(TrnSurfaceService).open).not.toHaveBeenCalled();
  });

  it('shows and announces a refusal', async () => {
    const { identity, press } = await setup({ findable: found('a@b.c') });
    identity.unpublish.mockReturnValue(
      of({ kind: 'refused', reason: 'failed' }),
    );

    await press(findable());

    expect(screen.getByTestId('address-error')).toHaveTextContent(
      'Something went wrong. Try again.',
    );
    expect(screen.getByRole('status')).toHaveTextContent(
      'Something went wrong. Try again.',
    );
  });

  it('announces success', async () => {
    const { identity, press } = await setup({ findable: found('a@b.c') });
    identity.findable.mockReturnValue(found());

    await press(findable());

    expect(screen.getByRole('status')).toHaveTextContent(
      'People can no longer find you by a@b.c.',
    );
    expect(screen.queryByTestId('address-error')).toBeNull();
  });

  it('disables the switch and says why when the server can’t be reached', async () => {
    await setup({ findable: of({ kind: 'refused', reason: 'unreachable' }) });

    expect(findable()).toBeDisabled();
    expect(findable()).not.toBeChecked();
    expect(
      screen.getByText(
        'Trinity Chat couldn’t reach vector.im. Try again later.',
      ),
    ).toBeInTheDocument();
  });

  it('says only once that the server can’t be reached when switching off fails on it', async () => {
    const { identity, press } = await setup({ findable: found('a@b.c') });
    const unreachable = of({ kind: 'refused', reason: 'unreachable' });
    identity.unpublish.mockReturnValue(unreachable);
    identity.findable.mockReturnValue(unreachable);

    await press(findable());

    const message = 'Trinity Chat couldn’t reach vector.im. Try again later.';
    expect(screen.getByTestId('address-server-unreachable')).toHaveTextContent(
      message,
    );
    expect(screen.queryByTestId('address-error')).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent(message);
  });

  it('leaves the switch usable while the server wants its terms accepted', async () => {
    await setup({ findable: of({ kind: 'terms-needed' }) });

    expect(findable()).toBeEnabled();
    expect(findable()).not.toBeChecked();
  });

  it.each([
    [
      'an email address',
      EMAIL,
      'a@b.c',
      'People who know this address can find you on Matrix',
    ],
    [
      'a phone number',
      PHONE,
      '+4912345',
      'People who know this number can find you on Matrix',
    ],
  ])(
    'names the switch and describes it for %s',
    async (_what, { address }, title, description) => {
      await setup({ load: loaded([EMAIL, PHONE]) }, address);

      expect(screen.getByRole('heading', { name: title })).toBeTruthy();
      expect(findable()).toHaveAccessibleName('Let people find me');
      expect(findable()).toHaveAccessibleDescription(description);
    },
  );

  it('has no axe violations', async () => {
    const { container } = await setup();

    const { violations } = await axe.run(container, {
      rules: {
        'color-contrast': { enabled: false },
        region: { enabled: false },
      },
    });

    expect(violations.map(({ id }) => id)).toEqual([]);
  });
});
