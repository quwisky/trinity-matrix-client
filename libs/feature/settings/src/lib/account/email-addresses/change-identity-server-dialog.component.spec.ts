import { Subject, of, type Observable } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { TrnAlertService, TrnDialogRef } from '@trinity/components/overlay';
import { IdentityServerService } from '@trinity/data-access/contact-addresses';
import { fireEvent, render, screen } from '@trinity/testing';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { ChangeIdentityServerDialogComponent } from './change-identity-server-dialog.component';

const ALICE = '@alice:example.org';

async function setup(
  published: readonly string[] = [],
  current = 'https://vector.im',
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
  const confirm$ = vi.fn(() => confirmed.asObservable());
  const rendered = await render(ChangeIdentityServerDialogComponent, {
    inputs: { accountId: ALICE, current, published },
    providers: [
      provideI18nTesting(['common', 'settings']),
      { provide: IdentityServerService, useValue: identity },
      { provide: TrnAlertService, useValue: { confirm$ } },
      { provide: TrnDialogRef, useValue: { close, titleId: 't' } },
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

describe('ChangeIdentityServerDialogComponent', () => {
  it('rejects an http address without calling use', async () => {
    const test = await setup();
    await save(test, 'http://new.example');

    expect(screen.getByTestId('identity-server-error').textContent).toContain(
      'Use an address that starts with https://.',
    );
    expect(test.identity.use).not.toHaveBeenCalled();
  });

  it('shows the not-identity-server copy', async () => {
    const test = await setup();
    test.identity.use.mockReturnValue(
      of({ kind: 'refused', reason: 'not-identity-server' }),
    );
    await save(test, 'https://new.example');

    expect(screen.getByTestId('identity-server-error').textContent).toContain(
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
    expect(screen.getByTestId('identity-server-error').textContent).toContain(
      'Trinity Chat couldn’t reach new.example. Try again later.',
    );
  });

  it('never unpublishes for a url that is not an identity server', async () => {
    const test = await setup(['a@b.c']);
    test.identity.check.mockReturnValue(
      of({ kind: 'refused', reason: 'not-identity-server' }),
    );
    await save(test, 'https://new.example');

    expect(test.identity.unpublishAll).not.toHaveBeenCalled();
    expect(screen.getByTestId('identity-server-error').textContent).toContain(
      'find an identity server',
    );
  });

  it('shows the https copy for a value that is not a url, with no native bubble', async () => {
    const test = await setup();
    await save(test, 'not a url');

    expect(test.identity.check).not.toHaveBeenCalled();
    expect(screen.getByTestId('identity-server-error').textContent).toContain(
      'starts with https://',
    );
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

    expect(test.confirm$).toHaveBeenLastCalledWith({
      header: 'Change anyway?',
      message:
        'vector.im may still let people find you by your email addresses and phone numbers.',
      confirmText: 'Change anyway',
      cancelText: 'Cancel',
    });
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

    expect(screen.getByTestId('identity-server-error').textContent).toContain(
      'Trinity Chat couldn’t save that change on example.org. Try again.',
    );
  });
});
