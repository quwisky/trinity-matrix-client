import { Component, ErrorHandler, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import {
  WORKSPACE_SYSTEM_STATUS,
  WorkspaceApplicationSurfaceService,
  type AttentionItem,
  type WorkspaceApplicationSurfaceRequest,
} from '@trinity/application/workspace';
import { TrnAlertService } from '@trinity/components/overlay';
import { ACCOUNT_LIFECYCLE_PORT } from '@trinity/data-access/accounts';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { TrustService } from '@trinity/data-access/trust';
import { render } from '@trinity/testing';
import { MockProvider } from 'ng-mocks';
import { Observable, Subject, NEVER, of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AttentionActionsService } from './attention-actions.service';

const MENTION_HISTORY_LOSS =
  "This also deletes this account's mention history on this device.";

const switching = signal<ReadonlySet<string>>(new Set());
const switchToClassic = vi.fn((userId: string) => {
  switching.set(new Set([userId]));
  return NEVER as Observable<void>;
});
const restartApp = vi.fn((): Observable<void> => NEVER);
const dismissEncryption = vi.fn();
const dismissSignInAgain = vi.fn();
const dismissSlidingSyncLost = vi.fn();
const dismissLimited = vi.fn();
const open = vi.fn((request: WorkspaceApplicationSurfaceRequest) =>
  of({ kind: 'presented' as const, surface: request.surface }),
);
const navigate = vi.fn(() => Promise.resolve(true));
const confirm$ = vi.fn(() => of(true));
const handleError = vi.fn();
let hasMentionHistory: boolean | Observable<boolean> = false;

@Component({ selector: 'trn-attention-actions-dialog', template: '' })
class DialogComponent {
  readonly actions = inject(AttentionActionsService);
}

/** Stands for the rooms page: it provides the service and may show the dialog. */
@Component({
  selector: 'trn-attention-actions-host',
  template: '@if (dialogOpen()) { <trn-attention-actions-dialog /> }',
  providers: [AttentionActionsService],
  imports: [DialogComponent],
})
class HostComponent {
  readonly actions = inject(AttentionActionsService);
  readonly dialogOpen = signal(true);
}

async function renderHost() {
  const { fixture } = await render(HostComponent, {
    providers: [
      { provide: ErrorHandler, useValue: { handleError } },
      {
        provide: ACCOUNT_LIFECYCLE_PORT,
        useValue: {
          hasMentionHistory: () =>
            typeof hasMentionHistory === 'boolean'
              ? of(hasMentionHistory)
              : hasMentionHistory,
        },
      },
      MockProvider(MatrixClientService, {
        activeUserId: signal('@me:hs').asReadonly(),
      }),
      MockProvider(TrustService, {
        activeAccountId: signal<string | null>('@me:hs').asReadonly(),
      }),
      MockProvider(WorkspaceApplicationSurfaceService, { open }),
      MockProvider(Router, { navigate }),
      MockProvider(TrnAlertService, { confirm$ }),
      {
        provide: WORKSPACE_SYSTEM_STATUS,
        useValue: {
          switchingToClassic: switching,
          switchToClassic,
          restartApp,
          dismissEncryption,
          dismissSignInAgain,
          dismissSlidingSyncLost,
          dismissLimited,
        },
      },
    ],
  });
  return {
    fixture,
    host: fixture.componentInstance,
    actions: fixture.componentInstance.actions,
  };
}

beforeEach(() => {
  switching.set(new Set());
  hasMentionHistory = false;
  vi.clearAllMocks();
  confirm$.mockReset().mockReturnValue(of(true));
});

describe('AttentionActionsService', () => {
  describe('encryption', () => {
    it.each([
      ['needs-setup', ['Set up']],
      ['needs-recovery', ['Use recovery key', 'Verify with another device']],
      ['needs-verification', ['Verify with another device']],
      ['setup-elsewhere', ['Security settings']],
    ] as const)('offers the %s actions', async (prompt, labels) => {
      const { actions } = await renderHost();
      expect(actions.encryptionActions(prompt).map((a) => a.label)).toEqual(
        labels,
      );
    });

    it('opens a trust surface for the account on screen', async () => {
      const { actions } = await renderHost();
      actions.runEncryption('unlock');
      actions.runEncryption('verify');
      expect(open).toHaveBeenNthCalledWith(1, {
        surface: { kind: 'trust', flow: 'unlock' },
        context: { accountId: '@me:hs' },
      });
      expect(open).toHaveBeenNthCalledWith(2, {
        surface: { kind: 'trust', flow: 'verify' },
        context: { accountId: '@me:hs' },
      });
    });

    it('sends a verified device to Security settings, never to setup', async () => {
      const { actions } = await renderHost();
      actions.runEncryption('security');
      expect(open).toHaveBeenCalledExactlyOnceWith({
        surface: { kind: 'settings', section: 'security' },
      });
    });
  });

  describe('signInAgain', () => {
    it('opens no second question while the history is read', async () => {
      const history = new Subject<boolean>();
      hasMentionHistory = history;
      const { actions } = await renderHost();

      actions.signInAgain();
      actions.signInAgain();
      history.next(false);

      expect(confirm$).toHaveBeenCalledOnce();
      expect(navigate).toHaveBeenCalledOnce();

      // Asked and answered, so a later press asks again.
      actions.signInAgain();
      history.next(false);
      expect(confirm$).toHaveBeenCalledTimes(2);
    });

    it.each([
      [true, true],
      [false, false],
    ])(
      'the question says the mention history goes only with history (%s)',
      async (hasHistory, says) => {
        hasMentionHistory = hasHistory;
        const { actions } = await renderHost();
        actions.signInAgain();

        const { message } = (
          confirm$.mock.calls as unknown as [{ message: string }][]
        )[0]![0];
        expect(message.includes(MENTION_HISTORY_LOSS)).toBe(says);
      },
    );

    it('says what restoring history needs, and stops on Cancel', async () => {
      confirm$.mockReturnValue(of(false));
      const { actions } = await renderHost();
      actions.signInAgain();

      expect(confirm$).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          message: expect.stringContaining(
            'recovery key or another signed-in device',
          ),
          confirmText: 'Continue',
        }),
      );
      expect(navigate).not.toHaveBeenCalled();
    });

    it('signs the active account in again as a new device once confirmed', async () => {
      const { actions } = await renderHost();
      actions.signInAgain();
      expect(navigate).toHaveBeenCalledExactlyOnceWith(['/login'], {
        queryParams: { reauth: '@me:hs', device: 'new' },
      });
    });
  });

  describe('sliding sync lost', () => {
    it('switches one account to classic sync and shows only that one busy', async () => {
      const { actions } = await renderHost();
      actions.switchToClassic('@me:hs');

      expect(switchToClassic).toHaveBeenCalledExactlyOnceWith('@me:hs');
      expect(actions.switching('@me:hs')).toBe(true);
      expect(actions.switching('@other:hs')).toBe(false);
    });

    it('restarts once and shows it is busy meanwhile', async () => {
      const { actions } = await renderHost();
      actions.restart();
      actions.restart();

      expect(restartApp).toHaveBeenCalledOnce();
      expect(actions.restarting()).toBe(true);
    });

    it('allows Restart again and reports the error when the reload fails', async () => {
      const failure = new Error('reload failed');
      restartApp.mockReturnValueOnce(throwError(() => failure));
      const { actions } = await renderHost();
      actions.restart();

      expect(handleError).toHaveBeenCalledExactlyOnceWith(failure);
      expect(actions.restarting()).toBe(false);
    });

    it('keeps a restart running after the dialog that started it is closed', async () => {
      let unsubscribed = false;
      restartApp.mockReturnValueOnce(
        new Observable<void>(() => () => (unsubscribed = true)),
      );
      const { fixture, host, actions } = await renderHost();
      actions.restart();

      host.dialogOpen.set(false);
      fixture.detectChanges();

      expect(unsubscribed).toBe(false);
      expect(actions.restarting()).toBe(true);
    });
  });

  it('dismiss routes each kind to its systemStatus method', async () => {
    const { actions } = await renderHost();
    const items: AttentionItem[] = [
      { kind: 'encryption', prompt: 'needs-setup', forecast: false },
      { kind: 'sign-in-again', accountId: '@me:hs' },
      { kind: 'sliding-sync-lost', accountId: '@other:hs' },
      { kind: 'limited', message: 'Low storage' },
    ];
    items.forEach((item) => actions.dismiss(item));

    expect(dismissEncryption).toHaveBeenCalledExactlyOnceWith('needs-setup');
    expect(dismissSignInAgain).toHaveBeenCalledOnce();
    expect(dismissSlidingSyncLost).toHaveBeenCalledExactlyOnceWith('@other:hs');
    expect(dismissLimited).toHaveBeenCalledOnce();
  });
});
