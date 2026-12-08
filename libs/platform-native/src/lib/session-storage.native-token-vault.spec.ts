import {
  ALICE,
  BOB,
  CAROL,
  OIDC_BINDING,
  prefs,
  save,
  setup,
} from './session-storage.spec-harness';
import { TestBed } from '@angular/core/testing';
import { NEVER, firstValueFrom, of, throwError } from 'rxjs';
import { PushHandoffBridge } from '@trinity/capacitor-push';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SessionStorageService,
  type AccountRecord,
} from './session-storage.service';

describe('SessionStorageService', () => {
  beforeEach(() => prefs.clear());
  afterEach(() => vi.unstubAllGlobals());

  describe('the native token vault', () => {
    it('removes the vault record when it removes an account', async () => {
      const { svc, bridge } = setup();
      await firstValueFrom(save(svc, ALICE));
      await firstValueFrom(save(svc, { ...BOB, oidc: OIDC_BINDING }));

      await firstValueFrom(svc.remove('@bob:other'));

      expect(bridge.removeTokens).toHaveBeenCalledExactlyOnceWith('@bob:other');
    });

    it('removes only its own records when the last account signs out, and empties the vault on a clear-all', async () => {
      const { svc, bridge } = setup();
      await firstValueFrom(save(svc, { ...ALICE, oidc: OIDC_BINDING }));
      await firstValueFrom(save(svc, { ...BOB, oidc: OIDC_BINDING }));
      await firstValueFrom(svc.remove('@alice:hs', { keepNativeTokens: true }));

      await firstValueFrom(svc.clear());

      expect(bridge.removeTokens.mock.calls).toEqual([['@bob:other']]);

      await firstValueFrom(save(svc, ALICE));
      bridge.removeTokens.mockClear();
      await firstValueFrom(svc.clearAll());

      expect(bridge.removeTokens).not.toHaveBeenCalled();
      expect(bridge.removeAllTokens).toHaveBeenCalledExactlyOnceWith();
    });

    it('rejects clear() and clearAll() when the native removal is refused, after the JS tokens', async () => {
      const { svc, bridge, secure } = setup();
      await firstValueFrom(save(svc, CAROL));
      bridge.removeTokens.mockReturnValue(throwError(() => new Error('no')));
      bridge.removeAllTokens.mockReturnValue(throwError(() => new Error('no')));

      await expect(firstValueFrom(svc.clear())).rejects.toThrow('no');
      await expect(firstValueFrom(svc.clearAll())).rejects.toThrow('no');

      expect(secure.store.size).toBe(0);
      expect(prefs.has('matrix.accounts')).toBe(true);
    });

    it('clears the vault after the JS tokens and before the registry', async () => {
      const { svc, bridge, removals } = setup();
      await firstValueFrom(save(svc, CAROL));
      const order: string[] = [];
      removals.mockImplementation(async (key) => {
        order.push(key);
      });
      bridge.removeTokens.mockImplementation(() => {
        order.push(`vault:${prefs.has('matrix.accounts')}`);
        return of(undefined);
      });

      await firstValueFrom(svc.clear());

      expect(order.indexOf('vault:true')).toBeGreaterThan(
        order.indexOf('matrix.refreshToken:@carol:hs'),
      );
      expect(order).toContain('vault:true');
    });

    it('removes the vault record after the JS tokens and before the registry write', async () => {
      const { svc, bridge, removals } = setup();
      await firstValueFrom(save(svc, CAROL));
      const order: string[] = [];
      removals.mockImplementation(async (key) => {
        order.push(key);
      });
      bridge.removeTokens.mockImplementation(() => {
        order.push(`vault:${prefs.has('matrix.accounts')}`);
        return of(undefined);
      });

      await firstValueFrom(svc.remove('@carol:hs'));

      expect(order).toEqual([
        'matrix.accessToken:@carol:hs',
        'matrix.refreshToken:@carol:hs',
        'vault:true',
      ]);
    });

    it('keeps the vault record when told to, for a revocation still to run', async () => {
      const { svc, bridge } = setup();
      await firstValueFrom(save(svc, ALICE));
      await firstValueFrom(save(svc, BOB));

      await firstValueFrom(svc.remove('@alice:hs', { keepNativeTokens: true }));
      await firstValueFrom(svc.clear({ keepNativeTokens: true }));

      expect(bridge.removeTokens).not.toHaveBeenCalled();
      expect(await firstValueFrom(svc.list())).toEqual([]);
    });

    it('removes a kept vault record later unless the account is stored with a binding', async () => {
      const { svc, bridge } = setup();
      await firstValueFrom(save(svc, CAROL));
      await firstValueFrom(svc.removeNativeTokens('@carol:hs'));
      expect(bridge.removeTokens).not.toHaveBeenCalled();

      await firstValueFrom(svc.remove('@carol:hs', { keepNativeTokens: true }));
      await firstValueFrom(svc.removeNativeTokens('@carol:hs'));
      expect(bridge.removeTokens.mock.calls).toEqual([['@carol:hs']]);

      await firstValueFrom(save(svc, ALICE));
      await firstValueFrom(svc.removeNativeTokens('@alice:hs'));
      expect(bridge.removeTokens).toHaveBeenCalledTimes(2);
    });

    it('rejects invalidateToken when the native removal is refused, after the JS removals settled', async () => {
      const { svc, bridge, secure } = setup();
      await firstValueFrom(save(svc, CAROL));
      bridge.removeTokens.mockReturnValue(throwError(() => new Error('no')));

      await expect(
        firstValueFrom(svc.invalidateToken('@carol:hs')),
      ).rejects.toThrow('no');

      expect(secure.store.has('matrix.accessToken:@carol:hs')).toBe(false);
      expect(secure.store.has('matrix.refreshToken:@carol:hs')).toBe(false);
    });

    it('keeps the vault record when a sign-in on a new device replaces an OAuth record', async () => {
      const { svc, bridge } = setup();
      await firstValueFrom(save(svc, CAROL));

      await firstValueFrom(
        save(svc, {
          ...ALICE,
          userId: CAROL.userId,
          baseUrl: CAROL.baseUrl,
          deviceId: 'NEWDEV',
        }),
      );

      expect(bridge.removeTokens).not.toHaveBeenCalled();
    });

    it('fails a native call that never answers like a refusal and frees the queue', async () => {
      vi.useFakeTimers();
      try {
        const { svc, bridge } = setup();
        await firstValueFrom(save(svc, CAROL));
        bridge.removeTokens.mockReturnValueOnce(NEVER);

        const stuck = firstValueFrom(svc.remove('@carol:hs')).catch(
          (error: unknown) => error,
        );
        const next = firstValueFrom(save(svc, BOB));
        await vi.advanceTimersByTimeAsync(4999);
        expect(await Promise.race([stuck, 'pending'])).toBe('pending');
        await vi.advanceTimersByTimeAsync(1);

        expect(await stuck).toMatchObject({ name: 'TimeoutError' });
        await expect(next).resolves.toMatchObject({ userId: '@bob:other' });
        expect(await firstValueFrom(svc.list())).toHaveLength(2);
      } finally {
        vi.useRealTimers();
      }
    });

    describe('sweeping at the start', () => {
      function nativeSetup() {
        const test = setup();
        Object.assign(test.bridge, { available: true });
        test.bridge.removeTokensExcept.mockReturnValue(of({ removed: 0 }));
        return test;
      }

      it('a record left by an offline sign-out is swept at the next start', async () => {
        const { svc, bridge } = nativeSetup();
        await firstValueFrom(save(svc, CAROL));
        await firstValueFrom(svc.clear({ keepNativeTokens: true }));

        await firstValueFrom(svc.sweepNativeTokens());

        expect(bridge.removeTokensExcept).toHaveBeenCalledExactlyOnceWith([]);
      });

      it('keeps only accounts stored with an OIDC binding', async () => {
        const { svc, bridge } = nativeSetup();
        await firstValueFrom(save(svc, ALICE));
        await firstValueFrom(save(svc, CAROL));

        await firstValueFrom(svc.sweepNativeTokens());

        expect(bridge.removeTokensExcept).toHaveBeenCalledExactlyOnceWith([
          '@carol:hs',
        ]);
      });

      it('a failed registry read sweeps nothing', async () => {
        const { svc, bridge } = nativeSetup();
        prefs.set('matrix.accounts', '{not json');

        await expect(firstValueFrom(svc.sweepNativeTokens())).rejects.toThrow();

        prefs.set('matrix.accounts', '{}');

        await expect(firstValueFrom(svc.sweepNativeTokens())).rejects.toThrow();
        expect(bridge.removeTokensExcept).not.toHaveBeenCalled();
      });

      // Known limit: a registry that won't parse names no account, so the removal and the sweep
      // stop before native and a vault record stays until the registry reads again.
      it('leaves a vault record in place while the registry is unreadable', async () => {
        const { svc, bridge } = nativeSetup();
        prefs.set('matrix.accounts', '{not json');

        await expect(firstValueFrom(svc.remove('@alice:hs'))).rejects.toThrow();
        await expect(firstValueFrom(svc.clear())).rejects.toThrow();
        await expect(firstValueFrom(svc.sweepNativeTokens())).rejects.toThrow();

        expect(bridge.removeTokens).not.toHaveBeenCalled();
        expect(bridge.removeTokensExcept).not.toHaveBeenCalled();
        expect(bridge.removeAllTokens).not.toHaveBeenCalled();
      });

      it('lists a sign-in saved while the sweep waits its turn', async () => {
        const { svc, bridge } = nativeSetup();

        const saved = firstValueFrom(save(svc, CAROL));
        const sweep = firstValueFrom(svc.sweepNativeTokens());
        await Promise.all([saved, sweep]);

        expect(bridge.removeTokensExcept).toHaveBeenCalledExactlyOnceWith([
          '@carol:hs',
        ]);
      });

      it('does nothing off native', async () => {
        const { svc, bridge } = setup();
        prefs.set('matrix.accounts', '{not json');

        await firstValueFrom(svc.sweepNativeTokens());

        expect(bridge.removeTokensExcept).not.toHaveBeenCalled();
      });
    });

    describe('a password account, which never had a vault record', () => {
      it.each([
        ['a removal', (svc: SessionStorageService) => svc.remove('@alice:hs')],
        ['a clear', (svc: SessionStorageService) => svc.clear()],
        [
          'a soft logout',
          (svc: SessionStorageService) => svc.invalidateToken('@alice:hs'),
        ],
      ])('%s makes no native call', async (_name, act) => {
        const { svc, bridge } = setup();
        await firstValueFrom(save(svc, ALICE));

        await firstValueFrom(act(svc), { defaultValue: undefined });

        expect(bridge.removeTokens).not.toHaveBeenCalled();
      });

      it.each([
        ['a removal', (svc: SessionStorageService) => svc.remove('@alice:hs')],
        ['a clear', (svc: SessionStorageService) => svc.clear()],
        [
          'a soft logout',
          (svc: SessionStorageService) => svc.invalidateToken('@alice:hs'),
        ],
      ])('a hung plugin does not delay %s', async (_name, act) => {
        vi.useFakeTimers();
        try {
          const { svc, bridge } = setup();
          await firstValueFrom(save(svc, ALICE));
          bridge.removeTokens.mockReturnValue(NEVER);

          const settled = vi.fn();
          firstValueFrom(act(svc), { defaultValue: undefined }).then(
            settled,
            settled,
          );
          // Nothing past the microtasks: a wait on the plugin would need the 5 s to pass.
          await vi.advanceTimersByTimeAsync(0);

          expect(settled).toHaveBeenCalledOnce();
          expect(settled.mock.calls[0][0]).toBeUndefined();
        } finally {
          vi.useRealTimers();
        }
      });

      it('a clear removes only the OAuth accounts of a mixed registry', async () => {
        const { svc, bridge } = setup();
        await firstValueFrom(save(svc, ALICE));
        await firstValueFrom(save(svc, CAROL));

        await firstValueFrom(svc.clear());

        expect(bridge.removeTokens.mock.calls).toEqual([['@carol:hs']]);
      });
    });

    describe('an account with no readable record, whose orphan must not stay', () => {
      it('a removal still asks native', async () => {
        const { svc, bridge } = setup();

        await firstValueFrom(svc.remove('@nobody:hs'));

        expect(bridge.removeTokens).toHaveBeenCalledExactlyOnceWith(
          '@nobody:hs',
        );
      });

      it('a soft logout still asks native', async () => {
        const { svc, bridge } = setup();

        await firstValueFrom(svc.invalidateToken('@nobody:hs'));

        expect(bridge.removeTokens).toHaveBeenCalledExactlyOnceWith(
          '@nobody:hs',
        );
      });

      it('a soft logout over an unreadable registry still asks native', async () => {
        const { svc, bridge } = setup();
        prefs.set('matrix.accounts', '{not json');

        await firstValueFrom(svc.invalidateToken('@alice:hs'));

        expect(bridge.removeTokens).toHaveBeenCalledExactlyOnceWith(
          '@alice:hs',
        );
      });
    });

    it('still empties the whole vault on a clear-all of password accounts', async () => {
      const { svc, bridge } = setup();
      await firstValueFrom(save(svc, ALICE));

      await firstValueFrom(svc.clearAll());

      expect(bridge.removeAllTokens).toHaveBeenCalledExactlyOnceWith();
    });

    it('stores the new sign-in before it removes the old one from the vault', async () => {
      const { svc, bridge } = setup();
      const { lineage: first } = await firstValueFrom(save(svc, CAROL));
      let storedAtRemoval: string | undefined;
      bridge.removeTokens.mockImplementation(() => {
        const { accounts } = JSON.parse(
          prefs.get('matrix.accounts') ?? '{}',
        ) as { accounts: AccountRecord[] };
        storedAtRemoval = accounts[0].lineage;
        return of(undefined);
      });

      const { lineage: second } = await firstValueFrom(
        save(svc, { ...CAROL, refreshToken: undefined }),
      );

      expect(second).not.toBe(first);
      expect(storedAtRemoval).toBe(second);
    });

    it('removes the vault record on a soft logout and keeps the registry entry', async () => {
      const { svc, bridge } = setup();
      await firstValueFrom(save(svc, CAROL));

      await firstValueFrom(svc.invalidateToken('@carol:hs'));

      expect(bridge.removeTokens).toHaveBeenCalledExactlyOnceWith('@carol:hs');
      expect(await firstValueFrom(svc.list())).toHaveLength(1);
    });

    it('removes the vault record on a sign-in without a refresh token, and a refused removal does not fail it', async () => {
      const { svc, bridge } = setup();
      await firstValueFrom(save(svc, CAROL));
      bridge.removeTokens.mockReturnValue(throwError(() => new Error('no')));

      await firstValueFrom(save(svc, { ...CAROL, refreshToken: undefined }));

      expect(bridge.removeTokens).toHaveBeenCalledExactlyOnceWith('@carol:hs');
      expect((await firstValueFrom(svc.load()))?.accessToken).toBe(
        'carol-access',
      );
    });

    it('leaves the vault alone on a sign-in with a refresh token or over a password record', async () => {
      const { svc, bridge } = setup();
      await firstValueFrom(save(svc, ALICE));
      await firstValueFrom(save(svc, ALICE));
      await firstValueFrom(save(svc, CAROL));
      await firstValueFrom(save(svc, CAROL));

      expect(bridge.removeTokens).not.toHaveBeenCalled();
    });

    it('rejects remove() when the native removal is refused, so the residue is retried', async () => {
      const { svc, bridge } = setup();
      await firstValueFrom(save(svc, CAROL));
      bridge.removeTokens.mockReturnValueOnce(
        throwError(() => new Error('no')),
      );

      await expect(firstValueFrom(svc.remove('@carol:hs'))).rejects.toThrow(
        'no',
      );
      expect(await firstValueFrom(svc.list())).toHaveLength(1);

      await firstValueFrom(svc.remove('@carol:hs'));
      expect(await firstValueFrom(svc.list())).toEqual([]);
    });

    it('drops the refresh token copy only for the stored lineage', async () => {
      const { svc, secure } = setup();
      const { lineage } = await firstValueFrom(save(svc, CAROL));
      const key = 'matrix.refreshToken:@carol:hs';

      await firstValueFrom(svc.dropRefreshToken('@carol:hs', 'older'));
      await firstValueFrom(svc.dropRefreshToken('@nobody:hs', lineage));
      expect(secure.store.get(key)).toBe('carol-refresh');

      await firstValueFrom(svc.dropRefreshToken('@carol:hs', lineage));
      expect(secure.store.has(key)).toBe(false);
      expect(secure.store.has('matrix.accessToken:@carol:hs')).toBe(true);
    });

    it('changes none of the JS removals off native, where the bridge is inert', async () => {
      const { svc, removals } = setup({});
      expect(TestBed.inject(PushHandoffBridge).available).toBe(false);
      await firstValueFrom(save(svc, CAROL));
      removals.mockClear();

      await firstValueFrom(svc.remove('@carol:hs'));

      expect(removals.mock.calls.map(([key]) => key)).toEqual([
        'matrix.accessToken:@carol:hs',
        'matrix.refreshToken:@carol:hs',
      ]);
    });
  });
});
