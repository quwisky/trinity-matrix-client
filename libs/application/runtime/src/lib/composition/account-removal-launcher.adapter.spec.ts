import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { MockProvider } from 'ng-mocks';
import { Subject, firstValueFrom, of, type Observable } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  TrnAlertService,
  TrnToastService,
  type TrnAlertChoice,
} from '@trinity/components/overlay';
import {
  ACCOUNT_LIFECYCLE_PORT,
  AccountRuntimeService,
  type AccountLifecycleState,
  type AccountSignOutOutcome,
} from '@trinity/data-access/accounts';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { AccountRemovalLauncherAdapter } from './account-removal-launcher.adapter';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';

const ACCOUNT_REMOVAL_CONSEQUENCES =
  'Remove this account from Trinity Chat on this device? Trinity Chat will try to remove its push registration and sign out from its homeserver and identity provider, then delete its credentials, drafts, cached messages and local encryption keys. Other devices, the server account, rooms and messages are not deleted.';
const MENTION_HISTORY_LOSS =
  "This also deletes this account's mention history on this device.";
const ROOM_KEYS_AT_RISK =
  'You’ll lose access to encrypted messages on this device. Save your message keys to a file first?';
const ROOM_KEYS_MAY_BE_LOST =
  'You’ll lose access to encrypted messages on this device unless key backup holds their keys.';

const LAST_ACCOUNT: AccountSignOutOutcome = {
  kind: 'ready',
  accountId: '@me:hs',
  activeAccountId: null,
  remainingAccountIds: [],
};

const STILL_SIGNED_IN =
  '@me:hs was removed here, but this device may still be signed in on its server. Try again before you close Trinity Chat.';

/** Removed here, while the homeserver could not be told. */
const SIGN_OUT_LEFT_OVER: AccountSignOutOutcome = {
  ...LAST_ACCOUNT,
  kind: 'partial-cleanup',
  issues: [{ scope: 'matrix-session', recovery: 'retry-sign-out' }],
};

const EARLIER_SESSION =
  'The earlier session of @me:hs on this device may still be signed in on its server. Sign it out from another device, or on your server’s account page.';

const ACCOUNT_UNAVAILABLE: AccountSignOutOutcome = {
  kind: 'failed',
  accountId: '@me:hs',
  failure: 'account-unavailable',
  recovery: 'retry-sign-out',
};

interface Options {
  /** The answers to each retry of what a removal left over. */
  readonly retries?: AccountSignOutOutcome[];
  readonly confirm?: boolean[];
  readonly choice?: TrnAlertChoice;
  readonly backedUp?: boolean | null;
  /** The accounts with a running client. */
  readonly live?: readonly string[];
  readonly signOut?: AccountSignOutOutcome;
  /** The sign-out's own stream, when a test settles it by hand. */
  readonly signOut$?: Observable<AccountSignOutOutcome>;
  /** The answer to whether the account has mention history. */
  readonly history?: Observable<boolean>;
}

function setup(options: Options = {}) {
  const answers = [...(options.confirm ?? [true])];
  const confirm = vi.fn(() => of(answers.shift() ?? false));
  const choose = vi.fn(() => of(options.choice ?? 'cancel'));
  const show = vi.fn();
  const navigateByUrl = vi.fn(async () => true);
  const signOutAccount = vi.fn(
    () => options.signOut$ ?? of(options.signOut ?? LAST_ACCOUNT),
  );
  const retries = [...(options.retries ?? [])];
  const retrySignOut = vi.fn(() => of(retries.shift() ?? LAST_ACCOUNT));
  const lifecycle = signal<AccountLifecycleState>({ phase: 'idle' });
  const lifecycleBusy = signal(false);
  const roomKeysBackedUp = vi.fn((): Observable<boolean | null> =>
    of(options.backedUp === undefined ? true : options.backedUp),
  );
  const hasMentionHistory = vi.fn(
    (_accountId?: string) => options.history ?? of(false),
  );
  TestBed.configureTestingModule({
    providers: [
      provideI18nTesting(),
      AccountRemovalLauncherAdapter,
      { provide: ACCOUNT_LIFECYCLE_PORT, useValue: { hasMentionHistory } },
      MockProvider(TrnAlertService, { confirm$: confirm, choose$: choose }),
      MockProvider(TrnToastService, { show }),
      MockProvider(Router, { navigateByUrl }),
      MockProvider(AccountRuntimeService, {
        signOutAccount,
        retrySignOut,
        lifecycle,
        lifecycleBusy,
      }),
      MockProvider(MatrixClientService, {
        roomKeysBackedUp,
        accountIds: signal(options.live ?? []),
      }),
    ],
  });
  return {
    launcher: TestBed.inject(AccountRemovalLauncherAdapter),
    confirm,
    choose,
    show,
    navigateByUrl,
    signOutAccount,
    retrySignOut,
    lifecycle,
    lifecycleBusy,
    /** Press the button of the latest message that has one. */
    pressRetry: () => show.mock.lastCall?.[1].action.onClick() as unknown,
    roomKeysBackedUp,
    hasMentionHistory,
  };
}

afterEach(() => TestBed.resetTestingModule());

describe('AccountRemovalLauncherAdapter', () => {
  it('asks the account menu’s question, removes the last account and goes to sign-in', async () => {
    const test = setup();

    await expect(
      firstValueFrom(test.launcher.remove('@me:hs')),
    ).resolves.toEqual({ kind: 'removed', remainingAccountIds: [] });
    expect(test.confirm).toHaveBeenCalledWith({
      header: 'Remove account',
      message: `Account @me:hs\n\n${ACCOUNT_REMOVAL_CONSEQUENCES}`,
      confirmText: 'Remove account',
      variant: 'danger',
    });
    expect(test.signOutAccount).toHaveBeenCalledWith('@me:hs');
    expect(test.navigateByUrl).toHaveBeenCalledWith('/login', {
      replaceUrl: true,
    });
    // A clean removal says nothing.
    expect(test.show).not.toHaveBeenCalled();
  });

  it('removal adds the sentence only when the account has history', async () => {
    const { launcher, confirm, hasMentionHistory } = setup({
      history: of(true),
    });

    await firstValueFrom(launcher.remove('@me:hs'));

    // True on an unread count: this removal deletes whatever is there.
    expect(hasMentionHistory).toHaveBeenCalledExactlyOnceWith('@me:hs', true);
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        message: `Account @me:hs\n\n${ACCOUNT_REMOVAL_CONSEQUENCES}\n\n${MENTION_HISTORY_LOSS}`,
      }),
    );
  });

  it('asks nothing until the history is known', () => {
    const history = new Subject<boolean>();
    const { launcher, confirm } = setup({ history });

    launcher.remove('@me:hs').subscribe();
    expect(confirm).not.toHaveBeenCalled();

    history.next(false);
    expect(confirm).toHaveBeenCalledOnce();
  });

  it('a second press while the history is read opens no second question', async () => {
    const history = new Subject<boolean>();
    const { launcher, confirm } = setup({ history });
    const second = vi.fn();

    launcher.remove('@me:hs').subscribe();
    launcher.remove('@me:hs').subscribe(second);
    expect(second).toHaveBeenCalledExactlyOnceWith({ kind: 'kept' });

    history.next(false);
    history.complete();
    expect(confirm).toHaveBeenCalledOnce();
  });

  it('asks again on a later press', async () => {
    const { launcher, confirm } = setup({
      confirm: [false, false],
      history: of(false),
    });

    await firstValueFrom(launcher.remove('@me:hs'));
    await firstValueFrom(launcher.remove('@me:hs'));

    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it('stays in the app when other accounts remain', async () => {
    const test = setup({
      signOut: { ...LAST_ACCOUNT, remainingAccountIds: ['@alt:hs'] },
    });

    await expect(
      firstValueFrom(test.launcher.remove('@me:hs')),
    ).resolves.toEqual({ kind: 'removed', remainingAccountIds: ['@alt:hs'] });
    expect(test.navigateByUrl).not.toHaveBeenCalled();
    expect(test.show).not.toHaveBeenCalled();
  });

  it('keeps the account when the first question is cancelled', async () => {
    const test = setup({ confirm: [false] });

    await expect(
      firstValueFrom(test.launcher.remove('@me:hs')),
    ).resolves.toEqual({ kind: 'kept' });
    expect(test.roomKeysBackedUp).not.toHaveBeenCalled();
    expect(test.signOutAccount).not.toHaveBeenCalled();
  });

  it('offers the key export when key backup is incomplete, and keeps the account on Cancel', async () => {
    const test = setup({ backedUp: false });

    await expect(
      firstValueFrom(test.launcher.remove('@me:hs')),
    ).resolves.toEqual({ kind: 'kept' });
    expect(test.choose).toHaveBeenCalledWith({
      header: 'Message keys are not backed up',
      message: `Account @me:hs\n\n${ROOM_KEYS_AT_RISK}`,
      alternativeText: 'Save keys',
      confirmText: 'Remove anyway',
      variant: 'danger',
    });
    expect(test.signOutAccount).not.toHaveBeenCalled();
  });

  it('hands Save keys back to the caller and keeps the account', async () => {
    const test = setup({ backedUp: false, choice: 'alternative' });

    await expect(
      firstValueFrom(test.launcher.remove('@me:hs')),
    ).resolves.toEqual({ kind: 'export-keys' });
    expect(test.signOutAccount).not.toHaveBeenCalled();
  });

  it('removes the account when that step is answered with Remove anyway', async () => {
    const test = setup({ backedUp: false, choice: 'confirm' });

    await firstValueFrom(test.launcher.remove('@me:hs'));

    expect(test.signOutAccount).toHaveBeenCalledWith('@me:hs');
  });

  it('warns without an export when the backup status cannot be read', async () => {
    const test = setup({ backedUp: null, confirm: [true, false] });

    await expect(
      firstValueFrom(test.launcher.remove('@me:hs')),
    ).resolves.toEqual({ kind: 'kept' });
    expect(test.choose).not.toHaveBeenCalled();
    expect(test.confirm).toHaveBeenLastCalledWith({
      header: 'Message keys may not be backed up',
      message: `Account @me:hs\n\n${ROOM_KEYS_MAY_BE_LOST}`,
      confirmText: 'Remove anyway',
      variant: 'danger',
    });
  });

  it('offers the export when a live account’s backup status cannot be read in time', async () => {
    const test = setup({
      backedUp: null,
      live: ['@me:hs'],
      choice: 'alternative',
    });

    await expect(
      firstValueFrom(test.launcher.remove('@me:hs')),
    ).resolves.toEqual({ kind: 'export-keys' });
    expect(test.choose).toHaveBeenCalledWith({
      header: 'Message keys may not be backed up',
      message: `Account @me:hs\n\n${ROOM_KEYS_MAY_BE_LOST}`,
      alternativeText: 'Save keys',
      confirmText: 'Remove anyway',
      variant: 'danger',
    });
  });

  it('a second press while key backup is checked opens no second question', () => {
    const backedUp = new Subject<boolean>();
    const test = setup({ confirm: [true, true] });
    test.roomKeysBackedUp.mockReturnValue(backedUp);
    const second = vi.fn();

    test.launcher.remove('@me:hs').subscribe();
    test.launcher.remove('@me:hs').subscribe(second);

    expect(second).toHaveBeenCalledExactlyOnceWith({ kind: 'kept' });
    expect(test.confirm).toHaveBeenCalledOnce();

    backedUp.next(true);
    expect(test.signOutAccount).toHaveBeenCalledOnce();
  });

  it('skips the key step when key backup holds every room key', async () => {
    const test = setup({ backedUp: true });

    await firstValueFrom(test.launcher.remove('@me:hs'));

    expect(test.choose).not.toHaveBeenCalled();
    expect(test.confirm).toHaveBeenCalledOnce();
    expect(test.signOutAccount).toHaveBeenCalledWith('@me:hs');
  });

  it.each([
    [
      'restart-application',
      'Account removal finished with some cleanup incomplete. Restart Trinity Chat before trying again.',
    ],
    [
      'retry-sign-out',
      'Account removal finished with some cleanup incomplete. Retry it to run only safe remaining work.',
    ],
  ] as const)(
    'says when cleanup is incomplete (%s), as the account menu did',
    async (recovery, message) => {
      const test = setup({
        signOut: {
          ...LAST_ACCOUNT,
          kind: 'partial-cleanup',
          issues: [{ scope: 'indexed-db', recovery }],
        },
      });

      await expect(
        firstValueFrom(test.launcher.remove('@me:hs')),
      ).resolves.toEqual({ kind: 'removed', remainingAccountIds: [] });
      expect(test.show).toHaveBeenCalledWith(
        message,
        recovery === 'retry-sign-out'
          ? {
              duration: 0,
              variant: 'danger',
              action: { label: 'Try again', onClick: expect.any(Function) },
            }
          : { duration: 4000, variant: 'danger' },
      );
    },
  );

  it('says the device may still be signed in, and finishes the sign-out from the message', async () => {
    const test = setup({
      signOut: SIGN_OUT_LEFT_OVER,
      retries: [{ ...SIGN_OUT_LEFT_OVER }, LAST_ACCOUNT],
    });
    await firstValueFrom(test.launcher.remove('@me:hs'));
    expect(test.show).toHaveBeenLastCalledWith(
      STILL_SIGNED_IN,
      expect.objectContaining({ duration: 0 }),
    );

    test.pressRetry(); // still offline: offered again
    expect(test.show).toHaveBeenCalledTimes(2);
    expect(test.show).toHaveBeenLastCalledWith(
      STILL_SIGNED_IN,
      expect.objectContaining({ duration: 0 }),
    );

    test.pressRetry();
    expect(test.show).toHaveBeenLastCalledWith('Account removal is complete.', {
      variant: 'success',
    });
    expect(test.retrySignOut.mock.calls).toEqual([['@me:hs'], ['@me:hs']]);
    expect(test.signOutAccount).toHaveBeenCalledOnce();
  });

  it('offers the retry again when another operation was in the way', async () => {
    const test = setup({
      signOut: SIGN_OUT_LEFT_OVER,
      retries: [
        {
          kind: 'transition-in-progress',
          accountId: '@me:hs',
          operation: 'establishing-account',
        },
      ],
    });
    await firstValueFrom(test.launcher.remove('@me:hs'));

    test.pressRetry();

    expect(test.show).toHaveBeenCalledTimes(2);
    expect(test.show).toHaveBeenLastCalledWith(
      STILL_SIGNED_IN,
      expect.objectContaining({ duration: 0 }),
    );
  });

  it('keeps the message and its button when a retry was refused', () => {
    const test = setup({
      retries: [
        {
          kind: 'transition-in-progress',
          accountId: '@me:hs',
          operation: 'establishing-account',
        },
      ],
    });
    test.launcher.offerRetry('Some data is left.', {
      ...LAST_ACCOUNT,
      kind: 'partial-cleanup',
      issues: [
        { scope: 'preferences', recovery: 'retry-sign-out' },
        { scope: 'indexed-db', recovery: 'restart-application' },
      ],
    });

    test.pressRetry();

    expect(test.show).toHaveBeenCalledTimes(2);
    expect(test.show).toHaveBeenLastCalledWith(
      'Some data is left.',
      expect.objectContaining({
        action: { label: 'Try again', onClick: expect.any(Function) },
      }),
    );
  });

  it('says where to sign the earlier session out once the account was signed in again', async () => {
    const test = setup({
      signOut: SIGN_OUT_LEFT_OVER,
      retries: [ACCOUNT_UNAVAILABLE],
    });
    await firstValueFrom(test.launcher.remove('@me:hs'));

    test.pressRetry();

    expect(test.show).toHaveBeenCalledTimes(2);
    expect(test.show).toHaveBeenLastCalledWith(EARLIER_SESSION, {
      duration: 0,
      variant: 'warning',
    });
  });

  it('says nothing about an earlier session whose sign-out had finished', async () => {
    const test = setup({
      signOut: {
        ...SIGN_OUT_LEFT_OVER,
        issues: [{ scope: 'indexed-db', recovery: 'retry-sign-out' }],
      } as AccountSignOutOutcome,
      retries: [ACCOUNT_UNAVAILABLE],
    });
    await firstValueFrom(test.launcher.remove('@me:hs'));

    test.pressRetry();

    expect(test.show).toHaveBeenCalledOnce();
  });

  it('retries once however often one message is pressed', async () => {
    const test = setup({ signOut: SIGN_OUT_LEFT_OVER });
    await firstValueFrom(test.launcher.remove('@me:hs'));
    const { onClick } = test.show.mock.lastCall?.[1].action;

    onClick();
    onClick();

    expect(test.retrySignOut).toHaveBeenCalledOnce();
    expect(test.show).toHaveBeenCalledTimes(2);
    expect(test.show).toHaveBeenLastCalledWith(
      'Account removal is complete.',
      expect.anything(),
    );
  });

  it('reports what a slow removal left over once it has settled', async () => {
    const running = {
      kind: 'uncertain-cleanup',
      accountId: '@me:hs',
      issues: [],
      pending: [],
    } as const;
    const test = setup({ signOut: running });
    test.lifecycleBusy.set(true);
    await firstValueFrom(test.launcher.remove('@me:hs'));
    TestBed.tick();
    expect(test.show).toHaveBeenCalledOnce();

    test.lifecycle.set({
      phase: 'settled',
      attempt: 1,
      operation: 'signing-out-account',
      outcome: SIGN_OUT_LEFT_OVER,
    });
    test.lifecycleBusy.set(false);
    TestBed.tick();

    expect(test.show).toHaveBeenCalledTimes(2);
    expect(test.show).toHaveBeenLastCalledWith(
      STILL_SIGNED_IN,
      expect.objectContaining({ duration: 0 }),
    );
  });

  it('offers the retry for a slow cleanup that also needs a restart', () => {
    const test = setup();
    test.lifecycleBusy.set(true);
    TestBed.tick();
    test.launcher.reportStillRunning('@me:hs', 'Still cleaning up.');
    expect(test.show).toHaveBeenLastCalledWith(
      'Still cleaning up.',
      expect.anything(),
    );

    test.lifecycle.set({
      phase: 'settled',
      attempt: 1,
      operation: 'signing-out-account',
      outcome: {
        ...LAST_ACCOUNT,
        kind: 'partial-cleanup',
        issues: [
          { scope: 'crypto-and-cache', recovery: 'restart-application' },
          { scope: 'preferences', recovery: 'retry-sign-out' },
        ],
      },
    });
    test.lifecycleBusy.set(false);
    TestBed.tick();

    expect(test.show).toHaveBeenLastCalledWith(
      'Account removal finished with some cleanup incomplete. Retry it to run only safe remaining work.',
      expect.objectContaining({
        action: { label: 'Try again', onClick: expect.any(Function) },
      }),
    );
  });

  it('reports one removal once, however many presses joined it', async () => {
    const running = {
      kind: 'uncertain-cleanup',
      accountId: '@me:hs',
      issues: [],
      pending: [],
    } as const;
    const late = new Subject<AccountSignOutOutcome>();
    const test = setup({ confirm: [true, true, true], signOut: running });
    test.lifecycleBusy.set(true);
    await firstValueFrom(test.launcher.remove('@me:hs'));
    await firstValueFrom(test.launcher.remove('@me:hs'));
    test.signOutAccount.mockReturnValueOnce(late);
    test.launcher.remove('@me:hs').subscribe();
    test.show.mockClear();

    test.lifecycle.set({
      phase: 'settled',
      attempt: 1,
      operation: 'signing-out-account',
      outcome: SIGN_OUT_LEFT_OVER,
    });
    test.lifecycleBusy.set(false);
    late.next(SIGN_OUT_LEFT_OVER);
    TestBed.tick();

    expect(test.show).toHaveBeenCalledOnce();
  });

  it('says when removal is still running', async () => {
    const test = setup({
      signOut: {
        kind: 'uncertain-cleanup',
        accountId: '@me:hs',
        issues: [],
        pending: [],
      },
    });

    await expect(
      firstValueFrom(test.launcher.remove('@me:hs')),
    ).resolves.toEqual({ kind: 'still-running' });
    expect(test.show).toHaveBeenCalledWith(
      'Account removal is still running. Closing this message does not cancel it.',
      { duration: 4000, variant: 'danger' },
    );
    // Nothing is removed yet: stay where the person is.
    expect(test.navigateByUrl).not.toHaveBeenCalled();
  });

  it.each([
    {
      kind: 'failed',
      accountId: '@me:hs',
      failure: 'local-state-unavailable',
      recovery: 'retry-sign-out',
    },
    {
      kind: 'transition-in-progress',
      accountId: '@me:hs',
      operation: 'switching-account',
    },
  ] as const)(
    'reports a removal that could not run ($kind)',
    async (outcome) => {
      const test = setup({ signOut: outcome as AccountSignOutOutcome });

      await expect(
        firstValueFrom(test.launcher.remove('@me:hs')),
      ).resolves.toEqual({ kind: 'failed' });
      expect(test.navigateByUrl).not.toHaveBeenCalled();
    },
  );

  it('says when cleanup is incomplete and goes to sign-in even when the caller has gone', () => {
    // The new-device check is destroyed by the sign-out it started: the removal's own
    // messages and navigation must not depend on that caller's subscription.
    const signOut = new Subject<AccountSignOutOutcome>();
    const test = setup({ signOut$: signOut });

    const caller = test.launcher.remove('@me:hs').subscribe();
    expect(test.signOutAccount).toHaveBeenCalledWith('@me:hs');
    caller.unsubscribe();
    signOut.next({
      ...LAST_ACCOUNT,
      kind: 'partial-cleanup',
      issues: [{ scope: 'indexed-db', recovery: 'retry-sign-out' }],
    });
    signOut.complete();

    expect(test.show).toHaveBeenCalledWith(
      'Account removal finished with some cleanup incomplete. Retry it to run only safe remaining work.',
      expect.objectContaining({ duration: 0, variant: 'danger' }),
    );
    expect(test.navigateByUrl).toHaveBeenCalledWith('/login', {
      replaceUrl: true,
    });
  });

  it('still hands the outcome to a caller that stays', async () => {
    const signOut = new Subject<AccountSignOutOutcome>();
    const test = setup({ signOut$: signOut });

    const outcome = firstValueFrom(test.launcher.remove('@me:hs'));
    signOut.next({ ...LAST_ACCOUNT, remainingAccountIds: ['@alt:hs'] });
    signOut.complete();

    await expect(outcome).resolves.toEqual({
      kind: 'removed',
      remainingAccountIds: ['@alt:hs'],
    });
  });
});
