import { signal } from '@angular/core';
import axe from 'axe-core';
import { MockProvider } from 'ng-mocks';
import { NEVER, Subject, of, type Observable } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { TrnAlertService, TrnDialogRef } from '@trinity/components/overlay';
import { IdentityServerService } from '@trinity/data-access/contact-addresses';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { fireEvent, render, screen } from '@trinity/testing';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { IdentityServerSheetComponent } from './identity-server-sheet.component';

const ALICE = '@alice:example.org';

async function setup(
  published: readonly string[] = [],
  current = 'https://vector.im',
  suggested = '',
) {
  const confirmed = new Subject<boolean>();
  const calls: string[] = [];
  const identity = {
    check: vi.fn((url: string): Observable<unknown> => {
      calls.push('check');
      return of({ kind: 'ok', url: url.trim() });
    }),
    unpublishAll: vi.fn((): Observable<unknown> => {
      calls.push('unpublishAll');
      return of({ kind: 'unpublished' });
    }),
    use: vi.fn((): Observable<unknown> => {
      calls.push('use');
      return of({ kind: 'saved', url: 'https://new.example' });
    }),
  };
  const close = vi.fn();
  const confirm$ = vi.fn((_options: { closeWhen?: Observable<unknown> }) =>
    confirmed.asObservable(),
  );
  const rendered = await render(IdentityServerSheetComponent, {
    inputs: { accountId: ALICE, current, published, suggested },
    providers: [
      provideI18nTesting(['common', 'settings']),
      { provide: IdentityServerService, useValue: identity },
      { provide: TrnAlertService, useValue: { confirm$ } },
      { provide: TrnDialogRef, useValue: { close, titleId: 't' } },
      MockProvider(MatrixClientService, {
        activeUserId: signal(ALICE).asReadonly(),
      }),
    ],
  });
  return { ...rendered, identity, calls, close, confirm$, confirmed };
}

async function save(test: Awaited<ReturnType<typeof setup>>, value: string) {
  fireEvent.input(screen.getByTestId('identity-server-url-input'), {
    target: { value },
  });
  fireEvent.click(screen.getByTestId('identity-server-save'));
  await test.fixture.whenStable();
  test.fixture.detectChanges();
}

const field = () =>
  screen.getByRole<HTMLInputElement>('textbox', {
    name: 'Identity server address',
  });
const turnOff = () => screen.queryByRole('button', { name: 'Turn off' });

describe('IdentityServerSheetComponent', () => {
  it('starts with the server in use', async () => {
    const test = await setup();

    expect(
      screen.getByRole('heading', { name: 'Identity server' }),
    ).toBeTruthy();
    expect(
      screen.getByText(
        'Lets people who know your email address or phone number find you on Matrix.',
      ),
    ).toBeTruthy();
    expect(field()).toHaveValue('https://vector.im');
    expect(field()).toHaveAttribute('data-autofocus');
    const { violations } = await axe.run(test.container, {
      rules: {
        'color-contrast': { enabled: false },
        region: { enabled: false },
      },
    });
    expect(violations.map(({ id }) => id)).toEqual([]);
  });

  it('fills in a suggested server and contacts nobody until it is used', async () => {
    const test = await setup([], '', 'https://vector.im');

    expect(field()).toHaveValue('https://vector.im');
    expect(test.calls).toEqual([]);
  });

  it('saves a suggested server as the person’s choice', async () => {
    const test = await setup([], '', 'https://vector.im');
    fireEvent.click(screen.getByTestId('identity-server-save'));

    expect(test.identity.use).toHaveBeenCalledExactlyOnceWith(
      ALICE,
      'https://vector.im',
    );
    expect(test.identity.unpublishAll).not.toHaveBeenCalled();
    expect(test.close).toHaveBeenCalledExactlyOnceWith({ kind: 'changed' });
  });

  it.each([
    ['the server in use', 'https://vector.im', ''],
    ['a suggested server', '', 'https://vector.im'],
  ])('closes with turn-off for %s', async (_what, current, suggested) => {
    const test = await setup([], current, suggested);
    fireEvent.click(turnOff()!);

    expect(test.close).toHaveBeenCalledExactlyOnceWith({ kind: 'turn-off' });
    expect(test.calls).toEqual([]);
  });

  it('has no Turn off without a server', async () => {
    await setup([], '');

    expect(field()).toHaveValue('');
    expect(turnOff()).toBeNull();
  });

  it('turn off does nothing while it works', async () => {
    const test = await setup();
    test.identity.check.mockReturnValue(NEVER);
    expect(test.fixture.componentInstance.canDismiss()).toBe(true);
    await save(test, 'https://new.example');

    fireEvent.click(turnOff()!);

    expect(turnOff()).toHaveAttribute('aria-disabled', 'true');
    expect(test.fixture.componentInstance.canDismiss()).toBe(false);
    expect(screen.queryByTestId('dialog-close')).toBeNull();
    expect(test.close).not.toHaveBeenCalled();
  });

  it('links an error to the field until something is typed', async () => {
    const test = await setup();
    await save(test, 'http://new.example');

    expect(field()).toHaveFocus();
    expect(field()).toBeInvalid();
    expect(field()).toHaveAccessibleDescription(
      'Use an address that starts with https://.',
    );

    fireEvent.input(field(), { target: { value: 'https://new.example' } });
    test.fixture.detectChanges();

    expect(screen.queryByTestId('identity-server-sheet-error')).toBeNull();
    expect(field()).toBeValid();
  });

  it('takes its question with it', async () => {
    const test = await setup(['a@b.c']);
    await save(test, 'https://new.example');
    const withdrawn = vi.fn();
    test.confirm$.mock.calls[0][0].closeWhen?.subscribe(withdrawn);

    test.fixture.destroy();

    expect(withdrawn).toHaveBeenCalledOnce();
  });

  it('rejects an http address without calling use', async () => {
    const test = await setup();
    await save(test, 'http://new.example');

    expect(
      screen.getByTestId('identity-server-sheet-error').textContent,
    ).toContain('Use an address that starts with https://.');
    expect(test.identity.use).not.toHaveBeenCalled();
  });

  it('shows the not-identity-server copy', async () => {
    const test = await setup();
    test.identity.use.mockReturnValue(
      of({ kind: 'refused', reason: 'not-identity-server' }),
    );
    await save(test, 'https://new.example');

    expect(
      screen.getByTestId('identity-server-sheet-error').textContent,
    ).toContain(
      'Trinity Chat couldn’t find an identity server at that address.',
    );
    expect(test.close).not.toHaveBeenCalled();
  });

  it('closes as changed on success', async () => {
    const test = await setup();
    await save(test, ' https://new.example ');

    expect(test.identity.use).toHaveBeenCalledWith(
      ALICE,
      'https://new.example',
    );
    expect(test.close).toHaveBeenCalledWith({ kind: 'changed' });
  });

  it('confirms with the count, then unpublishes from the old server before use', async () => {
    const test = await setup(['a@b.c']);
    await save(test, 'https://new.example');

    expect(test.confirm$).toHaveBeenCalledWith(
      expect.objectContaining({
        header: 'Change identity server?',
        message:
          'Trinity Chat will first stop vector.im from finding you by 1 address.',
      }),
    );
    expect(test.identity.use).not.toHaveBeenCalled();
    test.confirmed.next(true);

    expect(test.identity.unpublishAll).toHaveBeenCalledWith(
      ALICE,
      'https://vector.im',
      ['a@b.c'],
    );
    expect(test.calls).toEqual(['check', 'unpublishAll', 'use']);
  });

  it('checks the new server before confirming or unpublishing', async () => {
    const test = await setup(['a@b.c']);
    test.identity.check.mockReturnValue(
      of({ kind: 'refused', reason: 'unreachable' }),
    );
    await save(test, 'https://new.example');

    expect(test.confirm$).not.toHaveBeenCalled();
    expect(test.identity.unpublishAll).not.toHaveBeenCalled();
    expect(test.identity.use).not.toHaveBeenCalled();
    expect(
      screen.getByTestId('identity-server-sheet-error').textContent,
    ).toContain('Trinity Chat couldn’t reach new.example. Try again later.');
  });

  it('never unpublishes for a url that is not an identity server', async () => {
    const test = await setup(['a@b.c']);
    test.identity.check.mockReturnValue(
      of({ kind: 'refused', reason: 'not-identity-server' }),
    );
    await save(test, 'https://new.example');

    expect(test.identity.unpublishAll).not.toHaveBeenCalled();
    expect(
      screen.getByTestId('identity-server-sheet-error').textContent,
    ).toContain('find an identity server');
  });

  it('shows the https copy for a value that is not a url, with no native bubble', async () => {
    const test = await setup();
    await save(test, 'not a url');

    expect(test.identity.check).not.toHaveBeenCalled();
    expect(
      screen.getByTestId('identity-server-sheet-error').textContent,
    ).toContain('starts with https://');
  });

  it('does nothing when the confirm is cancelled', async () => {
    const test = await setup(['a@b.c']);
    await save(test, 'https://new.example');
    test.confirmed.next(false);

    expect(test.identity.unpublishAll).not.toHaveBeenCalled();
    expect(test.close).not.toHaveBeenCalled();
  });

  it('names the old server and closes as partial when unpublishing is refused and Change anyway is cancelled', async () => {
    const test = await setup(['a@b.c']);
    test.identity.unpublishAll.mockReturnValue(
      of({ kind: 'refused', reason: 'unreachable' }),
    );
    await save(test, 'https://new.example');
    test.confirmed.next(true);

    expect(test.confirm$).toHaveBeenLastCalledWith(
      expect.objectContaining({
        header: 'Change anyway?',
        message:
          'vector.im may still let people find you by your email addresses and phone numbers.',
        confirmText: 'Change anyway',
        cancelText: 'Cancel',
      }),
    );
    test.confirmed.next(false);

    expect(test.identity.use).not.toHaveBeenCalled();
    expect(test.close).toHaveBeenCalledWith({
      kind: 'partial',
      message: 'Trinity Chat couldn’t reach vector.im. Try again later.',
    });
  });

  it('changes anyway when that is confirmed after a refused unpublish', async () => {
    const test = await setup(['a@b.c']);
    test.identity.unpublishAll.mockReturnValue(
      of({ kind: 'refused', reason: 'unreachable' }),
    );
    await save(test, 'https://new.example');
    test.confirmed.next(true);
    test.confirmed.next(true);

    expect(test.identity.use).toHaveBeenCalledWith(
      ALICE,
      'https://new.example',
    );
    expect(test.close).toHaveBeenCalledWith({ kind: 'changed' });
  });

  it('closes without unpublishing when the address is the current server', async () => {
    const test = await setup(['a@b.c']);
    await save(test, ' https://vector.im/ ');

    expect(test.close).toHaveBeenCalledWith();
    expect(test.identity.check).not.toHaveBeenCalled();
    expect(test.confirm$).not.toHaveBeenCalled();
    expect(test.identity.unpublishAll).not.toHaveBeenCalled();
    expect(test.identity.use).not.toHaveBeenCalled();
  });

  it('saves the same address when no server was chosen before', async () => {
    const test = await setup([], '');
    await save(test, 'https://vector.im');

    expect(test.identity.use).toHaveBeenCalled();
    expect(test.identity.unpublishAll).not.toHaveBeenCalled();
    expect(test.close).toHaveBeenCalledWith({ kind: 'changed' });
  });

  it('names the new server when use is unreachable after unpublishing', async () => {
    const test = await setup(['a@b.c']);
    test.identity.use.mockReturnValue(
      of({ kind: 'refused', reason: 'unreachable' }),
    );
    await save(test, 'https://new.example');
    test.confirmed.next(true);

    expect(test.close).toHaveBeenCalledWith({
      kind: 'partial',
      message: 'Trinity Chat couldn’t reach new.example. Try again later.',
    });
  });

  it('says the homeserver could not save when use fails otherwise', async () => {
    const test = await setup();
    test.identity.use.mockReturnValue(
      of({ kind: 'refused', reason: 'failed' }),
    );
    await save(test, 'https://new.example');

    expect(
      screen.getByTestId('identity-server-sheet-error').textContent,
    ).toContain(
      'Trinity Chat couldn’t save that change on example.org. Try again.',
    );
  });
});
