import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { MockProvider } from 'ng-mocks';
import { Subject, firstValueFrom, of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  TrnSurfaceService,
  TrnToastService,
} from '@trinity/components/overlay';
import {
  AccountDeletionWorkflow,
  type AccountDeletionResult,
  type AccountSignOutOutcome,
} from '@trinity/data-access/accounts';
import { AuthService, type AccountServerApi } from '@trinity/data-access/auth';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import {
  ExternalBrowserService,
  type AccountDeletionPrompts,
} from '@trinity/platform-native';
import { AccountDeletionLauncherAdapter } from './account-deletion-launcher.adapter';
import { AccountRemovalLauncherAdapter } from './account-removal-launcher.adapter';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';

const ALICE = '@alice:example.org';
const BOB = '@bob:example.org';

function cleanup(
  remaining: readonly string[],
  kind: 'ready' | 'partial-cleanup' = 'ready',
): AccountSignOutOutcome {
  const base = {
    accountId: ALICE,
    activeAccountId: remaining[0] ?? null,
    remainingAccountIds: remaining,
  };
  return kind === 'ready'
    ? { kind, ...base }
    : {
        kind,
        ...base,
        issues: [{ scope: 'preferences', recovery: 'retry-sign-out' }],
      };
}

function deleted(outcome: AccountSignOutOutcome): AccountDeletionResult {
  return { kind: 'deleted', accountId: ALICE, cleanup: outcome };
}

function setup(
  options: {
    result?: AccountDeletionResult;
    api?: AccountServerApi;
  } = {},
) {
  const onTokenDied: (() => void)[] = [];
  const onSignedInAgain: (() => void)[] = [];
  let held = true;
  const release = vi.fn();
  const late = new Subject<AccountDeletionResult>();
  TestBed.configureTestingModule({
    providers: [
      provideI18nTesting(),
      AccountDeletionLauncherAdapter,
      MockProvider(AccountDeletionWorkflow, {
        lateDeletions: late.asObservable(),
        delete: vi.fn(() => of(options.result ?? deleted(cleanup([BOB])))),
        checkDeletion: vi.fn(() =>
          of(options.result ?? deleted(cleanup([BOB]))),
        ),
        removeDeleted: vi.fn(() =>
          of(options.result ?? deleted(cleanup([BOB]))),
        ),
      }),
      MockProvider(AuthService, {
        accountManagementFor: vi.fn(() =>
          of(options.api ?? ({ kind: 'legacy' } as const)),
        ),
      }),
      MockProvider(MatrixClientService, {
        accountIds: signal([ALICE, BOB]),
        holdServerLogout: vi.fn(
          (
            _id: string,
            hooks?: { onTokenDied?: () => void; onSignedInAgain?: () => void },
          ) => {
            if (hooks?.onTokenDied) onTokenDied.push(hooks.onTokenDied);
            if (hooks?.onSignedInAgain)
              onSignedInAgain.push(hooks.onSignedInAgain);
            held = true;
            return { tokenDied: () => false, isHeld: () => held, release };
          },
        ),
      }),
      MockProvider(ExternalBrowserService, { open: vi.fn(() => of(true)) }),
      MockProvider(AccountRemovalLauncherAdapter, {
        offerRetry: vi.fn(),
        reportStillRunning: vi.fn(),
      }),
      MockProvider(TrnToastService, { show: vi.fn() }),
      MockProvider(TrnSurfaceService, { closeAll: vi.fn() }),
      MockProvider(Router, { navigateByUrl: vi.fn(async () => true) }),
    ],
  });
  const prompts: AccountDeletionPrompts = {
    password: vi.fn(async () => 'pw'),
    confirmInBrowser: vi.fn(async () => true),
  };
  return {
    launcher: TestBed.inject(AccountDeletionLauncherAdapter),
    workflow: TestBed.inject(AccountDeletionWorkflow),
    matrix: TestBed.inject(MatrixClientService),
    browser: TestBed.inject(ExternalBrowserService),
    removal: TestBed.inject(AccountRemovalLauncherAdapter),
    toast: TestBed.inject(TrnToastService),
    surfaces: TestBed.inject(TrnSurfaceService),
    router: TestBed.inject(Router),
    prompts,
    release,
    late,
    tokenDies: () => onTokenDied.forEach((hook) => hook()),
    signsInAgain: () => onSignedInAgain.forEach((hook) => hook()),
    wipeHolds: () => {
      held = false;
    },
  };
}

afterEach(() => {
  TestBed.resetTestingModule();
  vi.useRealTimers();
});

describe('AccountDeletionLauncherAdapter', () => {
  describe('plan', () => {
    it('deletes in the app on a server with the legacy account API', async () => {
      const test = setup();

      await expect(firstValueFrom(test.launcher.plan(ALICE))).resolves.toEqual({
        kind: 'in-app',
      });
    });

    it('links to the provider page on an OAuth server', async () => {
      const test = setup({
        api: {
          kind: 'oauth',
          management: {
            url: 'https://auth.example.org/account/',
            actionsSupported: ['org.matrix.cross_signing_reset'],
          },
          isMas: false,
        },
      });

      await expect(firstValueFrom(test.launcher.plan(ALICE))).resolves.toEqual({
        kind: 'provider',
        url: 'https://auth.example.org/account/',
      });
    });

    it('has no link when the provider publishes none', async () => {
      const test = setup({
        api: { kind: 'oauth', management: null, isMas: false },
      });

      await expect(firstValueFrom(test.launcher.plan(ALICE))).resolves.toEqual({
        kind: 'provider',
        url: null,
      });
    });

    it('offers neither way when the server could not be asked', async () => {
      const test = setup({ api: { kind: 'unknown' } });

      await expect(firstValueFrom(test.launcher.plan(ALICE))).resolves.toEqual({
        kind: 'unknown',
      });
    });
  });

  it('passes the dialog’s answers to the workflow', async () => {
    const test = setup();

    await firstValueFrom(
      test.launcher.delete({
        accountId: ALICE,
        erase: false,
        prompts: test.prompts,
      }),
    );

    const request = vi.mocked(test.workflow.delete).mock.calls[0][0];
    expect(request).toMatchObject({ accountId: ALICE, erase: false });
    await request.stages.password({ rejected: true });
    expect(test.prompts.password).toHaveBeenCalledWith({ rejected: true });
  });

  it('closes Settings, opens Rooms for the next account and says so', async () => {
    const test = setup();

    await expect(
      firstValueFrom(
        test.launcher.delete({
          accountId: ALICE,
          erase: true,
          prompts: test.prompts,
        }),
      ),
    ).resolves.toEqual({ kind: 'deleted' });
    expect(test.surfaces.closeAll).toHaveBeenCalled();
    expect(test.router.navigateByUrl).toHaveBeenCalledWith('/', {
      replaceUrl: true,
    });
    expect(test.toast.show).toHaveBeenCalledWith(
      `${ALICE} was deleted. You’re now using ${BOB}.`,
      { duration: 8000, variant: 'success' },
    );
    expect(test.launcher.deletedNotice()).toBeNull();
  });

  it('goes to sign-in with a notice when it was the last account', async () => {
    const test = setup({ result: deleted(cleanup([])) });

    await firstValueFrom(
      test.launcher.delete({
        accountId: ALICE,
        erase: true,
        prompts: test.prompts,
      }),
    );

    expect(test.router.navigateByUrl).toHaveBeenCalledWith('/login', {
      replaceUrl: true,
    });
    expect(test.toast.show).not.toHaveBeenCalled();
    expect(test.launcher.deletedNotice()).toBe(ALICE);
    test.launcher.dismissDeletedNotice();
    expect(test.launcher.deletedNotice()).toBeNull();
  });

  it('leaves a slow cleanup to the removal flow, which reports what it leaves over', async () => {
    const test = setup({
      result: deleted({
        kind: 'uncertain-cleanup',
        accountId: ALICE,
        issues: [],
        pending: [],
      }),
    });

    await firstValueFrom(
      test.launcher.delete({
        accountId: ALICE,
        erase: true,
        prompts: test.prompts,
      }),
    );

    expect(test.removal.reportStillRunning).toHaveBeenCalledWith(
      ALICE,
      `${ALICE} was deleted. Its data is still being removed from this device.`,
    );
    expect(test.toast.show).not.toHaveBeenCalled();
  });

  it('reports leftover local data with a retry, without calling the deletion failed', async () => {
    const leftovers = cleanup([BOB], 'partial-cleanup');
    const test = setup({ result: deleted(leftovers) });

    await expect(
      firstValueFrom(
        test.launcher.delete({
          accountId: ALICE,
          erase: true,
          prompts: test.prompts,
        }),
      ),
    ).resolves.toEqual({ kind: 'deleted' });
    expect(test.removal.offerRetry).toHaveBeenCalledWith(
      `${ALICE} was deleted. Some of its data couldn’t be removed from this device.`,
      leftovers,
    );
    expect(test.toast.show).not.toHaveBeenCalled();
  });

  it.each([
    [
      {
        kind: 'kept',
        accountId: ALICE,
        reason: 'rate-limited',
        retryAfterMs: 3000,
      },
      { kind: 'kept', reason: 'rate-limited', retryAfterMs: 3000 },
    ],
    [
      { kind: 'kept', accountId: ALICE, reason: 'cancelled' },
      { kind: 'kept', reason: 'cancelled' },
    ],
    [{ kind: 'unconfirmed', accountId: ALICE }, { kind: 'unconfirmed' }],
  ] as const)(
    'hands %o back to the dialog untouched',
    async (result, outcome) => {
      const test = setup({ result });

      await expect(
        firstValueFrom(
          test.launcher.delete({
            accountId: ALICE,
            erase: true,
            prompts: test.prompts,
          }),
        ),
      ).resolves.toEqual(outcome);
      expect(test.router.navigateByUrl).not.toHaveBeenCalled();
      expect(test.surfaces.closeAll).not.toHaveBeenCalled();
    },
  );

  describe('the provider page', () => {
    it('opens it and removes the account once its token stops working', async () => {
      const test = setup();

      await firstValueFrom(
        test.launcher.openProvider(ALICE, 'https://auth.example.org/account/'),
      );
      expect(test.browser.open).toHaveBeenCalledWith(
        'https://auth.example.org/account/',
      );
      expect(test.matrix.holdServerLogout).toHaveBeenCalledWith(
        ALICE,
        expect.anything(),
      );
      expect(test.workflow.removeDeleted).not.toHaveBeenCalled();

      test.tokenDies();
      await Promise.resolve();

      expect(test.workflow.removeDeleted).toHaveBeenCalledWith(
        ALICE,
        expect.anything(),
      );
      expect(test.toast.show).toHaveBeenCalledOnce();
      expect(test.release).toHaveBeenCalledWith({ deleted: true });
    });

    it('holds once however often the page is opened', async () => {
      const test = setup();

      await firstValueFrom(test.launcher.openProvider(ALICE, 'https://a/'));
      await firstValueFrom(test.launcher.openProvider(ALICE, 'https://a/'));

      expect(test.matrix.holdServerLogout).toHaveBeenCalledOnce();
    });

    it('holds again after the account left the device and came back', async () => {
      const test = setup();
      await firstValueFrom(test.launcher.openProvider(ALICE, 'https://a/'));
      test.wipeHolds();

      await firstValueFrom(test.launcher.openProvider(ALICE, 'https://a/'));

      expect(test.matrix.holdServerLogout).toHaveBeenCalledTimes(2);
    });

    describe('stops reading a dead token as a deletion', () => {
      const KEPT = { deleted: false };

      it('once Check now says the account still exists', async () => {
        const test = setup({
          result: { kind: 'kept', accountId: ALICE, reason: 'still-active' },
        });
        await firstValueFrom(test.launcher.openProvider(ALICE, 'https://a/'));

        await firstValueFrom(test.launcher.checkDeletion(ALICE));

        expect(test.release).toHaveBeenCalledExactlyOnceWith(KEPT);
      });

      it('but not when Check now could not tell', async () => {
        const test = setup({
          result: { kind: 'unconfirmed', accountId: ALICE },
        });
        await firstValueFrom(test.launcher.openProvider(ALICE, 'https://a/'));

        await firstValueFrom(test.launcher.checkDeletion(ALICE));

        expect(test.release).not.toHaveBeenCalled();
      });

      it('when no browser could open the page', async () => {
        const test = setup();
        vi.mocked(test.browser.open).mockReturnValue(of(false));

        await firstValueFrom(test.launcher.openProvider(ALICE, 'https://a/'));

        expect(test.release).toHaveBeenCalledExactlyOnceWith(KEPT);
      });

      it('but not when only a second opening failed', async () => {
        const test = setup();
        await firstValueFrom(test.launcher.openProvider(ALICE, 'https://a/'));
        vi.mocked(test.browser.open).mockReturnValue(of(false));

        await firstValueFrom(test.launcher.openProvider(ALICE, 'https://a/'));
        test.tokenDies();

        expect(test.release).not.toHaveBeenCalledWith(KEPT);
        expect(test.workflow.removeDeleted).toHaveBeenCalledOnce();
      });

      it('15 minutes after the last opening that worked', async () => {
        vi.useFakeTimers({ toFake: ['Date'], now: 0 });
        const test = setup();
        await firstValueFrom(test.launcher.openProvider(ALICE, 'https://a/'));
        vi.mocked(test.browser.open).mockReturnValue(of(false));
        vi.setSystemTime(10 * 60_000);
        await firstValueFrom(test.launcher.openProvider(ALICE, 'https://a/'));

        vi.setSystemTime(16 * 60_000);
        test.tokenDies();

        expect(test.workflow.removeDeleted).not.toHaveBeenCalled();
        expect(test.release).toHaveBeenCalledExactlyOnceWith(KEPT);
      });

      it('when the page fails to open after Settings has closed', () => {
        const test = setup();
        const opening = new Subject<boolean>();
        vi.mocked(test.browser.open).mockReturnValue(opening);
        test.launcher
          .openProvider(ALICE, 'https://a/')
          .subscribe()
          .unsubscribe();

        opening.next(false);

        expect(test.release).toHaveBeenCalledExactlyOnceWith(KEPT);
      });

      it('once the account signed in again', async () => {
        const test = setup();
        await firstValueFrom(test.launcher.openProvider(ALICE, 'https://a/'));

        test.signsInAgain();

        expect(test.release).toHaveBeenCalledExactlyOnceWith(KEPT);
      });

      it('15 minutes after the page was last opened', async () => {
        vi.useFakeTimers({ toFake: ['Date'], now: 0 });
        const test = setup();
        await firstValueFrom(test.launcher.openProvider(ALICE, 'https://a/'));
        vi.setSystemTime(10 * 60_000);
        await firstValueFrom(test.launcher.openProvider(ALICE, 'https://a/'));

        vi.setSystemTime(26 * 60_000);
        test.tokenDies();

        expect(test.workflow.removeDeleted).not.toHaveBeenCalled();
        expect(test.release).toHaveBeenCalledExactlyOnceWith(KEPT);
      });

      it('but not while the last opening is recent', async () => {
        vi.useFakeTimers({ toFake: ['Date'], now: 0 });
        const test = setup();
        await firstValueFrom(test.launcher.openProvider(ALICE, 'https://a/'));
        vi.setSystemTime(10 * 60_000);
        await firstValueFrom(test.launcher.openProvider(ALICE, 'https://a/'));

        vi.setSystemTime(24 * 60_000);
        test.tokenDies();

        expect(test.workflow.removeDeleted).toHaveBeenCalledOnce();
      });
    });

    it('finishes once when Check now and the dead token both notice', async () => {
      const test = setup();
      await firstValueFrom(test.launcher.openProvider(ALICE, 'https://a/'));

      await firstValueFrom(test.launcher.checkDeletion(ALICE));
      test.tokenDies();
      await Promise.resolve();

      expect(test.toast.show).toHaveBeenCalledOnce();
      expect(test.router.navigateByUrl).toHaveBeenCalledOnce();
    });
  });

  it('presents a deletion that settles after it was reported unconfirmed', () => {
    const test = setup();

    test.late.next(deleted(cleanup([])));

    expect(test.surfaces.closeAll).toHaveBeenCalled();
    expect(test.router.navigateByUrl).toHaveBeenCalledWith('/login', {
      replaceUrl: true,
    });
    expect(test.launcher.deletedNotice()).toBe(ALICE);
  });

  it('closes whatever is open when a late deletion settles, on purpose', () => {
    const test = setup();

    test.late.next(deleted(cleanup([BOB])));

    expect(test.surfaces.closeAll).toHaveBeenCalledOnce();
    expect(test.router.navigateByUrl).toHaveBeenCalledWith('/', {
      replaceUrl: true,
    });
    expect(test.toast.show).toHaveBeenCalledWith(
      `${ALICE} was deleted. You’re now using ${BOB}.`,
      expect.objectContaining({ variant: 'success' }),
    );
  });

  it('checks with the server on Check now', async () => {
    const test = setup({
      result: { kind: 'kept', accountId: ALICE, reason: 'still-active' },
    });

    await expect(
      firstValueFrom(test.launcher.checkDeletion(ALICE)),
    ).resolves.toEqual({ kind: 'kept', reason: 'still-active' });
    expect(test.workflow.checkDeletion).toHaveBeenCalledWith(ALICE);
  });
});
