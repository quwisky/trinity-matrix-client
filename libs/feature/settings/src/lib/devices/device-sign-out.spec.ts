import { TestBed } from '@angular/core/testing';
import { TrnAlertService } from '@trinity/components/overlay';
import {
  TrustDevicesService,
  TrustOperationError,
  type TrustBrowserConfirmation,
} from '@trinity/data-access/trust';
import { ExternalBrowserService } from '@trinity/platform-native';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { MockProvider } from 'ng-mocks';
import { NEVER, of, throwError, type Observable } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DeviceSignOut } from './device-sign-out';

describe('DeviceSignOut', () => {
  const closeWhen = NEVER;
  const del = vi.fn((): Observable<void> => of(undefined));
  const providerPage = vi.fn((): Observable<string | null> => of(null));
  const openBrowser = vi.fn(() => of(true));
  const confirm = vi.fn((_: { message?: string }) => of(true));
  const choose = vi.fn((_: { message?: string }) => of('confirm' as string));
  const prompt = vi.fn((_: object) => of<string | null>('secret'));

  beforeEach(() => {
    vi.resetAllMocks();
    del.mockReturnValue(of(undefined));
    providerPage.mockReturnValue(of(null));
    openBrowser.mockReturnValue(of(true));
    confirm.mockReturnValue(of(true));
    choose.mockReturnValue(of('confirm'));
    prompt.mockReturnValue(of('secret'));
    TestBed.configureTestingModule({
      providers: [
        provideI18nTesting(['common', 'settings']),
        DeviceSignOut,
        MockProvider(TrustDevicesService, { delete: del, providerPage }),
        MockProvider(ExternalBrowserService, { open: openBrowser }),
        MockProvider(TrnAlertService, {
          confirm$: confirm,
          choose$: choose as unknown as TrnAlertService['choose$'],
          prompt$: prompt,
        }),
      ],
    });
  });

  /** Signs device B of @me:hs out; reports how the command ended. */
  function signOut() {
    const end = { error: null as unknown, completed: false };
    TestBed.inject(DeviceSignOut)
      .signOut('@me:hs', 'B', closeWhen)
      .subscribe({
        error: (error: unknown) => (end.error = error),
        complete: () => (end.completed = true),
      });
    return end;
  }

  /** The two callbacks the service asks through, as the sign-out passed them. */
  function callbacks() {
    signOut();
    const [[, , promptPassword, confirmInBrowser]] = del.mock
      .calls as unknown as [
      [string, string, () => Promise<string | null>, TrustBrowserConfirmation],
    ];
    return { promptPassword, confirmInBrowser };
  }

  it('asks for the password of the named account', async () => {
    const { promptPassword } = callbacks();

    await expect(promptPassword()).resolves.toBe('secret');

    expect(del).toHaveBeenCalledWith(
      '@me:hs',
      'B',
      expect.any(Function),
      expect.any(Function),
    );
    expect(prompt).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        message: 'Enter the password for @me:hs to sign out this device.',
        inputType: 'password',
        closeWhen,
      }),
    );
  });

  it('confirms a sign-out in the browser for an account without a password', async () => {
    const { confirmInBrowser } = callbacks();

    await expect(
      confirmInBrowser({ url: 'https://hs/fallback', pending: false }),
    ).resolves.toBe(true);
    expect(openBrowser).toHaveBeenCalledExactlyOnceWith('https://hs/fallback');

    await confirmInBrowser({ url: 'https://hs/fallback', pending: true });
    expect(openBrowser).toHaveBeenCalledOnce();
    expect(confirm.mock.calls.map(([opts]) => opts.message)).toEqual([
      'hs needs you to confirm this in your browser. When you have finished, come back here.',
    ]);
    expect(choose.mock.calls.map(([opts]) => opts.message)).toEqual([
      'When you have confirmed in your browser, select Sign out.',
      'hs hasn’t received your confirmation yet. Finish it in your browser, then try again.',
    ]);
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({ closeWhen }),
    );

    confirm.mockReturnValue(of(false));
    await expect(
      confirmInBrowser({ url: 'https://hs/fallback', pending: false }),
    ).resolves.toBe(false);
    expect(openBrowser).toHaveBeenCalledOnce();
  });

  it('opens the confirmation page again when asked, and says when it could not', async () => {
    const { confirmInBrowser } = callbacks();
    choose.mockReturnValueOnce(of('alternative'));
    openBrowser.mockReturnValueOnce(of(false));

    await expect(
      confirmInBrowser({ url: 'https://hs/fallback', pending: true }),
    ).resolves.toBe(true);

    expect(confirm).toHaveBeenLastCalledWith(
      expect.objectContaining({
        message:
          'Trinity Chat couldn’t open the page in your browser. Try again.',
        confirmText: 'Open confirmation page',
      }),
    );
    expect(openBrowser).toHaveBeenCalledTimes(2);
  });

  describe('when the identity provider manages the devices', () => {
    const refused = new TrustOperationError(
      'delete-device',
      'provider-action-required',
      'open-provider',
      'refused',
      'trust.providerRequired',
    );

    beforeEach(() => del.mockReturnValue(throwError(() => refused)));

    it('offers its page for the device', () => {
      providerPage.mockReturnValue(of('https://auth.example/account'));

      const end = signOut();

      expect(providerPage).toHaveBeenCalledExactlyOnceWith('@me:hs', 'B');
      expect(confirm).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          message:
            'Your identity provider manages the devices of this account. Sign the device out there, and it disappears from this list.',
          confirmText: 'Open my identity provider',
          closeWhen,
        }),
      );
      expect(openBrowser).toHaveBeenCalledExactlyOnceWith(
        'https://auth.example/account',
      );
      expect(end).toEqual({ error: null, completed: true });
    });

    it('opens nothing when the offer is declined', () => {
      providerPage.mockReturnValue(of('https://auth.example/account'));
      confirm.mockReturnValue(of(false));

      expect(signOut()).toEqual({ error: null, completed: true });
      expect(openBrowser).not.toHaveBeenCalled();
    });

    it('fails with the refusal when it has no page', () => {
      expect(signOut().error).toBe(refused);
      expect(openBrowser).not.toHaveBeenCalled();
    });

    it('fails with the refusal when its page does not open', () => {
      providerPage.mockReturnValue(of('https://auth.example/account'));
      openBrowser.mockReturnValue(of(false));

      expect(signOut().error).toBe(refused);
    });
  });

  it('passes on any other failure', () => {
    const failure = new Error('offline');
    del.mockReturnValue(throwError(() => failure));

    expect(signOut().error).toBe(failure);
    expect(providerPage).not.toHaveBeenCalled();
  });
});
