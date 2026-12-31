import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router } from '@angular/router';
import { fireEvent, render, screen, within } from '@trinity/testing';
import {
  TrustOperationError,
  TrustService,
  TrustUnfinishedWorkService,
  type TrustStatus,
} from '@trinity/data-access/trust';
import {
  TrnAlertService,
  TrnDialogRef,
  type TrnAlertChoice,
} from '@trinity/components/overlay';
import { ExternalBrowserService } from '@trinity/platform-native';
import { MockProvider } from 'ng-mocks';
import { Observable, Subject, firstValueFrom, of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EncryptionUnlockPage } from './encryption-unlock.page';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';

interface RenderOptions {
  /** Value `TrustService.recoverWithKey` returns when invoked. */
  recover?: Observable<void>;
  /** `returnTo` query param on the routed page. */
  returnTo?: string | null;
  asModal?: boolean;
  /** Arrive with the reset already offered (Settings' lost-key door). */
  offerReset?: boolean;
  /** What `TrustService.resetRecovery` returns. */
  reset?: Observable<string>;
  /** What the user types into the type-to-confirm prompt (null = cancelled). */
  typed?: string | null;
  /** What the "are you sure you want to close" guard resolves to. */
  confirmClose?: boolean;
  /** The Account's trust status; defaults to an Account with recovery. */
  status?: TrustStatus;
  /** A verified device whose identity's keys, and recovery, live on another device. */
  setupElsewhere?: boolean;
  /** The Account on screen when the page is built. */
  active?: string;
  /** The Account the opener named: the dialog input. */
  requestedAccountId?: string;
  /** The Account the opener named: `account` query param on the routed page. */
  account?: string | null;
  /** This device is already verified, so the key is only fetching its missing keys. */
  verified?: boolean;
  /** This device holds the keys that sign other people. */
  canSign?: boolean;
}

/** Renders the page with mocked DI and returns the fixture + mocked deps. */
async function renderPage(options: RenderOptions = {}) {
  const {
    recover,
    returnTo = null,
    asModal,
    offerReset,
    reset,
    typed,
    confirmClose = true,
    status = 'needs-recovery',
    setupElsewhere = false,
    active = '@me:hs',
    requestedAccountId,
    account = null,
    verified = false,
    canSign = false,
  } = options;
  // The type-to-confirm gate and the password prompt both go through prompt$(); the
  // first call is the gate, any later one is the password.
  const prompt = vi.fn();
  prompt.mockReturnValueOnce(of(typed ?? null)).mockReturnValue(of('pw'));
  const confirm = vi.fn(() => of(confirmClose));
  const choose = vi.fn(() => of<TrnAlertChoice>('confirm'));
  // Writable so a test can move the live status while the page is open.
  const liveStatus = signal<TrustStatus>(status);
  const liveSetupElsewhere = signal(setupElsewhere);
  // Writable so a test can switch account under the open screen.
  const activeAccountId = signal<string | null>(active);
  const result = await render(EncryptionUnlockPage, {
    inputs: {
      ...(asModal === undefined ? {} : { asModal }),
      ...(offerReset === undefined ? {} : { offerReset }),
      ...(requestedAccountId === undefined ? {} : { requestedAccountId }),
    },
    providers: [
      provideI18nTesting(['common', 'crypto']),
      MockProvider(TrustService, {
        status: liveStatus.asReadonly(),
        recoverySetupElsewhere: liveSetupElsewhere.asReadonly(),
        activeAccountId: activeAccountId.asReadonly(),
        thisDeviceVerified: signal(verified),
        canSignUsers: signal(canSign),
      }),
      MockProvider(Router),
      MockProvider(ActivatedRoute, {
        snapshot: {
          queryParamMap: {
            get: (key: string) =>
              ({ returnTo, account })[key as 'returnTo' | 'account'] ?? null,
          },
        },
      } as never),
      MockProvider(TrnDialogRef),
      MockProvider(TrnAlertService, {
        prompt$: prompt,
        confirm$: confirm,
        choose$: choose,
      }),
      MockProvider(ExternalBrowserService, { open: vi.fn(() => of(true)) }),
    ],
  });

  const crypto = TestBed.inject(TrustService);
  const router = TestBed.inject(Router);
  const dialogRef = TestBed.inject(TrnDialogRef);
  if (recover) {
    vi.mocked(crypto.recoverWithKey).mockReturnValue(recover);
  }
  vi.mocked(crypto.resetRecovery).mockReturnValue(reset ?? of('EsTNew'));

  const externalBrowser = TestBed.inject(ExternalBrowserService);
  return {
    ...result,
    crypto,
    router,
    dialogRef,
    prompt,
    confirm,
    choose,
    externalBrowser,
    liveStatus,
    liveSetupElsewhere,
    activeAccountId,
  };
}

/** Let the reset's async provider lookup settle (firstValueFrom + its own awaits). */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const providerActionRequired = () =>
  new TrustOperationError(
    'reset-recovery',
    'provider-action-required',
    'open-provider',
    'Your identity provider must complete this Trust change.',
  );

const resetCancelled = () =>
  new TrustOperationError(
    'reset-recovery',
    'cancelled',
    'none',
    'The Trust change was cancelled.',
  );

/** Queries for the modal-only Close control. */
function closeButton(): HTMLElement | null {
  return screen.queryByTestId('dialog-close');
}

describe('EncryptionUnlockPage', () => {
  it('is unfinished work from showing a new recovery key until it is confirmed as saved', async () => {
    const { fixture } = await renderPage({
      typed: 'RESET',
      reset: of('EsTBrandNew'),
    });
    const unfinished = TestBed.inject(TrustUnfinishedWorkService);
    expect(unfinished.pending()).toBe(false);

    fixture.componentInstance.resetRecovery();
    expect(unfinished.pending()).toBe(true);

    fixture.componentInstance.finishReset();
    expect(unfinished.pending()).toBe(false);
  });

  beforeEach(() => vi.clearAllMocks());

  it('recovers with the trimmed key and navigates to rooms', async () => {
    const { fixture, crypto, router } = await renderPage({
      recover: of(undefined),
    });

    fixture.componentInstance.unlockForm.recoveryKey().value.set('  my-key  ');
    fixture.componentInstance.unlock();

    expect(crypto.recoverWithKey).toHaveBeenCalledWith('my-key');
    expect(router.navigateByUrl).toHaveBeenCalledWith('/rooms', {
      replaceUrl: true,
    });
    expect(fixture.componentInstance.unlockForm.recoveryKey().value()).toBe(''); // cleared from memory
  });

  it('returns to the launch route (returnTo) on success when routed', async () => {
    const { fixture, router } = await renderPage({
      recover: of(undefined),
      returnTo: '/settings',
    });

    fixture.componentInstance.unlockForm.recoveryKey().value.set('my-key');
    fixture.componentInstance.unlock();

    expect(router.navigateByUrl).toHaveBeenCalledWith('/settings', {
      replaceUrl: true,
    });
  });

  it('does nothing for a blank key', async () => {
    const { fixture, crypto } = await renderPage();

    fixture.componentInstance.unlockForm.recoveryKey().value.set('   ');
    fixture.componentInstance.unlock();

    expect(crypto.recoverWithKey).not.toHaveBeenCalled();
  });

  it('submits on Enter once, but not on the Enter that confirms an input method', async () => {
    const { crypto, fixture } = await renderPage({ recover: new Subject() });
    const input = screen.getByTestId('recovery-key-input');
    fireEvent.input(input, { target: { value: 'EsTc key' } });
    await fixture.whenStable();

    // WebKit's order: the confirming keydown carries keyCode 229, then a plain keyup.
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 });
    fireEvent.keyUp(input, { key: 'Enter' });
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    fireEvent.keyDown(input, { key: 'Enter', repeat: true });
    expect(crypto.recoverWithKey).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.keyUp(input, { key: 'Enter' });
    expect(crypto.recoverWithKey).toHaveBeenCalledExactlyOnceWith('EsTc key');
  });

  it('surfaces an incorrect-key error and stays on the page', async () => {
    const { fixture, router } = await renderPage({
      recover: throwError(() => new Error('That recovery key is incorrect.')),
    });

    fixture.componentInstance.unlockForm.recoveryKey().value.set('bad-key');
    fixture.componentInstance.unlock();
    fixture.detectChanges();

    expect(fixture.componentInstance.error()).toBe(
      'That recovery key is incorrect.',
    );
    expect(router.navigateByUrl).not.toHaveBeenCalled();
  });

  it('dismisses its own modal (and emits close) on success when modal', async () => {
    const { fixture, router, dialogRef } = await renderPage({
      recover: of(undefined),
      asModal: true,
    });
    let closed = false;
    fixture.componentInstance.closed.subscribe(() => (closed = true));

    fixture.componentInstance.unlockForm.recoveryKey().value.set('my-key');
    fixture.componentInstance.unlock();

    expect(closed).toBe(true);
    expect(router.navigateByUrl).not.toHaveBeenCalled();
    expect(dialogRef.close).toHaveBeenCalled();
  });

  describe('when another account becomes active', () => {
    it('closes the dialog and forgets the typed recovery key', async () => {
      const { fixture, dialogRef, activeAccountId } = await renderPage({
        asModal: true,
      });
      fixture.componentInstance.unlockForm.recoveryKey().value.set('my-key');

      activeAccountId.set('@other:hs');
      fixture.detectChanges();

      expect(fixture.componentInstance.unlockForm.recoveryKey().value()).toBe(
        '',
      );
      expect(dialogRef.close).toHaveBeenCalled();
    });

    it('keeps the dialog open while it shows a new recovery key', async () => {
      const { fixture, dialogRef, activeAccountId } = await renderPage({
        asModal: true,
        typed: 'RESET',
        reset: of('EsTBrandNew'),
      });
      fixture.componentInstance.resetRecovery();

      activeAccountId.set('@other:hs');
      fixture.detectChanges();

      expect(dialogRef.close).not.toHaveBeenCalled();
      expect(fixture.componentInstance.newRecoveryKey()).toBe('EsTBrandNew');
      // The key now sits over another Account's screen, so it says whose it is.
      expect(
        screen.getByTestId('recovery-key-account').textContent?.trim(),
      ).toBe('This recovery key is for @me:hs.');
    });

    it('keeps the dialog open while a reset is running', async () => {
      const { fixture, dialogRef, activeAccountId } = await renderPage({
        asModal: true,
        typed: 'RESET',
        reset: new Observable<string>(() => undefined),
      });
      fixture.componentInstance.resetRecovery();

      activeAccountId.set('@other:hs');
      fixture.detectChanges();

      expect(dialogRef.close).not.toHaveBeenCalled();
    });

    it('forgets the typed recovery key on the routed page without navigating', async () => {
      const { fixture, router, activeAccountId } = await renderPage();
      fixture.componentInstance.unlockForm.recoveryKey().value.set('my-key');

      activeAccountId.set('@other:hs');
      fixture.detectChanges();

      expect(fixture.componentInstance.unlockForm.recoveryKey().value()).toBe(
        '',
      );
      expect(router.navigateByUrl).not.toHaveBeenCalled();
    });

    it('does not unlock with a key typed after the switch', async () => {
      const { fixture, crypto, activeAccountId } = await renderPage({
        recover: of(undefined),
      });
      activeAccountId.set('@other:hs');
      fixture.detectChanges();

      fixture.componentInstance.unlockForm.recoveryKey().value.set('my-key');
      fixture.componentInstance.unlock();

      expect(crypto.recoverWithKey).not.toHaveBeenCalled();
      expect(fixture.componentInstance.unlockForm.recoveryKey().value()).toBe(
        '',
      );
      expect(fixture.componentInstance.error()).toBe(
        'Nothing was unlocked: you switched account while this was open.',
      );
    });
  });

  // The dialog's code is loaded after the press, so the page can be built once another
  // Account is already on screen. The opener names the Account the user was looking at.
  describe('built after the account that asked left the screen', () => {
    it('opens no confirmation and resets nothing in the dialog', async () => {
      const { crypto, prompt, dialogRef } = await renderPage({
        asModal: true,
        offerReset: true,
        typed: 'RESET',
        requestedAccountId: '@me:hs',
        active: '@other:hs',
      });
      await flush();

      expect(prompt).not.toHaveBeenCalled();
      expect(crypto.resetRecovery).not.toHaveBeenCalled();
      expect(dialogRef.close).toHaveBeenCalled();
    });

    it('opens no confirmation and says why on the routed page', async () => {
      const { fixture, crypto, prompt } = await renderPage({
        offerReset: true,
        typed: 'RESET',
        account: '@me:hs',
        active: '@other:hs',
      });
      await flush();

      expect(prompt).not.toHaveBeenCalled();
      expect(crypto.resetRecovery).not.toHaveBeenCalled();
      expect(fixture.componentInstance.error()).toBe(
        'Nothing was reset: you switched account while this was open.',
      );
    });

    it('does not unlock the account on screen with a key', async () => {
      const { fixture, crypto } = await renderPage({
        recover: of(undefined),
        account: '@me:hs',
        active: '@other:hs',
      });

      fixture.componentInstance.unlockForm.recoveryKey().value.set('my-key');
      fixture.componentInstance.unlock();

      expect(crypto.recoverWithKey).not.toHaveBeenCalled();
    });

    it('offers the reset when the account the opener named is still on screen', async () => {
      const { prompt, dialogRef } = await renderPage({
        asModal: true,
        offerReset: true,
        typed: null,
        requestedAccountId: '@me:hs',
      });
      await flush();

      expect(prompt).toHaveBeenCalledOnce();
      expect(dialogRef.close).not.toHaveBeenCalled();
    });
  });

  it('names the account in the type-to-confirm gate', async () => {
    const { fixture, prompt } = await renderPage({ typed: null });

    fixture.componentInstance.resetRecovery();

    expect(prompt.mock.calls[0][0].message).toBe(
      [
        'This resets the identity of @me:hs.',
        'Your message backup on the server is deleted. Messages your devices cannot already read stay unreadable — forever.',
        'Your other devices lose their verified status and must be verified again. They stay signed in.',
        "People you verified must be verified again too. Until then, your messages in encrypted rooms with them won't send.",
        'You get a new recovery key. Save it.',
        'Type RESET to confirm.',
      ].join('\n\n'),
    );
  });

  it('leaves the routed page for where it was opened from, without a key', async () => {
    const { crypto, router } = await renderPage({
      returnTo: '/encryption/confirm',
    });

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    expect(router.navigateByUrl).toHaveBeenCalledWith('/encryption/confirm', {
      replaceUrl: true,
    });
    expect(crypto.recoverWithKey).not.toHaveBeenCalled();
  });

  it('keeps the recovery key from a browser’s cloud spell check', async () => {
    await renderPage();

    expect(screen.getByTestId('recovery-key-input')).toHaveAttribute(
      'spellcheck',
      'false',
    );
  });

  it('renders the dialog’s Close control only in modal mode', async () => {
    const { fixture, container } = await renderPage();
    expect(closeButton()).toBeNull();

    fixture.componentRef.setInput('asModal', true);
    fixture.detectChanges();
    expect(closeButton()).not.toBeNull();

    expect(container.querySelector('.crypto-modal')).toBeNull();
    expect(
      within(screen.getByTestId('dialog-surface')).getByRole('heading', {
        level: 2,
        name: 'Verify this device',
      }),
    ).toBeTruthy();
  });

  describe('losing the recovery key', () => {
    it('accepts the word regardless of case or surrounding space', async () => {
      const { fixture, crypto } = await renderPage({ typed: '  reset  ' });

      await fixture.componentInstance.resetRecovery();

      expect(crypto.resetRecovery).toHaveBeenCalledOnce();
    });

    it('resets nothing when another account became active while the confirmation was open', async () => {
      const { fixture, crypto, prompt, activeAccountId } = await renderPage();
      const typed = new Subject<string | null>();
      prompt.mockReset();
      prompt.mockReturnValueOnce(typed);

      fixture.componentInstance.resetRecovery();
      // A notification click switches account under the open dialog.
      activeAccountId.set('@other:hs');
      typed.next('RESET');

      expect(crypto.resetRecovery).not.toHaveBeenCalled();
      expect(fixture.componentInstance.error()).toBe(
        'Nothing was reset: you switched account while this was open.',
      );
    });

    it('resets nothing when Reset is pressed after another account became active', async () => {
      // Opened for one account and left open; the switch lands before Reset is pressed.
      const { fixture, crypto, prompt, activeAccountId } = await renderPage({
        typed: 'RESET',
      });

      activeAccountId.set('@other:hs');
      fixture.detectChanges();
      fixture.componentInstance.resetRecovery();

      expect(prompt).not.toHaveBeenCalled();
      expect(crypto.resetRecovery).not.toHaveBeenCalled();
      expect(fixture.componentInstance.error()).toBe(
        'Nothing was reset: you switched account while this was open.',
      );
    });

    it('withdraws the confirmation when the page itself goes away, as a switch does on a phone', async () => {
      const { fixture, prompt } = await renderPage();
      prompt.mockReset();
      prompt.mockReturnValueOnce(new Subject<string | null>());
      fixture.componentInstance.resetRecovery();
      let withdrawn = false;
      (prompt.mock.calls[0][0].closeWhen as Observable<unknown>).subscribe(
        () => (withdrawn = true),
      );

      fixture.destroy();

      expect(withdrawn).toBe(true);
    });

    it('withdraws the confirmation when another account becomes active', async () => {
      const { fixture, prompt, activeAccountId } = await renderPage();
      prompt.mockReset();
      prompt.mockReturnValueOnce(new Subject<string | null>());
      fixture.componentInstance.resetRecovery();
      let withdrawn = false;
      (prompt.mock.calls[0][0].closeWhen as Observable<unknown>).subscribe(
        () => (withdrawn = true),
      );
      fixture.detectChanges();
      expect(withdrawn).toBe(false);

      activeAccountId.set('@other:hs');
      fixture.detectChanges();

      expect(withdrawn).toBe(true);
    });

    it('resets the account the screen was opened for, and names it in the password prompt', async () => {
      const { fixture, crypto, prompt } = await renderPage({
        typed: 'RESET',
        reset: new Observable<string>(() => undefined),
      });

      fixture.componentInstance.resetRecovery();
      expect(crypto.resetRecovery).toHaveBeenCalledWith(
        '@me:hs',
        expect.any(Function),
        expect.any(Function),
      );
      const askPassword = vi.mocked(crypto.resetRecovery).mock.calls[0][1];
      await askPassword('@me:hs');

      expect(prompt.mock.calls[1][0].message).toBe(
        'Enter the password for @me:hs to reset your identity.',
      );
    });

    it('closes the password prompt when another account becomes active', async () => {
      const { fixture, crypto, prompt, activeAccountId } = await renderPage({
        typed: 'RESET',
        reset: new Observable<string>(() => undefined),
      });
      fixture.componentInstance.resetRecovery();
      prompt.mockReturnValue(new Subject<string | null>());
      void vi.mocked(crypto.resetRecovery).mock.calls[0][1]('@me:hs');
      let withdrawn = false;
      (prompt.mock.calls[1][0].closeWhen as Observable<unknown>).subscribe(
        () => (withdrawn = true),
      );
      fixture.detectChanges();
      expect(withdrawn).toBe(false);

      activeAccountId.set('@other:hs');
      fixture.detectChanges();

      expect(withdrawn).toBe(true);
    });

    it('stays open and refuses another reset once a reset ended after the switch', async () => {
      const reset = new Subject<string>();
      const { fixture, crypto, prompt, dialogRef, activeAccountId } =
        await renderPage({ asModal: true, typed: 'RESET', reset });
      fixture.componentInstance.resetRecovery();
      activeAccountId.set('@other:hs');
      fixture.detectChanges();

      reset.error(
        new TrustOperationError(
          'reset-recovery',
          'stale-state',
          'none',
          'Nothing was reset: you switched account while this was open.',
        ),
      );
      await flush();
      fixture.detectChanges();

      // The dialog is what tells the user their reset did not happen.
      expect(dialogRef.close).not.toHaveBeenCalled();
      expect(screen.getByTestId('unlock-error').textContent).toContain(
        'Nothing was reset: you switched account while this was open.',
      );

      fixture.componentInstance.resetRecovery();

      expect(prompt).toHaveBeenCalledOnce();
      expect(crypto.resetRecovery).toHaveBeenCalledOnce();
    });

    it('works again once the original account is back on screen', async () => {
      const { fixture, crypto, prompt, activeAccountId } = await renderPage({
        recover: of(undefined),
        typed: null,
      });
      activeAccountId.set('@other:hs');
      fixture.detectChanges();
      fixture.componentInstance.resetRecovery();
      expect(prompt).not.toHaveBeenCalled();

      activeAccountId.set('@me:hs');
      fixture.detectChanges();
      fixture.componentInstance.resetRecovery();
      fixture.componentInstance.unlockForm.recoveryKey().value.set('my-key');
      fixture.componentInstance.unlock();

      expect(prompt).toHaveBeenCalledOnce();
      expect(crypto.recoverWithKey).toHaveBeenCalledWith('my-key');
    });

    it('warns about the cost before doing it', async () => {
      // The three consequences are the deliverable as much as the code is: a user
      // cannot discover any of them afterwards.
      const { fixture, prompt } = await renderPage({ typed: 'RESET' });

      await fixture.componentInstance.resetRecovery();

      const message = prompt.mock.calls[0][0].message as string;
      expect(message).toContain('backup on the server is deleted');
      expect(message).toContain('lose their verified status');
      expect(message).toContain('new recovery key');
      expect(prompt.mock.calls[0][0].variant).toBe('danger');
      // Named like the doors that lead here, so the user knows it is the same action.
      expect(prompt.mock.calls[0][0].header).toBe('Reset your identity');
      expect(prompt.mock.calls[0][0].confirmText).toBe('Reset identity');
    });

    it('shows the new key once, and only releases Done once it is saved', async () => {
      const { fixture } = await renderPage({
        typed: 'RESET',
        reset: of('EsTBrandNew'),
      });

      await fixture.componentInstance.resetRecovery();
      fixture.detectChanges();

      const el = fixture.nativeElement as HTMLElement;
      expect(
        el.querySelector('[data-testid="recovery-key"]')?.textContent,
      ).toContain('EsTBrandNew');
      const done = el.querySelector<HTMLButtonElement>(
        '[data-testid="reset-done"]',
      );
      expect(done?.disabled).toBe(true);

      el.querySelector<HTMLElement>(
        '[data-testid="recovery-key-saved"] input[role="checkbox"]',
      )?.click();
      fixture.detectChanges();
      expect(
        el.querySelector<HTMLButtonElement>('[data-testid="reset-done"]')
          ?.disabled,
      ).toBe(false);
    });

    it('shows the new key when the reset fails after minting it', async () => {
      // The account may already use this key while its status reads ready, so the page
      // is the only place the user can still get it.
      const { fixture } = await renderPage({
        typed: 'RESET',
        reset: throwError(
          () =>
            new TrustOperationError(
              'reset-recovery',
              'partial-update',
              'review-security-settings',
              'Your identity was reset, but recovery was not fully set up. Save this recovery key now.',
              undefined,
              true,
              'EsTPartial',
            ),
        ),
      });

      fixture.componentInstance.resetRecovery();
      await flush();
      fixture.detectChanges();

      expect(fixture.nativeElement.textContent).toContain('EsTPartial');
      expect(screen.getByTestId('reset-done')).toBeTruthy();
      expect(screen.getByTestId('unlock-error').textContent).toContain(
        'Save this recovery key now.',
      );
    });

    it('explains rather than deep-linking when the provider does not offer it', async () => {
      // Sending someone to a page that cannot do the thing they came for is worse
      // than telling them their provider has to.
      const { fixture, externalBrowser } = await renderPage({
        typed: 'RESET',
        reset: throwError(providerActionRequired),
      });

      await fixture.componentInstance.resetRecovery();
      await flush();
      fixture.detectChanges();

      expect(fixture.componentInstance.error()).toContain(
        'identity provider has to reset your identity',
      );
      expect(externalBrowser.open).not.toHaveBeenCalled();
    });

    it('leaves an ordinary failure’s message alone', async () => {
      // Only the no-password-stage case means "go to your provider". A wrong password
      // or a dropped connection must keep the message it already produced.
      const { fixture, externalBrowser } = await renderPage({
        typed: 'RESET',
        reset: throwError(() => new Error('server exploded')),
      });

      await fixture.componentInstance.resetRecovery();
      await flush();

      expect(externalBrowser.open).not.toHaveBeenCalled();
      expect(fixture.componentInstance.error()).toContain('server exploded');
    });
  });

  describe('for an account without a password', () => {
    const URL = 'https://hs/auth/m.login.sso/fallback/web?session=s';
    /** Starts a reset and returns the confirmation it hands to Trust. */
    async function confirmation() {
      const page = await renderPage({
        typed: 'RESET',
        reset: new Observable<string>(() => undefined),
      });
      page.fixture.componentInstance.resetRecovery();
      const [[, , confirmInBrowser]] = vi.mocked(page.crypto.resetRecovery).mock
        .calls;
      const asked = () =>
        [...page.confirm.mock.calls, ...page.choose.mock.calls].map(
          ([opts]: unknown[]) =>
            opts as { message: string; confirmText: string },
        );
      return { ...page, confirmInBrowser, asked };
    }

    it('opens the page, then waits for the person to say they confirmed there', async () => {
      const { confirmInBrowser, externalBrowser, asked } = await confirmation();

      await expect(
        confirmInBrowser({ url: URL, pending: false }),
      ).resolves.toBe(true);

      expect(externalBrowser.open).toHaveBeenCalledExactlyOnceWith(URL);
      expect(asked().map((o) => [o.message, o.confirmText])).toEqual([
        [
          'The reset of @me:hs has to be confirmed in your browser. When you have finished, come back here.',
          'Open confirmation page',
        ],
        [
          'When you have confirmed in your browser, select Reset identity.',
          'Reset identity',
        ],
      ]);
    });

    it('says so when the confirmation has not arrived, without opening the page again', async () => {
      const { confirmInBrowser, externalBrowser, asked } = await confirmation();

      await confirmInBrowser({ url: URL, pending: true });

      expect(externalBrowser.open).not.toHaveBeenCalled();
      expect(asked().map((o) => o.message)).toEqual([
        'Your confirmation hasn’t arrived yet. Finish it in your browser, then try again.',
      ]);
    });

    it.each([false, true])(
      'opens the page again when asked, with the confirmation missing: %s',
      async (pending) => {
        const { confirmInBrowser, externalBrowser, choose } =
          await confirmation();
        choose.mockReturnValueOnce(of('alternative'));

        await expect(confirmInBrowser({ url: URL, pending })).resolves.toBe(
          true,
        );

        expect(externalBrowser.open).toHaveBeenCalledTimes(pending ? 1 : 2);
        expect(choose).toHaveBeenCalledWith(
          expect.objectContaining({
            alternativeText: 'Open confirmation page',
          }),
        );
      },
    );

    it('says so when the browser did not open, and offers it again', async () => {
      const { confirmInBrowser, externalBrowser, confirm, choose } =
        await confirmation();
      vi.mocked(externalBrowser.open).mockReturnValueOnce(of(false));

      await expect(
        confirmInBrowser({ url: URL, pending: false }),
      ).resolves.toBe(true);

      expect(confirm).toHaveBeenLastCalledWith(
        expect.objectContaining({
          message:
            'Trinity Chat couldn’t open the page in your browser. Try again.',
          confirmText: 'Open confirmation page',
        }),
      );
      expect(externalBrowser.open).toHaveBeenCalledTimes(2);
      expect(choose).toHaveBeenCalledOnce();
    });

    it('is cancelled by the person, and by an account switch', async () => {
      const { confirmInBrowser, confirm, externalBrowser, ...page } =
        await confirmation();
      confirm.mockReturnValueOnce(of(false));
      await expect(
        confirmInBrowser({ url: URL, pending: false }),
      ).resolves.toBe(false);
      expect(externalBrowser.open).not.toHaveBeenCalled();

      confirm.mockReturnValue(new Subject<boolean>());
      const open = confirmInBrowser({ url: URL, pending: false });
      page.activeAccountId.set('@other:hs');
      page.fixture.detectChanges();
      await expect(open).resolves.toBe(false);
    });
  });

  describe('closing without losing something', () => {
    it('asks before discarding a key that is only shown once', async () => {
      const { fixture, confirm, dialogRef } = await renderPage({
        asModal: true,
        typed: 'RESET',
        reset: of('EsTBrandNew'),
        confirmClose: false,
      });
      await fixture.componentInstance.resetRecovery();
      fixture.detectChanges();

      await fixture.componentInstance.close();

      expect(confirm).toHaveBeenCalledOnce();
      expect(dialogRef.close).not.toHaveBeenCalled();
      expect(fixture.componentInstance.newRecoveryKey()).toBe('EsTBrandNew');
    });

    it('closes anyway when the user insists', async () => {
      const { fixture, dialogRef } = await renderPage({
        asModal: true,
        typed: 'RESET',
        reset: of('EsTBrandNew'),
        confirmClose: true,
      });
      await fixture.componentInstance.resetRecovery();
      fixture.detectChanges();

      await fixture.componentInstance.close();

      expect(dialogRef.close).toHaveBeenCalled();
    });

    it('asks while a reset is still running, since closing cannot stop it', async () => {
      // Unsubscribing does not abort the promise: the SDK finishes and emits the only
      // copy of the new key into a subscriber that is gone.
      const { fixture, confirm, dialogRef } = await renderPage({
        asModal: true,
        typed: 'RESET',
        reset: new Observable<string>(() => undefined), // never settles
        confirmClose: false,
      });
      void fixture.componentInstance.resetRecovery();
      await flush();
      expect(fixture.componentInstance.busy()).toBe(true);

      await fixture.componentInstance.close();

      expect(confirm).toHaveBeenCalledOnce();
      expect(dialogRef.close).not.toHaveBeenCalled();
    });

    it('leaves the Close control ENABLED throughout', async () => {
      // The desktop dialog opens with disableClose, so this is the only way out —
      // disabling it would trap the user behind a reset that never settles.
      const { fixture } = await renderPage({
        asModal: true,
        typed: 'RESET',
        reset: new Observable<string>(() => undefined),
      });
      void fixture.componentInstance.resetRecovery();
      await flush();
      fixture.detectChanges();

      expect(closeButton()).toBeEnabled();
    });

    it('stays put if the question itself cannot be asked', async () => {
      // Failing towards staying loses nothing that cannot be retried; failing towards
      // leaving loses a key that is shown once.
      const { fixture, confirm } = await renderPage({
        asModal: true,
        typed: 'RESET',
        reset: of('EsTBrandNew'),
      });
      await fixture.componentInstance.resetRecovery();
      confirm.mockReturnValue(
        throwError(() => new Error('no overlay container')),
      );

      await expect(
        firstValueFrom(fixture.componentInstance.confirmLeave()),
      ).resolves.toBe(false);
    });

    it('closes without asking when there is nothing to lose', async () => {
      const { fixture, confirm, dialogRef } = await renderPage({
        asModal: true,
      });

      await fixture.componentInstance.close();

      expect(confirm).not.toHaveBeenCalled();
      expect(dialogRef.close).toHaveBeenCalled();
    });
  });

  describe('telling the two operations apart', () => {
    it('does not call an ordinary unlock a reset', async () => {
      // `busy` is shared with unlock(), so a guard keyed off it tells someone who is
      // simply entering their key that an encryption reset is in progress.
      const { fixture, confirm, dialogRef } = await renderPage({
        asModal: true,
        recover: new Observable<void>(() => undefined), // never settles
      });
      fixture.componentInstance.unlockForm().value.set({ recoveryKey: 'EsTx' });
      fixture.componentInstance.unlock();
      await flush();
      expect(fixture.componentInstance.busy()).toBe(true);

      await fixture.componentInstance.close();

      expect(confirm).not.toHaveBeenCalled();
      expect(dialogRef.close).toHaveBeenCalled();
    });

    it('says which operation the spinner is for', async () => {
      const { fixture } = await renderPage({
        typed: 'RESET',
        reset: new Observable<string>(() => undefined),
      });
      expect(fixture.componentInstance.progressKey()).toBe(
        'crypto.unlock.unlocking',
      );

      void fixture.componentInstance.resetRecovery();
      await flush();

      expect(fixture.componentInstance.progressKey()).toBe(
        'crypto.unlock.resetting',
      );
    });

    it('titles the page for what it is showing', async () => {
      const { fixture } = await renderPage({
        typed: 'RESET',
        reset: of('EsTBrandNew'),
      });
      expect(fixture.componentInstance.titleKey()).toBe(
        'crypto.unlock.title.verifyDevice',
      );

      await fixture.componentInstance.resetRecovery();

      expect(fixture.componentInstance.titleKey()).toBe(
        'crypto.unlock.title.identityReset',
      );
    });
  });

  describe('an Account with no recovery key to enter', () => {
    it('asks for the recovery key when the Account has recovery', async () => {
      await renderPage({ status: 'needs-recovery' });

      expect(screen.getByTestId('recovery-key-input')).toBeTruthy();
      // A quiet door to the same reset as "Reset my identity", so it shares the danger tone.
      expect(screen.getByTestId('reset-recovery').getAttribute('variant')).toBe(
        'danger',
      );
      expect(screen.queryByTestId('reset-identity-intro')).toBeNull();
      expect(screen.queryByTestId('reset-identity')).toBeNull();
      expect(screen.getByText(/Enter the recovery key you saved/)).toBeTruthy();
    });

    it.each([
      ['an unverified device', { status: 'needs-verification' as const }],
      [
        'a verified device without the keys',
        { status: 'needs-setup' as const, setupElsewhere: true },
      ],
    ])(
      'offers only the reset, and claims no recovery key, for %s',
      async (_label, state) => {
        const { fixture, crypto } = await renderPage({
          ...state,
          offerReset: true,
          typed: null,
        });
        await flush();
        fixture.detectChanges();

        // The gate was cancelled; what is left must not ask for a key that never existed.
        expect(screen.queryByTestId('recovery-key-input')).toBeNull();
        expect(screen.queryByTestId('unlock-submit')).toBeNull();
        expect(screen.queryByTestId('reset-recovery')).toBeNull();
        expect(
          screen.queryByText(/Enter the recovery key you saved/),
        ).toBeNull();
        expect(
          screen.getByTestId('reset-identity-intro').textContent,
        ).toContain('set up on another device without a recovery key');
        expect(fixture.componentInstance.titleKey()).toBe(
          'crypto.unlock.title.resetIdentity',
        );
        expect(crypto.resetRecovery).not.toHaveBeenCalled();
      },
    );

    // This device's view of secret storage can lag: setup may just have said a key exists.
    it('keeps the key form, beside the reset, for an Account that needs setup', async () => {
      await renderPage({ status: 'needs-setup' });

      expect(screen.getByTestId('recovery-key-input')).toBeTruthy();
      expect(screen.getByTestId('reset-recovery')).toBeTruthy();
    });

    it('keeps the key form while a reset moves the live status', async () => {
      // Mid-reset the 4S pointer is parked and a new identity published, so the live
      // status passes through readings that would otherwise flip the page's copy.
      const reset = new Subject<string>();
      const { fixture, liveStatus, liveSetupElsewhere } = await renderPage({
        status: 'needs-recovery',
        typed: 'RESET',
        reset,
      });
      void fixture.componentInstance.resetRecovery();
      await flush();
      expect(fixture.componentInstance.resetting()).toBe(true);

      liveStatus.set('needs-verification');
      liveSetupElsewhere.set(true);
      fixture.detectChanges();

      expect(fixture.componentInstance.identityWithoutRecovery()).toBe(false);
      expect(fixture.componentInstance.titleKey()).toBe(
        'crypto.unlock.title.verifyDevice',
      );

      reset.error(resetCancelled());
      await flush();

      // Once the reset is over the page follows the live status again.
      expect(fixture.componentInstance.identityWithoutRecovery()).toBe(true);
    });

    it('keeps the reset-only copy while a reset moves the live status', async () => {
      const { fixture, liveStatus } = await renderPage({
        status: 'needs-verification',
        typed: 'RESET',
        reset: new Observable<string>(() => undefined), // never settles
      });
      void fixture.componentInstance.resetRecovery();
      await flush();

      liveStatus.set('needs-recovery');
      fixture.detectChanges();

      expect(fixture.componentInstance.identityWithoutRecovery()).toBe(true);
      expect(fixture.componentInstance.titleKey()).toBe(
        'crypto.unlock.title.resetIdentity',
      );
    });

    it('runs the same confirmed reset from its own button', async () => {
      const { crypto, prompt } = await renderPage({
        status: 'needs-verification',
        typed: 'RESET',
      });

      screen.getByTestId('reset-identity').click();
      await flush();

      expect(prompt.mock.calls[0][0].variant).toBe('danger');
      expect(crypto.resetRecovery).toHaveBeenCalledOnce();
    });
  });

  describe('arriving from a door that promised the reset', () => {
    it('opens the confirmation gate on arrival', async () => {
      const { prompt } = await renderPage({ offerReset: true, typed: null });

      await flush();

      expect(prompt).toHaveBeenCalledOnce();
    });

    it('stays put when nobody asked', async () => {
      const { prompt } = await renderPage({ typed: null });

      await flush();

      expect(prompt).not.toHaveBeenCalled();
    });
  });

  describe('when the reset does not run', () => {
    it('says so when the confirmation word is wrong', async () => {
      // A bare return here is indistinguishable from a broken button.
      const { fixture, crypto } = await renderPage({ typed: 'reset please' });

      await fixture.componentInstance.resetRecovery();

      expect(crypto.resetRecovery).not.toHaveBeenCalled();
      expect(fixture.componentInstance.error()).toContain('RESET');
    });

    it('stays quiet when the user simply cancels', async () => {
      const { fixture, crypto } = await renderPage({ typed: null });

      await fixture.componentInstance.resetRecovery();

      expect(crypto.resetRecovery).not.toHaveBeenCalled();
      expect(fixture.componentInstance.error()).toBeNull();
    });

    it('says nothing when the password prompt is cancelled', async () => {
      // A cancel is now a routine answer given BEFORE anything is destroyed, not a
      // failure worth reporting back at the user.
      const { fixture } = await renderPage({
        typed: 'RESET',
        reset: throwError(resetCancelled),
      });

      await fixture.componentInstance.resetRecovery();
      await flush();

      expect(fixture.componentInstance.error()).toBeNull();
      expect(fixture.componentInstance.busy()).toBe(false);
    });
  });

  // A device verified by another one is trusted but lacks its signing keys; telling it
  // "this device isn’t trusted yet" would be false.
  it('says the key fetches missing keys on a device that is already verified', async () => {
    const { fixture, container } = await renderPage({
      status: 'ready',
      verified: true,
    });

    expect(fixture.componentInstance.titleKey()).toBe(
      'crypto.unlock.title.enterKey',
    );
    const text = (container.textContent ?? '').replace(/\s+/g, ' ');
    expect(text).toContain(
      'This device was verified by another device, so it doesn’t have all the keys. Enter your recovery key once to fetch them.',
    );
    expect(text).not.toContain('isn’t trusted yet');
  });

  it('tells a device that has every key how to replace a lost recovery key', async () => {
    const { container } = await renderPage({
      status: 'ready',
      verified: true,
      canSign: true,
    });

    const text = (container.textContent ?? '').replace(/\s+/g, ' ');
    expect(text).toContain(
      'This device already has your keys. If you’ve lost your recovery key, reset your identity to get a new one.',
    );
    expect(text).not.toContain('doesn’t have all the keys');
  });

  describe('a recovery that does not hold the keys', () => {
    const refused = () =>
      throwError(
        () =>
          new TrustOperationError(
            'recover',
            'recovery-not-configured',
            'verify-another-device',
            'That recovery key is correct, but this account’s recovery was never finished and can’t verify this device. Verify this device with another device instead, or reset your identity if you can’t.',
          ),
      );

    async function submitKey(verified: boolean): Promise<string> {
      const { fixture } = await renderPage({ recover: refused(), verified });
      fixture.componentInstance.unlockForm.recoveryKey().value.set('EsTx key');
      fixture.componentInstance.unlock();
      fixture.detectChanges();
      return screen.getByTestId('unlock-error').textContent?.trim() ?? '';
    }

    // Already verified: "verify this device" is done, and a reset must not be the only exit named.
    it('tells a verified device where the keys are instead of naming a reset', async () => {
      expect(await submitKey(true)).toBe(
        'This account’s recovery can’t give this device the keys it is missing. Verify people from the device where you set up encryption, or finish setting up recovery there.',
      );
    });

    it('keeps the advice to verify for a device that is not verified', async () => {
      expect(await submitKey(false)).toContain(
        'Verify this device with another device instead',
      );
    });
  });
});
