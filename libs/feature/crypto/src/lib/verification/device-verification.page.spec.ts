import { signal, type WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { ActivatedRoute, Router } from '@angular/router';
import { TrnDialogRef } from '@trinity/components/overlay';
import { QrScannerComponent } from '@trinity/components/controls';
import { DateTimeFormatService, QrCodeService } from '@trinity/platform-native';
import { fireEvent, render, screen, within } from '@trinity/testing';
import { MockProvider } from 'ng-mocks';
import {
  TrustDevicesService,
  TrustService,
  TrustUsersService,
  TrustVerificationService,
  MANAGE_IDENTITY,
  type DeviceInfo,
  type NewSessionDetails,
  type TrustStatus,
  type UserTrust,
  type VerificationView,
  type VerifyBlock,
} from '@trinity/data-access/trust';
import { config, of, type Observable, Subject, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { DeviceVerificationPage } from './device-verification.page';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';

function view(partial: Partial<VerificationView>): VerificationView {
  return {
    requestId: 1,
    stage: 'requested',
    otherUserId: '@me:hs',
    otherDeviceId: 'OTHER',
    isSelfVerification: true,
    incoming: false,
    emoji: null,
    sasConfirmed: false,
    ownDevicesVerified: partial.stage === 'done' ? true : null,
    newSession: null,
    qrShowAvailable: false,
    qrScanAvailable: false,
    cancelReasonKey: null,
    ...partial,
  };
}

async function renderPage(
  active: WritableSignal<VerificationView | null>,
  options: {
    returnTo?: string | null;
    asModal?: boolean;
    status?: TrustStatus;
    canOpenSecuritySettings?: boolean;
    userTrust?: WritableSignal<UserTrust | null>;
    canSignUsers?: boolean | null;
    verifyBlock?: VerifyBlock | null;
    devices?: Observable<DeviceInfo[]>;
    deviceId?: string;
    routeDevice?: string;
  } = {},
) {
  const {
    returnTo = null,
    asModal = false,
    status = 'ready',
    canOpenSecuritySettings,
    userTrust = signal<UserTrust | null>(null),
    canSignUsers = true,
    verifyBlock = null,
    devices = of([]),
    deviceId,
    routeDevice = null,
  } = options;
  const close = vi.fn();
  const result = await render(DeviceVerificationPage, {
    inputs: {
      asModal,
      ...(deviceId === undefined ? {} : { deviceId }),
      ...(canOpenSecuritySettings === undefined
        ? {}
        : { canOpenSecuritySettings }),
    },
    providers: [
      provideI18nTesting(['common', 'crypto']),
      MockProvider(TrustVerificationService, { active }),
      MockProvider(TrustService, {
        status: signal(status),
        canSignUsers: signal(canSignUsers),
        verifyBlock: signal(verifyBlock),
        activeAccountId: signal<string | null>('@me:hs'),
      }),
      MockProvider(TrustDevicesService, { list: () => devices }),
      MockProvider(TrustUsersService, { userTrust: () => userTrust }),
      MockProvider(QrCodeService, {
        cameraSupported: true,
        createDataUrl: vi.fn(() =>
          Promise.resolve('data:image/gif;base64,AA=='),
        ),
        openCamera: vi.fn().mockRejectedValue(new Error('camera unavailable')),
      }),
      MockProvider(Router, { url: '/rooms/!room:hs' }),
      MockProvider(ActivatedRoute, {
        snapshot: {
          queryParamMap: {
            get: (key: string) =>
              ({ returnTo, device: routeDevice })[key] ?? null,
          },
        } as never,
      }),
      MockProvider(TrnDialogRef, { close }),
    ],
  });

  // Every action method returns a cold Observable the page feeds to runWithBusy.
  const svc = TestBed.inject(TrustVerificationService);
  vi.mocked(svc.startSelfVerification).mockReturnValue(of(undefined));
  vi.mocked(svc.accept).mockReturnValue(of(undefined));
  vi.mocked(svc.startSas).mockReturnValue(of(undefined));
  vi.mocked(svc.showQr).mockReturnValue(of(new Uint8ClampedArray([0, 255, 7])));
  vi.mocked(svc.scanQr).mockReturnValue(of(undefined));
  vi.mocked(svc.confirmQr).mockReturnValue(of(undefined));
  vi.mocked(svc.confirmSas).mockReturnValue(of(undefined));
  vi.mocked(svc.mismatchSas).mockReturnValue(of(undefined));
  vi.mocked(svc.cancel).mockReturnValue(of(undefined));
  const router = TestBed.inject(Router);

  return { ...result, svc, router, close };
}

// Every control on the page is now a native `<button trnBtn>`: the body buttons,
// the routed header's Close (converted to the app-shell <header>), and the SAS
// "They match"/"They don't match"/"Cancel" controls owned by <trn-sas-compare>.
function button(host: HTMLElement, text: string): HTMLElement {
  return [...host.querySelectorAll('button')].find((b) =>
    b.textContent?.includes(text),
  ) as HTMLElement;
}

function normalized(host: HTMLElement): string {
  return (host.textContent ?? '').replace(/\s+/g, ' ');
}

const ENTER_RECOVERY_KEY: VerifyBlock = {
  reasonKey: 'verifyBlock.enterRecoveryKey.reason',
  action: { labelKey: 'verifyBlock.enterRecoveryKey.action', flow: 'unlock' },
};
const KEYS_ELSEWHERE: VerifyBlock = {
  reasonKey: 'verifyBlock.keysOnAnotherDevice.reason',
  action: null,
};

describe('DeviceVerificationPage', () => {
  it('says it is open, so an incoming request is not shown a second time', async () => {
    const { svc } = await renderPage(signal(null));

    expect(svc.trackPage).toHaveBeenCalledOnce();
  });

  it('offers to start when nothing is in flight', async () => {
    const { svc, container } = await renderPage(signal(null));

    fireEvent.click(button(container, 'Start verification'));

    expect(svc.startSelfVerification).toHaveBeenCalledExactlyOnceWith();
  });

  describe('starting on a verified device', () => {
    const device = (
      id: string,
      over: Partial<DeviceInfo> = {},
    ): DeviceInfo => ({
      id,
      displayName: id,
      lastSeenTs: null,
      lastSeenIp: null,
      isCurrent: false,
      isVerified: false,
      ...over,
    });
    const PHONE = device('PHONE', { isCurrent: true, isVerified: true });
    const LAPTOP = device('LAPTOP', { isVerified: true });
    const TABLET = device('TABLET', { displayName: 'My \u202Etablet' });

    it('asks the only unverified session, not the other verified ones', async () => {
      const { svc, container } = await renderPage(signal(null), {
        devices: of([PHONE, LAPTOP, TABLET]),
      });

      fireEvent.click(button(container, 'Start verification'));

      expect(svc.startSelfVerification).toHaveBeenCalledExactlyOnceWith(
        'TABLET',
      );
    });

    it('lets the user pick when several sessions are unverified', async () => {
      const { svc, container, fixture } = await renderPage(signal(null), {
        devices: of([PHONE, TABLET, device('TV')]),
      });

      fireEvent.click(button(container, 'Start verification'));
      fixture.detectChanges();

      expect(svc.startSelfVerification).not.toHaveBeenCalled();
      const choices = screen.getAllByTestId('verify-session');
      expect(choices.map((choice) => normalized(choice).trim())).toEqual([
        'My tablet TABLET',
        'TV',
      ]);

      fireEvent.click(choices[1]);

      expect(svc.startSelfVerification).toHaveBeenCalledExactlyOnceWith('TV');
    });

    it('asks every session that can verify it from a device that is not verified', async () => {
      const { svc, container } = await renderPage(signal(null), {
        devices: of([{ ...PHONE, isVerified: false }, LAPTOP, TABLET]),
      });

      fireEvent.click(button(container, 'Start verification'));

      expect(svc.startSelfVerification).toHaveBeenCalledExactlyOnceWith();
    });

    it.each([
      ['asks the chosen device without offering a list', { deviceId: 'DEV2' }],
      ['reads the chosen device from the route', { routeDevice: 'DEV2' }],
    ])('%s', async (_name, chosen) => {
      const { svc, container, fixture } = await renderPage(signal(null), {
        devices: of([PHONE, device('DEV1'), device('DEV2')]),
        ...chosen,
      });

      fireEvent.click(button(container, 'Start verification'));
      fixture.detectChanges();

      expect(svc.startSelfVerification).toHaveBeenCalledExactlyOnceWith('DEV2');
      expect(screen.queryAllByTestId('verify-session')).toEqual([]);
    });

    it('offers the list when the chosen device needs no check any more', async () => {
      const { svc, container, fixture } = await renderPage(signal(null), {
        devices: of([PHONE, device('DEV1'), device('DEV2')]),
        deviceId: 'GONE',
      });

      fireEvent.click(button(container, 'Start verification'));
      fixture.detectChanges();

      expect(svc.startSelfVerification).not.toHaveBeenCalled();
      expect(screen.getAllByTestId('verify-session')).toHaveLength(2);
    });

    it('asks for this device first when it is not verified itself', async () => {
      const { svc, container } = await renderPage(signal(null), {
        devices: of([{ ...PHONE, isVerified: false }, device('DEV2')]),
        deviceId: 'DEV2',
      });

      fireEvent.click(button(container, 'Start verification'));

      expect(svc.startSelfVerification).toHaveBeenCalledExactlyOnceWith();
    });

    it('sends nothing when the sessions cannot be read', async () => {
      const { svc, container, fixture } = await renderPage(signal(null), {
        devices: throwError(() => new Error('offline')),
      });

      fireEvent.click(button(container, 'Start verification'));
      fixture.detectChanges();

      expect(svc.startSelfVerification).not.toHaveBeenCalled();
      expect(screen.getByRole('alert')).toBeTruthy();
      expect(button(container, 'Start verification')).toBeEnabled();
    });
  });

  // Accepting would run the emoji flow to "done" and sign nobody.
  it('does not offer to accept another user’s request on a device that cannot sign users', async () => {
    const { svc, container } = await renderPage(
      signal(
        view({
          stage: 'requested',
          incoming: true,
          isSelfVerification: false,
          otherUserId: '@bob:hs',
        }),
      ),
      { canSignUsers: false, verifyBlock: KEYS_ELSEWHERE },
    );

    expect(container.querySelector('[data-testid="verify-accept"]')).toBeNull();
    expect(
      container.querySelector('[data-testid="verify-other-user"]')?.textContent,
    ).toContain('@bob:hs');
    // The same sentence the member card shows for this state, and nothing to press but Decline.
    expect(
      normalized(
        container.querySelector(
          '[data-testid="verify-cannot-sign"]',
        ) as HTMLElement,
      ).trim(),
    ).toBe(
      'This device can’t verify other people yet. Verify people from the device where you set up encryption, or set up recovery there.',
    );
    expect(
      container.querySelector('[data-testid="verify-get-keys"]'),
    ).toBeNull();

    fireEvent.click(button(container, 'Decline'));

    expect(svc.cancel).toHaveBeenCalledOnce();
    expect(svc.accept).not.toHaveBeenCalled();
  });

  // The profile shows the card only for some trust states, so the way on is offered here.
  it.each([
    ['as a dialog', true, { returnTo: '/rooms/!room:hs', account: '@me:hs' }],
    ['as a routed page', false, { returnTo: '/rooms/back', account: '@me:hs' }],
  ])(
    'declines another user’s request and opens the flow this device needs, %s',
    async (_name, asModal, queryParams) => {
      const { svc, container, router, close } = await renderPage(
        signal(
          view({
            stage: 'requested',
            incoming: true,
            isSelfVerification: false,
            otherUserId: '@bob:hs',
          }),
        ),
        {
          asModal,
          returnTo: '/rooms/back',
          canSignUsers: false,
          verifyBlock: ENTER_RECOVERY_KEY,
        },
      );

      expect(
        normalized(
          container.querySelector(
            '[data-testid="verify-cannot-sign"]',
          ) as HTMLElement,
        ).trim(),
      ).toBe(
        'This device can’t verify other people yet. This device doesn’t have all its keys yet. Enter your recovery key to verify people. Doing that declines this request.',
      );

      fireEvent.click(button(container, 'Enter recovery key'));

      expect(svc.accept).not.toHaveBeenCalled();
      expect(svc.cancel).toHaveBeenCalledOnce();
      expect(svc.dismiss).toHaveBeenCalledOnce();
      expect(close).toHaveBeenCalledTimes(asModal ? 1 : 0);
      expect(router.navigate).toHaveBeenCalledWith(['/encryption/unlock'], {
        queryParams,
      });
    },
  );

  it('still offers to accept a request from another of the user’s own sessions on such a device', async () => {
    const { svc, container } = await renderPage(
      signal(view({ stage: 'requested', incoming: true })),
      { canSignUsers: false },
    );

    fireEvent.click(button(container, 'Accept'));

    expect(svc.accept).toHaveBeenCalledOnce();
  });

  it('accepts an incoming request', async () => {
    const { svc, container } = await renderPage(
      signal(view({ stage: 'requested', incoming: true })),
    );

    fireEvent.click(button(container, 'Accept'));

    expect(svc.accept).toHaveBeenCalledOnce();
  });

  // A cross-user request comes from ANY user who can DM you — not from your own
  // session. Labelling it as self-verification would invite the user to click through a
  // stranger's request, cross-signing that stranger's identity for good.
  it('names the other user on an incoming cross-user request', async () => {
    const { container } = await renderPage(
      signal(
        view({
          stage: 'requested',
          incoming: true,
          isSelfVerification: false,
          otherUserId: '@mallory:evil.example',
        }),
      ),
    );

    expect(container.textContent).toContain('@mallory:evil.example');
    expect(container.textContent).not.toContain('Another of your sessions');
  });

  // The ID may come from any server and hold any character; what is shown must be the real one.
  it.each([
    { stage: 'requested', incoming: true },
    { stage: 'sas-shown', emoji: [{ glyph: '🐶', name: 'Dog' }] },
    { stage: 'done' },
  ] satisfies Partial<VerificationView>[])(
    'spells out invisible and look-alike characters in the other user’s ID when $stage',
    async (shown) => {
      const { container } = await renderPage(
        signal(
          view({
            ...shown,
            isSelfVerification: false,
            otherUserId: '@alice\uA789hs\u202E:other.example',
          }),
        ),
      );

      expect(container.textContent).toContain(
        '@alice\\u{A789}hs\\u{202E}:other.example',
      );
    },
  );

  it('names the other user when comparing emoji cross-user', async () => {
    const { container } = await renderPage(
      signal(
        view({
          stage: 'sas-shown',
          isSelfVerification: false,
          otherUserId: '@mallory:evil.example',
          emoji: [{ glyph: '🐶', name: 'Dog' }],
        }),
      ),
    );

    // The trust decision happens here, so this is where the identity must appear.
    expect(container.textContent).toContain('@mallory:evil.example');
  });

  // A decimals-only peer leaves nothing to compare; the focused heading must say so,
  // and nothing may ask the user to "confirm".
  it('says in the heading that there is nothing to compare when the other app sent no emoji', async () => {
    const { container } = await renderPage(
      signal(
        view({
          stage: 'sas-shown',
          isSelfVerification: false,
          otherUserId: '@bob:hs',
          emoji: null,
        }),
      ),
    );

    expect(container.querySelector('h2')?.textContent).toContain(
      'Can’t compare here',
    );
    expect(container.textContent).toContain(
      'The other app cannot compare emoji, so this verification cannot be completed here.',
    );
    expect(container.textContent).not.toContain('Compare the emoji');
    expect(container.textContent).not.toContain('Only confirm');
    expect(container.querySelector('[data-testid="sas-match"]')).toBeNull();
    expect(button(container, 'Cancel')).toBeTruthy();
  });

  it('still labels a self-verification as your own session', async () => {
    const { container } = await renderPage(
      signal(view({ stage: 'requested', incoming: true })),
    );

    expect(container.textContent).toContain('Another of your sessions');
  });

  describe('once a cross-user verification is done', () => {
    const done = view({
      stage: 'done',
      isSelfVerification: false,
      otherUserId: '@bob:hs',
    });

    it('says the other user is verified, not this session, when their identity was signed', async () => {
      const { container } = await renderPage(signal(done), {
        userTrust: signal<UserTrust | null>('verified'),
      });

      expect(
        within(container).getByRole('heading', { name: 'User verified' }),
      ).toBeTruthy();
      expect(normalized(container)).toContain(
        'You verified @bob:hs. You’ll be warned if their identity changes.',
      );
      expect(container.textContent).not.toContain(
        'This session is now trusted',
      );
    });

    it('does not claim the user is verified when this device could not sign their identity', async () => {
      const { container } = await renderPage(signal(done), {
        // `ready` on purpose: the status does not say whether this device can sign users.
        status: 'ready',
        canSignUsers: false,
        userTrust: signal<UserTrust | null>('unverified'),
      });

      expect(
        within(container).getByRole('heading', { name: 'Emoji matched' }),
      ).toBeTruthy();
      expect(normalized(container)).toContain(
        'The emoji matched with @bob:hs. They are not marked as verified yet. That needs this device’s own encryption setup to be complete.',
      );
      expect(container.textContent).not.toContain('User verified');
      expect(container.textContent).not.toContain('You verified');
      expect(container.textContent).not.toContain(
        'This session is now trusted',
      );
    });

    it('does not blame setup while a device that can sign waits for their trust status', async () => {
      const { container } = await renderPage(signal(done), {
        status: 'needs-setup',
        canSignUsers: true,
        userTrust: signal<UserTrust | null>('unverified'),
      });

      expect(normalized(container)).toContain(
        'The emoji matched with @bob:hs. They are not marked as verified yet.',
      );
      expect(container.textContent).not.toContain('encryption setup');
    });

    it('follows the trust status when it arrives after the flow is done, without moving focus again', async () => {
      const userTrust = signal<UserTrust | null>('unverified');
      const { container, fixture } = await renderPage(signal(done), {
        userTrust,
      });
      await fixture.whenStable();
      const heading = within(container).getByRole('heading', {
        name: 'Emoji matched',
      });
      expect(document.activeElement).toBe(heading);
      const focus = vi.spyOn(heading, 'focus');

      userTrust.set('verified');
      await fixture.whenStable();

      expect(heading.textContent).toContain('User verified');
      expect(document.activeElement).toBe(heading);
      expect(focus).not.toHaveBeenCalled();
    });
  });

  it('shows the emoji and confirms on match', async () => {
    const { svc, container } = await renderPage(
      signal(
        view({ stage: 'sas-shown', emoji: [{ glyph: '🐶', name: 'Dog' }] }),
      ),
    );

    expect(container.textContent).toContain('Dog');
    fireEvent.click(button(container, 'They match'));

    expect(svc.confirmSas).toHaveBeenCalledOnce();
  });

  it('offers show, scan, and emoji choices for a compatible self-verification', async () => {
    const { container } = await renderPage(
      signal(
        view({
          stage: 'ready',
          qrShowAvailable: true,
          qrScanAvailable: true,
        }),
      ),
    );

    expect(button(container, 'Show a QR code')).toBeTruthy();
    expect(button(container, 'Scan a QR code')).toBeTruthy();
    expect(button(container, 'Use emoji instead')).toBeTruthy();
  });

  it('never offers QR verification for another user', async () => {
    const { container } = await renderPage(
      signal(
        view({
          stage: 'ready',
          isSelfVerification: false,
          qrShowAvailable: true,
          qrScanAvailable: true,
        }),
      ),
    );

    expect(container.textContent).not.toContain('QR code');
    expect(button(container, 'Start emoji verification')).toBeTruthy();
  });

  it('generates a QR code only after the explicit show action', async () => {
    const { svc, container } = await renderPage(
      signal(view({ stage: 'ready', qrShowAvailable: true })),
    );

    fireEvent.click(button(container, 'Show a QR code'));

    expect(svc.showQr).toHaveBeenCalledOnce();
  });

  it('renders the generated code with a privacy warning', async () => {
    const active = signal(view({ stage: 'ready', qrShowAvailable: true }));
    const { container, fixture } = await renderPage(active);

    fixture.componentInstance.showQr();
    active.set(view({ stage: 'qr-shown' }));
    await fixture.whenStable();
    fixture.detectChanges();

    expect(
      container.querySelector<HTMLImageElement>('[data-testid="verify-qr"]')
        ?.src,
    ).toContain('data:image/gif;base64,AA==');
    expect(container.textContent).toContain('Do not share, screenshot');
  });

  it('overwrites the rendered QR data URL when the sensitive presentation closes', async () => {
    const active = signal(view({ stage: 'ready', qrShowAvailable: true }));
    const { fixture } = await renderPage(active);

    fixture.componentInstance.showQr();
    active.set(view({ stage: 'qr-shown' }));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.componentInstance.qrCodeUrl()).not.toBeNull();

    active.set(view({ requestId: 1, stage: 'waiting' }));
    fixture.detectChanges();
    await fixture.whenStable();

    expect(fixture.componentInstance.qrCodeUrl()).toBeNull();
  });

  it('does not show a QR code that finished rendering after it was hidden', async () => {
    const active = signal(view({ stage: 'ready', qrShowAvailable: true }));
    const { fixture } = await renderPage(active);
    let resolveUrl!: (url: string) => void;
    vi.mocked(TestBed.inject(QrCodeService).createDataUrl).mockReturnValue(
      new Promise((resolve) => (resolveUrl = resolve)),
    );

    fixture.componentInstance.showQr();
    fixture.componentInstance.hideQr();
    resolveUrl('data:image/gif;base64,AA==');
    await fixture.whenStable();

    expect(fixture.componentInstance.qrCodeUrl()).toBeNull();
  });

  it('still shows the code when the request is republished while it renders', async () => {
    const active = signal(view({ stage: 'ready', qrShowAvailable: true }));
    const { fixture, svc } = await renderPage(active);
    const data = new Subject<Uint8ClampedArray>();
    vi.mocked(svc.showQr).mockReturnValue(data);

    fixture.componentInstance.showQr();
    active.set(view({ stage: 'ready', qrShowAvailable: true }));
    fixture.detectChanges();
    active.set(view({ stage: 'qr-shown' }));
    fixture.detectChanges();
    data.next(new Uint8ClampedArray([1, 2, 3]));
    await fixture.whenStable();

    expect(fixture.componentInstance.qrCodeUrl()).not.toBeNull();
  });

  it('reports a failed render while its code is still wanted', async () => {
    const active = signal(view({ stage: 'ready', qrShowAvailable: true }));
    const { fixture } = await renderPage(active);
    vi.mocked(TestBed.inject(QrCodeService).createDataUrl).mockRejectedValue(
      new Error('boom'),
    );

    fixture.componentInstance.showQr();
    await fixture.whenStable();

    expect(fixture.componentInstance.error()).toBe(
      'Couldn’t render the QR code.',
    );
  });

  it('does not report a render that failed after the code was hidden', async () => {
    const active = signal(view({ stage: 'ready', qrShowAvailable: true }));
    const { fixture } = await renderPage(active);
    let rejectUrl!: (error: Error) => void;
    vi.mocked(TestBed.inject(QrCodeService).createDataUrl).mockReturnValue(
      new Promise((_, reject) => (rejectUrl = reject)),
    );

    fixture.componentInstance.showQr();
    fixture.componentInstance.hideQr();
    rejectUrl(new Error('boom'));
    await fixture.whenStable();

    expect(fixture.componentInstance.error()).toBeNull();
  });

  it('passes decoded scanner bytes to the verification service', async () => {
    const { fixture, svc, container } = await renderPage(
      signal(view({ stage: 'ready', qrScanAvailable: true })),
    );
    fireEvent.click(button(container, 'Scan a QR code'));
    await fixture.whenStable();
    const scanner = fixture.debugElement.query(
      By.directive(QrScannerComponent),
    );
    const payload = new Uint8ClampedArray([0, 255, 7]);

    scanner.componentInstance.scanned.emit(payload);

    expect(svc.scanQr).toHaveBeenCalledWith(payload);
  });

  it('does not carry scanner intent into a replacement request', async () => {
    const active = signal(
      view({ stage: 'ready', requestId: 1, qrScanAvailable: true }),
    );
    const { fixture, container } = await renderPage(active);
    fireEvent.click(button(container, 'Scan a QR code'));
    await fixture.whenStable();
    expect(
      fixture.debugElement.query(By.directive(QrScannerComponent)),
    ).not.toBeNull();

    active.set(view({ stage: 'ready', requestId: 2, qrScanAvailable: true }));
    fixture.detectChanges();
    await fixture.whenStable();

    expect(
      fixture.debugElement.query(By.directive(QrScannerComponent)),
    ).toBeNull();
    expect(container.textContent).toContain('Choose how to verify');
  });

  it('moves focus to the heading when a security-critical stage changes', async () => {
    const active = signal(view({ stage: 'ready', requestId: 1 }));
    const { fixture } = await renderPage(active);

    active.set(view({ stage: 'qr-confirm', requestId: 1 }));
    fixture.detectChanges();
    await fixture.whenStable();
    await Promise.resolve();

    expect(document.activeElement?.textContent).toContain(
      'Did your other device scan this code?',
    );
  });

  it('confirms that the other device scanned the displayed code', async () => {
    const { svc, container } = await renderPage(
      signal(view({ stage: 'qr-confirm' })),
    );

    fireEvent.click(button(container, 'Yes, it scanned this code'));

    expect(svc.confirmQr).toHaveBeenCalledOnce();
  });

  it('waits on the other device once the match is confirmed', async () => {
    const { container } = await renderPage(
      signal(
        view({
          stage: 'sas-shown',
          emoji: [{ glyph: '🐶', name: 'Dog' }],
          sasConfirmed: true,
        }),
      ),
    );

    expect(
      container.querySelector('[data-testid="sas-waiting"] trn-spinner'),
    ).not.toBeNull();
    expect(container.querySelector('[data-testid="sas-match"]')).toBeNull();
  });

  it('dismisses and navigates to /rooms when done (routed, no returnTo)', async () => {
    const { svc, router, container } = await renderPage(
      signal(view({ stage: 'done' })),
    );

    fireEvent.click(button(container, 'Done'));

    expect(svc.dismiss).toHaveBeenCalledOnce();
    expect(router.navigateByUrl).toHaveBeenCalledWith('/rooms', {
      replaceUrl: true,
    });
  });

  it('returns to the launch route (returnTo) when finishing a routed flow', async () => {
    const { router, container } = await renderPage(
      signal(view({ stage: 'done' })),
      { returnTo: '/settings' },
    );

    fireEvent.click(button(container, 'Done'));

    expect(router.navigateByUrl).toHaveBeenCalledWith('/settings', {
      replaceUrl: true,
    });
  });

  it('rejects an off-app returnTo and falls back to /rooms', async () => {
    const { router, container } = await renderPage(
      signal(view({ stage: 'done' })),
      { returnTo: '//evil.com' },
    );

    fireEvent.click(button(container, 'Done'));

    expect(router.navigateByUrl).toHaveBeenCalledWith('/rooms', {
      replaceUrl: true,
    });
  });

  it('dismisses its own modal (and emits close) instead of navigating when modal', async () => {
    const { svc, router, close, container, fixture } = await renderPage(
      signal(view({ stage: 'done' })),
      { asModal: true },
    );
    let closed = false;
    fixture.componentInstance.closed.subscribe(() => (closed = true));

    fireEvent.click(button(container, 'Done'));

    expect(svc.dismiss).toHaveBeenCalledOnce();
    expect(closed).toBe(true);
    expect(router.navigateByUrl).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalled();
  });

  it('uses the canonical dialog surface recipe in modal mode', async () => {
    const { container, svc } = await renderPage(
      signal(view({ stage: 'done' })),
      { asModal: true },
    );

    expect(container.querySelector('.crypto-modal')).toBeNull();
    expect(
      within(screen.getByTestId('dialog-surface')).getByRole('heading', {
        level: 2,
        name: 'Verify device',
      }),
    ).toBeTruthy();
    fireEvent.click(screen.getByTestId('dialog-close'));
    expect(svc.dismiss).toHaveBeenCalledOnce();
  });

  it('does not touch the modal stack on the routed (non-modal) path', async () => {
    const { close, container } = await renderPage(
      signal(view({ stage: 'done' })),
    );

    fireEvent.click(button(container, 'Done'));

    expect(close).not.toHaveBeenCalled();
  });

  // An identity set up on another device, with no recovery, can only be verified
  // from that device. Someone who no longer has it must find the way on (the confirmed
  // reset in Security settings) from here; the dialog itself never offers the reset.
  describe('without another device to verify with', () => {
    const openButton = () =>
      screen.getByRole('button', { name: 'Open Security settings' });
    const noButton = () =>
      expect(
        screen.queryByRole('button', { name: 'Open Security settings' }),
      ).toBeNull();

    it('routes the idle flow to Security settings', async () => {
      const { svc, router } = await renderPage(signal(null), {
        status: 'needs-verification',
      });

      expect(screen.getByText('Can’t use your other device?')).toBeTruthy();
      fireEvent.click(openButton());

      expect(svc.dismiss).toHaveBeenCalledOnce();
      expect(svc.cancel).not.toHaveBeenCalled();
      expect(router.navigateByUrl).toHaveBeenCalledWith('/settings/security', {
        replaceUrl: true,
      });
    });

    it('cancels the waiting request and asks the opener to manage the identity', async () => {
      const { svc, router, close } = await renderPage(
        signal(view({ stage: 'requested' })),
        {
          asModal: true,
          status: 'needs-verification',
          canOpenSecuritySettings: true,
        },
      );

      fireEvent.click(openButton());

      expect(svc.cancel).toHaveBeenCalledOnce();
      expect(svc.dismiss).toHaveBeenCalledOnce();
      expect(close).toHaveBeenCalledWith(MANAGE_IDENTITY);
      expect(router.navigateByUrl).not.toHaveBeenCalled();
    });

    // Dismissing clears `active()`, and a host that closes its dialog when that happens
    // would close it without the result. Closing first keeps the result; later closes are
    // no-ops.
    it('closes with its result before it clears the verification', async () => {
      const { svc, close } = await renderPage(
        signal(view({ stage: 'requested' })),
        {
          asModal: true,
          status: 'needs-verification',
          canOpenSecuritySettings: true,
        },
      );

      fireEvent.click(openButton());

      const closedAt = close.mock.invocationCallOrder[0] ?? Infinity;
      expect(closedAt).toBeLessThan(
        vi.mocked(svc.cancel).mock.invocationCallOrder[0] ?? -Infinity,
      );
      expect(closedAt).toBeLessThan(
        vi.mocked(svc.dismiss).mock.invocationCallOrder[0] ?? -Infinity,
      );
    });

    it('offers the way on once the request has stopped, without cancelling it again', async () => {
      const { svc } = await renderPage(
        signal(
          view({
            stage: 'cancelled',
            cancelReasonKey: 'crypto.verify.stopped.timedOut',
          }),
        ),
        { status: 'needs-verification' },
      );

      fireEvent.click(openButton());

      expect(svc.cancel).not.toHaveBeenCalled();
      expect(svc.dismiss).toHaveBeenCalledOnce();
    });

    it('cannot run while the request is still being sent', async () => {
      const { svc, fixture } = await renderPage(signal(null), {
        status: 'needs-verification',
      });
      vi.mocked(svc.startSelfVerification).mockReturnValue(new Subject());

      fireEvent.click(
        screen.getByRole('button', { name: 'Start verification' }),
      );
      await fixture.whenStable();

      expect((openButton() as HTMLButtonElement).disabled).toBe(true);
    });

    it('does nothing once the other device has answered in the same tick', async () => {
      const active = signal<VerificationView | null>(
        view({ stage: 'requested' }),
      );
      const { svc, fixture, close } = await renderPage(active, {
        asModal: true,
        status: 'needs-verification',
        canOpenSecuritySettings: true,
      });

      active.set(view({ stage: 'ready' }));
      fixture.componentInstance.openSecuritySettings();

      expect(svc.cancel).not.toHaveBeenCalled();
      expect(svc.dismiss).not.toHaveBeenCalled();
      expect(close).not.toHaveBeenCalled();
    });

    it('describes the button with the question it answers', async () => {
      await renderPage(signal(null), { status: 'needs-verification' });

      const describedBy = openButton().getAttribute('aria-describedby');
      expect(document.getElementById(describedBy ?? '')?.textContent).toContain(
        'Can’t use your other device?',
      );
    });

    it('never offers a reset itself', async () => {
      await renderPage(signal(view({ stage: 'requested' })), {
        status: 'needs-verification',
      });

      expect(screen.queryByRole('button', { name: /reset/i })).toBeNull();
    });

    // From Settings → Devices, closing returns to Devices: the label would not be true.
    it('stays out of a modal whose opener cannot show Security settings', async () => {
      await renderPage(signal(view({ stage: 'requested' })), {
        asModal: true,
        status: 'needs-verification',
      });

      noButton();
    });

    it('stays out of the way once the other device answered', async () => {
      await renderPage(signal(view({ stage: 'ready' })), {
        status: 'needs-verification',
      });

      noButton();
    });

    it('stays out of an incoming request', async () => {
      await renderPage(signal(view({ stage: 'requested', incoming: true })), {
        status: 'needs-verification',
      });

      noButton();
    });

    it('stays out of a verification with another user', async () => {
      await renderPage(
        signal(view({ stage: 'requested', isSelfVerification: false })),
        { status: 'needs-verification' },
      );

      noButton();
    });

    it('stays out of the way when a recovery key can unlock the device', async () => {
      await renderPage(signal(null), { status: 'needs-recovery' });

      noButton();
    });
  });

  describe('a request from a new session', () => {
    const newSession: NewSessionDetails = {
      deviceId: 'PHONE',
      displayName: 'Pixel 9',
      lastSeenIp: '203.0.113.7',
      lastSeenTs: 1_700_000_000_000,
    };
    const requested = (details: NewSessionDetails | null = newSession) =>
      signal(
        view({
          stage: 'requested',
          incoming: true,
          otherDeviceId: 'PHONE',
          newSession: details,
        }),
      );

    it('presents the request as a new sign-in with the session details', async () => {
      const { container } = await renderPage(requested());

      expect(
        within(container).getByRole('heading', {
          name: 'A new session wants access to your encrypted messages',
        }),
      ).toBeTruthy();
      const details = container.querySelector(
        '[data-testid="verify-new-session"]',
      );
      expect(details?.textContent).toContain('Pixel 9');
      expect(details?.textContent).toContain('PHONE');
      expect(details?.textContent).toContain('203.0.113.7');
      expect(details?.textContent).toContain(
        TestBed.inject(DateTimeFormatService).dateTime(1_700_000_000_000),
      );
      expect(container.textContent).toContain(
        'Only accept if you just signed in on that device yourself. Anyone you let in can read your encrypted messages.',
      );
      expect(container.textContent).not.toContain('Verify this device?');
      expect(container.textContent).not.toContain('Another of your sessions');
    });

    it('shows unknown for details the device list did not provide', async () => {
      const { container } = await renderPage(
        requested({
          deviceId: 'PHONE',
          displayName: null,
          lastSeenIp: null,
          lastSeenTs: null,
        }),
      );

      const details = container.querySelector<HTMLElement>(
        '[data-testid="verify-new-session"]',
      );
      expect(details?.textContent).toContain('PHONE');
      expect(details?.textContent?.match(/unknown/gi)).toHaveLength(3);
    });

    it('makes "Not me" the initial focus', async () => {
      await renderPage(requested());
      await Promise.resolve();

      expect(document.activeElement?.textContent).toContain('Not me');
    });

    it('moves focus to the heading when the request returns to the generic wording', async () => {
      const active = requested();
      const { fixture } = await renderPage(active);
      await Promise.resolve();
      expect(document.activeElement?.textContent).toContain('Not me');

      active.set(
        view({
          stage: 'requested',
          incoming: true,
          otherDeviceId: 'PHONE',
          newSession: null,
        }),
      );
      fixture.detectChanges();
      await fixture.whenStable();
      await Promise.resolve();

      expect(document.activeElement?.textContent?.trim()).toBe(
        'Verify this device?',
      );
    });

    it('cancels the request and closes when "Not me" is chosen', async () => {
      const { svc, container, close } = await renderPage(requested(), {
        asModal: true,
      });

      fireEvent.click(button(container, 'Not me'));

      expect(svc.cancel).toHaveBeenCalledOnce();
      expect(svc.accept).not.toHaveBeenCalled();
      expect(svc.dismiss).toHaveBeenCalledOnce();
      expect(close).toHaveBeenCalled();
    });

    it('closes without a stray error when the decline cannot be sent', async () => {
      const unhandled = vi.fn();
      config.onUnhandledError = unhandled;
      try {
        const { svc, container, close } = await renderPage(requested(), {
          asModal: true,
        });
        vi.mocked(svc.cancel).mockReturnValue(
          throwError(() => new Error('offline')),
        );

        fireEvent.click(button(container, 'Not me'));
        await new Promise((resolve) => setTimeout(resolve));

        expect(unhandled).not.toHaveBeenCalled();
        expect(svc.dismiss).toHaveBeenCalledOnce();
        expect(close).toHaveBeenCalled();
      } finally {
        config.onUnhandledError = null;
      }
    });

    it('accepts the request when "It was me" is chosen', async () => {
      const { svc, container } = await renderPage(requested());

      fireEvent.click(button(container, 'It was me'));

      expect(svc.accept).toHaveBeenCalledOnce();
      expect(svc.cancel).not.toHaveBeenCalled();
    });

    it('offers the decline before the accept', async () => {
      const { container } = await renderPage(requested());

      const labels = [...container.querySelectorAll('button')].map((b) =>
        b.textContent?.trim(),
      );

      expect(labels.indexOf('Not me')).toBeGreaterThanOrEqual(0);
      expect(labels.indexOf('Not me')).toBeLessThan(
        labels.indexOf('It was me'),
      );
    });

    it('asks which device the emoji should be compared with', async () => {
      const { container } = await renderPage(
        signal(
          view({
            stage: 'sas-shown',
            newSession,
            emoji: [{ glyph: '🐶', name: 'Dog' }],
          }),
        ),
      );

      expect(container.textContent).toContain(
        'Compare with the screen of the device you just signed in on.',
      );
    });

    it('says the session can now read encrypted messages once verified', async () => {
      const { container } = await renderPage(
        signal(view({ stage: 'done', newSession })),
      );

      expect(normalized(container)).toContain(
        'Pixel 9 (PHONE) can now read your encrypted messages.',
      );
      expect(container.textContent).not.toContain(
        'This session is now trusted',
      );
    });

    // A session names itself, so the name is only ever text: never markup, and isolated so
    // a bidi override inside it cannot reorder what follows.
    it('shows a session name as inert, isolated text', async () => {
      const name = '<img src=x onerror=alert(1)>\u202Egpj.exe';
      const hostile = { ...newSession, displayName: name };
      const { container, fixture } = await renderPage(
        signal(view({ stage: 'done', newSession: hostile })),
      );

      expect(container.querySelector('img')).toBeNull();
      const done = container.querySelector('bdi');
      expect(done?.textContent).toBe(name);
      expect(done?.nextSibling?.textContent).toMatch(/^\s*\(/);
      expect(normalized(container)).toContain(
        `${name} (PHONE) can now read your encrypted messages.`,
      );

      const active = fixture.debugElement.injector.get(TrustVerificationService)
        .active as unknown as WritableSignal<VerificationView | null>;
      active.set(
        view({
          stage: 'requested',
          incoming: true,
          newSession: hostile,
        }),
      );
      fixture.detectChanges();

      expect(container.querySelector('img')).toBeNull();
      const row = container.querySelector(
        '[data-testid="verify-new-session"] bdi',
      );
      expect(row?.textContent).toBe(name);
    });

    it('describes both answers with the title, the details and the note', async () => {
      const { container } = await renderPage(requested());

      for (const label of ['Not me', 'It was me']) {
        const ids = button(container, label)
          .getAttribute('aria-describedby')
          ?.split(' ');
        expect(ids).toHaveLength(3);
        expect(
          ids?.map((id) => container.querySelector(`#${id}`)?.tagName),
        ).toEqual(['H2', 'DL', 'P']);
      }
    });

    it('names the session by its id when it has no name', async () => {
      const { container } = await renderPage(
        signal(
          view({
            stage: 'done',
            newSession: { ...newSession, displayName: null },
          }),
        ),
      );

      expect(normalized(container)).toContain(
        'PHONE can now read your encrypted messages.',
      );
    });

    it.each([
      ['the new device', null],
      ['the device that accepted it', newSession],
    ])(
      'claims nothing on %s until both are verified',
      async (_side, session) => {
        const done = view({
          stage: 'done',
          newSession: session,
          ownDevicesVerified: null,
        });
        const active = signal<VerificationView | null>(done);
        const { container, fixture } = await renderPage(active);
        const heading = (name: string) =>
          within(container).getByRole('heading', { name });
        expect(heading('Checking the result…')).toBeTruthy();

        active.set({ ...done, ownDevicesVerified: false });
        fixture.detectChanges();
        expect(heading('Not verified yet')).toBeTruthy();
        expect(container.textContent).not.toContain('✓');
        expect(container.textContent).not.toContain('now trusted');
        expect(container.textContent).not.toContain('can now read');

        active.set({ ...done, ownDevicesVerified: true });
        fixture.detectChanges();
        expect(heading('Device verified')).toBeTruthy();
      },
    );

    it('keeps the new device’s own done copy', async () => {
      const { container } = await renderPage(signal(view({ stage: 'done' })));

      expect(container.textContent).toContain(
        'This session is now trusted. Your encrypted history will sync.',
      );
    });

    it('keeps the existing wording when this device is the unverified one', async () => {
      const { container } = await renderPage(requested(null));

      expect(
        within(container).getByRole('heading', { name: 'Verify this device?' }),
      ).toBeTruthy();
      expect(container.textContent).toContain(
        'Another of your sessions wants to verify this one',
      );
      expect(button(container, 'Accept')).toBeTruthy();
      expect(button(container, 'Decline')).toBeTruthy();
      expect(container.textContent).not.toContain('A new session wants');
    });

    it('keeps a cross-user request as it was', async () => {
      const { container } = await renderPage(
        signal(
          view({
            stage: 'requested',
            incoming: true,
            isSelfVerification: false,
            otherUserId: '@bob:hs',
          }),
        ),
      );

      expect(
        within(container).getByRole('heading', {
          name: 'Verify another user?',
        }),
      ).toBeTruthy();
      expect(container.textContent).not.toContain('A new session wants');
    });
  });
});
