import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import axe from 'axe-core';
import { MockProvider } from 'ng-mocks';
import { Subject, of, type Observable } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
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
  type IdentityServerChoice,
  type IdentityServerRefused,
} from '@trinity/data-access/contact-addresses';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { fireEvent, render, screen } from '@trinity/testing';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { AddEmailDialogComponent } from './add-email-dialog.component';
import { AddPhoneDialogComponent } from './add-phone-dialog.component';
import { ChangeIdentityServerDialogComponent } from './change-identity-server-dialog.component';
import { EmailAddressesGroupComponent } from './email-addresses-group.component';

const ALICE = '@alice:example.org';
const ADDRESS: ContactAddress = { medium: 'email', address: 'a@b.c' };
const loaded = (
  addresses: readonly ContactAddress[],
  canChange = true,
): ContactAddressesLoad => ({ kind: 'loaded', addresses, canChange });

async function setup(
  first: ContactAddressesLoad,
  choice: IdentityServerChoice | IdentityServerRefused = { kind: 'none' },
  findable?: Observable<unknown>,
) {
  const closed = new Subject<unknown>();
  const confirmed = new Subject<boolean>();
  const workflow = {
    load: vi.fn((): Observable<ContactAddressesLoad> => of(first)),
    remove: vi.fn(),
  };
  const identity = {
    choice: vi.fn(() => of(choice)),
    unpublishAll: vi.fn(() => of({ kind: 'unpublished' } as const)),
    turnOff: vi.fn(() => of({ kind: 'saved' } as const)),
    terms: vi.fn(),
    unpublish: vi.fn((): Observable<unknown> =>
      of({ kind: 'unpublished' } as const),
    ),
    findable: vi.fn(
      (): Observable<unknown> =>
        findable ??
        of({ kind: 'loaded', published: new Set(['a@b.c']) } as const),
    ),
  };
  const rendered = await render(EmailAddressesGroupComponent, {
    providers: [
      provideI18nTesting(['common', 'settings']),
      MockProvider(MatrixClientService, {
        activeUserId: signal(ALICE).asReadonly(),
      }),
      { provide: ContactAddressesWorkflow, useValue: workflow },
      { provide: IdentityServerService, useValue: identity },
      MockProvider(TrnSurfaceService, {
        open: vi.fn(() => ({ closed }) as never),
      }),
      MockProvider(TrnAlertService, {
        confirm$: vi.fn(() => confirmed.asObservable()),
      }),
      MockProvider(TrnToastService),
    ],
  });
  return {
    ...rendered,
    workflow,
    identity,
    closed,
    confirmed,
    alert: TestBed.inject(TrnAlertService),
    surfaces: TestBed.inject(TrnSurfaceService),
    toast: TestBed.inject(TrnToastService),
  };
}

async function expectNoAxeViolations(container: Element) {
  const results = await axe.run(container, {
    rules: { 'color-contrast': { enabled: false }, region: { enabled: false } },
  });
  expect(results.violations.map((v) => v.id)).toEqual([]);
}

describe('EmailAddressesGroupComponent', () => {
  it('lists addresses with a named Remove button each', async () => {
    const test = await setup(
      loaded([ADDRESS, { medium: 'msisdn', address: '4912345' }]),
    );

    expect(test.workflow.load).toHaveBeenCalledWith(ALICE);
    expect(screen.getByRole('button', { name: 'Remove a@b.c' })).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Remove +4912345' }),
    ).toBeTruthy();
    await expectNoAxeViolations(test.container);
  });

  it('shows the empty line for an empty list', async () => {
    await setup(loaded([]));

    expect(
      screen.getByText(
        'No email address yet. Add one so you can reset your password.',
      ),
    ).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Add email address' }),
    ).toBeTruthy();
  });

  it('read-only server hides Add and Remove and shows readOnlyLine', async () => {
    const test = await setup(loaded([ADDRESS], false));

    expect(screen.queryByRole('button', { name: /^(Remove|Add)/ })).toBeNull();
    expect(screen.getByTestId('identity-server-row')).toBeTruthy();
    expect(screen.getByText('a@b.c')).toBeTruthy();
    expect(
      screen.getByText('example.org manages the addresses on this account.'),
    ).toBeTruthy();
    await expectNoAxeViolations(test.container);
  });

  it('failed load shows loadFailed and Try again reloads', async () => {
    const test = await setup({ kind: 'refused', reason: 'unreachable' });

    expect(
      screen.getByText(
        'Trinity Chat couldn’t load your email addresses from example.org.',
      ),
    ).toBeTruthy();

    test.workflow.load.mockReturnValue(of(loaded([ADDRESS])));
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByRole('button', { name: 'Remove a@b.c' });

    expect(test.workflow.load).toHaveBeenCalledTimes(2);
  });

  it('a closed add dialog with added reloads and announces added', async () => {
    const test = await setup(loaded([]));
    fireEvent.click(screen.getByRole('button', { name: 'Add email address' }));

    const options = vi.mocked(test.surfaces.open).mock.calls[0][1]!;
    expect(test.surfaces.open).toHaveBeenCalledWith(
      AddEmailDialogComponent,
      expect.objectContaining({
        ariaDescribedBy: 'add-email-body',
        inputs: { accountId: ALICE },
      }),
    );
    expect(options.dismissGuard?.({ canDismiss: () => false } as never)).toBe(
      false,
    );

    test.workflow.load.mockReturnValue(of(loaded([ADDRESS])));
    test.closed.next({ kind: 'added', email: 'a@b.c' });
    await test.fixture.whenStable();

    expect(test.workflow.load).toHaveBeenCalledTimes(2);
    expect(test.toast.show).toHaveBeenCalledWith('a@b.c was added.');
    expect(screen.getByRole('status').textContent).toContain(
      'a@b.c was added.',
    );
  });

  it('names the added address once even when the reload fails', async () => {
    const test = await setup(loaded([ADDRESS]));
    fireEvent.click(screen.getByRole('button', { name: 'Add email address' }));
    test.workflow.load.mockReturnValue(
      of({ kind: 'refused', reason: 'unreachable' } as const),
    );
    test.closed.next({ kind: 'added', email: 'new@b.c' });
    await test.fixture.whenStable();

    test.workflow.load.mockReturnValue(of(loaded([ADDRESS])));
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByRole('button', { name: 'Remove a@b.c' });

    expect(test.toast.show).toHaveBeenCalledTimes(1);
    expect(test.toast.show).toHaveBeenCalledWith('new@b.c was added.');
  });

  it('confirms an added address that was already listed', async () => {
    const test = await setup(loaded([ADDRESS]));
    fireEvent.click(screen.getByRole('button', { name: 'Add email address' }));
    test.closed.next({ kind: 'added', email: 'a@b.c' });
    await test.fixture.whenStable();

    expect(test.toast.show).toHaveBeenCalledWith('a@b.c was added.');
  });

  it('does not reload when the add dialog was dismissed', async () => {
    const test = await setup(loaded([]));
    fireEvent.click(screen.getByRole('button', { name: 'Add email address' }));
    test.closed.next(undefined);
    await test.fixture.whenStable();

    expect(test.workflow.load).toHaveBeenCalledTimes(1);
  });

  it('says why the choice cannot be read and Try again reloads it', async () => {
    const test = await setup(loaded([ADDRESS]), {
      kind: 'refused',
      reason: 'unreachable',
    });

    expect(screen.queryByTestId('identity-server-row')).toBeNull();
    expect(screen.getByRole('button', { name: 'Remove a@b.c' })).toBeTruthy();
    expect(screen.getByTestId('identity-server-error').textContent).toContain(
      'Trinity Chat couldn’t reach example.org. Try again later.',
    );

    test.identity.choice.mockReturnValue(of({ kind: 'off' }));
    fireEvent.click(screen.getByTestId('identity-server-retry'));
    await test.fixture.whenStable();
    test.fixture.detectChanges();

    expect(test.identity.choice).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('identity-server-value').textContent).toBe('Off');
    expect(screen.queryByTestId('identity-server-error')).toBeNull();
  });

  it('lists the addresses while what is findable is still loading', async () => {
    await setup(
      loaded([ADDRESS]),
      { kind: 'set', url: 'https://vector.im', source: 'account' },
      new Subject<never>(),
    );

    expect(screen.getByRole('button', { name: 'Remove a@b.c' })).toBeTruthy();
    expect(screen.queryByTestId('identity-server-row')).toBeNull();
  });

  it('reloads the list and what is findable when the row changed', async () => {
    const test = await setup(loaded([ADDRESS]), {
      kind: 'set',
      url: 'https://vector.im',
      source: 'account',
    });
    test.workflow.load.mockClear();
    fireEvent.click(screen.getByTestId('identity-server-turn-off'));
    test.confirmed.next(true);
    await test.fixture.whenStable();

    expect(test.workflow.load).toHaveBeenCalledTimes(1);
  });

  it('shows the row for an off server without asking what is findable', async () => {
    const test = await setup(loaded([ADDRESS]), { kind: 'off' });

    expect(test.identity.findable).not.toHaveBeenCalled();
    expect(screen.getByTestId('identity-server-value').textContent).toBe('Off');
  });
});

describe('EmailAddressesGroupComponent findable switches', () => {
  const ACCOUNT: IdentityServerChoice = {
    kind: 'set',
    url: 'https://vector.im',
    source: 'account',
  };
  const found = (...emails: string[]) =>
    of({ kind: 'loaded', published: new Set(emails) } as const);
  const toggle = (index = 0) =>
    screen
      .getByTestId(`findable-${index}`)
      .querySelector<HTMLInputElement>('input')!;

  async function ready(
    findable: Observable<unknown> = found(),
    choice: IdentityServerChoice = ACCOUNT,
  ) {
    const test = await setup(loaded([ADDRESS]), choice, findable);
    await test.fixture.whenStable();
    test.fixture.detectChanges();
    return test;
  }
  const settle = async (test: Awaited<ReturnType<typeof ready>>) => {
    await test.fixture.whenStable();
    test.fixture.detectChanges();
  };

  it('shows each switch from what the server finds, named by its email', async () => {
    await ready(found('a@b.c'));

    expect(toggle().checked).toBe(true);
    expect(toggle().getAttribute('aria-label')).toBe(
      'Findable: let people find you by a@b.c',
    );
    expect(screen.getByText('Findable')).toBeTruthy();
  });

  it('shows the failure line and disables the switches when findable is refused', async () => {
    await ready(of({ kind: 'refused', reason: 'unreachable' } as const));

    expect(toggle().checked).toBe(false);
    expect(toggle().disabled).toBe(true);
    expect(screen.getByTestId('findable-error').textContent).toContain(
      'Trinity Chat couldn’t reach vector.im. Try again later.',
    );
  });

  describe('when the server needs the terms signed', () => {
    const TERMS = of({ kind: 'terms-needed' } as const);
    const EMAILS = loaded([
      ADDRESS,
      { medium: 'email', address: 'd@e.f' },
      { medium: 'msisdn', address: '31600000000' },
    ]);
    const readyWithTerms = async () => {
      const test = await setup(EMAILS, ACCOUNT, TERMS);
      await settle(test);
      return test;
    };

    it('shows enabled switches that are off', async () => {
      await readyWithTerms();

      expect(toggle().checked).toBe(false);
      expect(toggle().disabled).toBe(false);
      expect(screen.queryByTestId('findable-error')).toBeNull();
    });

    it('unpublishes every address before turning off', async () => {
      const test = await readyWithTerms();
      fireEvent.click(screen.getByTestId('identity-server-turn-off'));

      expect(test.alert.confirm$).toHaveBeenCalledWith(
        expect.objectContaining({
          message:
            'Trinity Chat will first stop vector.im from finding you by 3 addresses.',
        }),
      );
      test.confirmed.next(true);

      expect(test.identity.unpublishAll).toHaveBeenCalledWith(
        ALICE,
        'https://vector.im',
        ['a@b.c', 'd@e.f', '31600000000'],
      );
    });

    it('offers every address to unpublish before changing', async () => {
      const test = await readyWithTerms();
      fireEvent.click(screen.getByTestId('identity-server-change'));

      expect(test.surfaces.open).toHaveBeenCalledWith(
        ChangeIdentityServerDialogComponent,
        expect.objectContaining({
          inputs: {
            accountId: ALICE,
            current: 'https://vector.im',
            published: ['a@b.c', 'd@e.f', '31600000000'],
          },
        }),
      );
    });
  });

  it.each([{ kind: 'off' }, { kind: 'none' }] as const)(
    'renders no switches for %j',
    async (choice) => {
      await ready(found(), choice);

      expect(screen.queryByTestId('findable-0')).toBeNull();
    },
  );

  it('keeps a busy switch focusable and ignores a second toggle while a request is in flight', async () => {
    const test = await ready(found('a@b.c'));
    test.identity.unpublish.mockReturnValue(new Subject<unknown>());

    fireEvent.click(toggle());
    test.fixture.detectChanges();
    expect(toggle().disabled).toBe(false);
    expect(toggle().getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(toggle());

    expect(test.identity.unpublish).toHaveBeenCalledTimes(1);
    expect(test.identity.terms).not.toHaveBeenCalled();
  });

  it('disables the identity server row while a toggle is in flight', async () => {
    const test = await ready(found('a@b.c'));
    test.identity.unpublish.mockReturnValue(new Subject<unknown>());

    fireEvent.click(toggle());
    test.fixture.detectChanges();

    for (const id of ['identity-server-change', 'identity-server-turn-off']) {
      expect((screen.getByTestId(id) as HTMLButtonElement).disabled).toBe(true);
    }
  });

  it('declines toggles while the row is turning the server off', async () => {
    const test = await ready(found('a@b.c'));
    test.identity.unpublishAll.mockReturnValue(new Subject<never>() as never);

    fireEvent.click(screen.getByTestId('identity-server-turn-off'));
    test.confirmed.next(true);
    test.fixture.detectChanges();
    await test.fixture.whenStable();
    test.fixture.detectChanges();
    expect(toggle().getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(toggle());

    expect(test.identity.unpublish).not.toHaveBeenCalled();
  });

  it('offers Try again after a failed read, which reloads', async () => {
    const test = await ready(
      of({ kind: 'refused', reason: 'unreachable' } as const),
    );

    test.identity.findable.mockReturnValue(found('a@b.c'));
    fireEvent.click(screen.getByTestId('findable-retry'));
    await settle(test);

    expect(test.workflow.load).toHaveBeenCalledTimes(2);
    expect(toggle().checked).toBe(true);
    expect(screen.queryByTestId('findable-error')).toBeNull();
  });

  it('gives a phone number its own switch', async () => {
    const test = await setup(
      loaded([ADDRESS, { medium: 'msisdn', address: '4912345' }]),
      ACCOUNT,
    );
    await settle(test);

    expect(screen.getByTestId('findable-0')).toBeTruthy();
    expect(screen.getByTestId('findable-phone-0')).toBeTruthy();
  });
});

describe('EmailAddressesGroupComponent phone numbers', () => {
  it('lists phone numbers in their own group, apart from the emails', async () => {
    await setup(loaded([ADDRESS, { medium: 'msisdn', address: '4912345' }]));

    expect(screen.getByRole('heading', { name: 'Phone numbers' })).toBeTruthy();
    expect(screen.queryByTestId('phone-numbers-empty')).toBeNull();
    expect(screen.queryByTestId('email-addresses-empty')).toBeNull();
  });

  it('opens the add dialog and announces the added number', async () => {
    const test = await setup(loaded([]));

    fireEvent.click(screen.getByRole('button', { name: 'Add phone number' }));
    expect(test.surfaces.open).toHaveBeenCalledWith(
      AddPhoneDialogComponent,
      expect.objectContaining({ inputs: { accountId: ALICE } }),
    );
    test.closed.next({ kind: 'added', number: '+49 12345' });
    await test.fixture.whenStable();

    expect(test.toast.show).toHaveBeenCalledWith('+49 12345 was added.');
    expect(test.workflow.load).toHaveBeenCalledTimes(2);
  });

  it('hides the group when the server allows no changes and has no number', async () => {
    await setup(loaded([ADDRESS], false));

    expect(screen.queryByRole('heading', { name: 'Phone numbers' })).toBeNull();
  });

  it('still lists existing numbers, read-only, when the server allows no changes', async () => {
    await setup(loaded([{ medium: 'msisdn', address: '4912345' }], false));

    expect(screen.getByText('+4912345')).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: 'Add phone number' }),
    ).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Remove +4912345' }),
    ).toBeNull();
  });
});
