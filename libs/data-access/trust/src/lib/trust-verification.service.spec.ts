import {
  ApplicationRef,
  createEnvironmentInjector,
  DestroyRef,
  EnvironmentInjector,
  signal,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { MatrixClient } from 'matrix-js-sdk';
import { MockProvider, ngMocks } from 'ng-mocks';
import {
  Observable,
  Subject,
  firstValueFrom,
  of,
  throwError,
  defer,
} from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CryptoEvent,
  VerificationPhase,
  VerificationRequestEvent,
  VerifierEvent,
} from 'matrix-js-sdk/lib/crypto-api';
import { TrustVerificationService } from './trust-verification.service';
import { TrustVerificationRequestsService } from './trust-verification-requests.service';
import { TrustDevicesService, type DeviceInfo } from './trust-devices.service';
import { TrustHealthService } from './trust-health.service';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { ProjectionRuntime } from '@trinity/runtime/projection';
import { fakeEmitter } from '@trinity/testing';

function fakeSas(
  emoji: [string, string][] = [
    ['🐶', 'Dog'],
    ['🐱', 'Cat'],
    ['🦁', 'Lion'],
    ['🐎', 'Horse'],
    ['🦄', 'Unicorn'],
    ['🐷', 'Pig'],
    ['🐘', 'Elephant'],
  ],
) {
  return {
    sas: { emoji } as {
      emoji?: [string, string][];
      decimal?: [number, number, number];
    },
    confirm: vi.fn().mockResolvedValue(undefined),
    mismatch: vi.fn(),
    cancel: vi.fn(),
  };
}

function fakeVerifier() {
  const e = fakeEmitter();
  let currentSas: ReturnType<typeof fakeSas> | null = null;
  let currentQr: {
    confirm: ReturnType<typeof vi.fn>;
    cancel: ReturnType<typeof vi.fn>;
  } | null = null;
  return {
    ...e,
    verify: vi.fn().mockResolvedValue(undefined),
    cancel: vi.fn(),
    getShowSasCallbacks: () => currentSas,
    getReciprocateQrCodeCallbacks: () => currentQr,
    showSas(sas: ReturnType<typeof fakeSas>) {
      currentSas = sas;
      e.emit(VerifierEvent.ShowSas, sas);
    },
    showReciprocateQr(qr: NonNullable<typeof currentQr>) {
      currentQr = qr;
      e.emit(VerifierEvent.ShowReciprocateQr, qr);
    },
    fireCancel() {
      e.emit(VerifierEvent.Cancel, new Error('x'));
    },
  };
}

function fakeRequest(
  opts: {
    phase?: VerificationPhase;
    initiatedByMe?: boolean;
    otherDeviceId?: string;
    cancellationCode?: string | null;
    otherUserId?: string;
    isSelfVerification?: boolean;
    supportedMethods?: string[];
  } = {},
) {
  const e = fakeEmitter();
  let verifier: ReturnType<typeof fakeVerifier> | null = null;
  const req = {
    ...e,
    phase: opts.phase ?? VerificationPhase.Requested,
    initiatedByMe: opts.initiatedByMe ?? false,
    accepting: false,
    declining: false,
    isSelfVerification: opts.isSelfVerification ?? true,
    otherUserId: opts.otherUserId ?? '@me:hs',
    otherDeviceId: (opts.otherDeviceId ?? 'OTHER') as string | undefined,
    cancellationCode: opts.cancellationCode ?? null,
    accept: vi.fn().mockResolvedValue(undefined),
    cancel: vi.fn().mockResolvedValue(undefined),
    startVerification: vi.fn(),
    generateQRCode: vi.fn(),
    scanQRCode: vi.fn(),
    otherPartySupportsMethod: vi.fn((method: string) =>
      (opts.supportedMethods ?? []).includes(method),
    ),
    get verifier() {
      return verifier;
    },
    attachVerifier(v: ReturnType<typeof fakeVerifier>) {
      verifier = v;
    },
    setPhase(p: VerificationPhase) {
      req.phase = p;
      // The SDK no longer knows the other device once a request is done.
      if (p === VerificationPhase.Done) req.otherDeviceId = undefined;
      e.emit(VerificationRequestEvent.Change);
    },
  };
  return req;
}

const activeUserId = signal<string | null>(null);

function setup(
  opts: {
    inProgress?: ReturnType<typeof fakeRequest>;
    /** Whether THIS device is verified; `null` is the unknown/unavailable health state. */
    thisDeviceVerified?: boolean | null;
    /** What the device list answers with. */
    devices?: Observable<DeviceInfo[]>;
    /** Whether this device holds the private user-signing key. */
    userSigningKey?: boolean;
    /** Whether this device holds the private self-signing key. */
    selfSigningKey?: boolean;
    /** Own devices the account has signed; tests may add to it later. */
    signedDevices?: Set<string>;
  } = {},
) {
  const crypto = {
    getCrossSigningStatus: vi.fn(async () => ({
      privateKeysCachedLocally: {
        userSigningKey: opts.userSigningKey ?? true,
        selfSigningKey: opts.selfSigningKey ?? true,
      },
    })),
    getDeviceVerificationStatus: vi.fn(
      async (_userId: string, deviceId: string) => ({
        crossSigningVerified: opts.signedDevices?.has(deviceId) ?? false,
      }),
    ),
    userHasCrossSigningKeys: vi.fn().mockResolvedValue(true),
    requestOwnUserVerification: vi.fn(),
    requestDeviceVerification: vi.fn(),
    requestVerificationDM: vi.fn(),
    getVerificationRequestsToDeviceInProgress: vi.fn(() =>
      opts.inProgress ? [opts.inProgress] : [],
    ),
  };
  const client = {
    ...fakeEmitter(),
    getCrypto: () => crypto,
    getUserId: () => '@me:hs',
    isUserIgnored: (id: string) => id === '@ignored:hs',
    getDeviceId: () => 'THIS',
  };

  // The MatrixClient itself is a matrix-js-sdk object we must never build for real,
  // so we keep the hand-rolled emitter fake above and expose it through a ng-mocks
  // mock of MatrixClientService (its `isInitialized`/`instance` getters overridden).
  const thisDeviceVerified = signal<boolean | null>(
    opts.thisDeviceVerified ?? null,
  );
  const list = vi.fn(() => opts.devices ?? of<DeviceInfo[]>([]));
  TestBed.configureTestingModule({
    providers: [
      TrustVerificationService,
      MockProvider(TrustHealthService, { thisDeviceVerified }),
      MockProvider(TrustDevicesService, { list }),
      MockProvider(MatrixClientService, {
        isInitialized: true,
        instance: client as unknown as MatrixClient,
        // Writable so a test can drive an account switch; the projection re-wires off it.
        activeUserId: activeUserId.asReadonly(),
      }),
    ],
  });
  const matrix = TestBed.inject(MatrixClientService);
  return {
    svc: TestBed.inject(TrustVerificationService),
    crypto,
    client,
    matrix,
    thisDeviceVerified,
    list,
    health: TestBed.inject(TrustHealthService),
  };
}

describe('TrustVerificationService', () => {
  beforeEach(() => TestBed.resetTestingModule());

  it('adopts an in-progress request on connect', () => {
    const req = fakeRequest({
      phase: VerificationPhase.Ready,
      initiatedByMe: true,
    });
    const { svc } = setup({ inProgress: req });

    svc.runProjection().subscribe();

    expect(svc.active()?.stage).toBe('ready');
    expect(svc.active()?.incoming).toBe(false);
  });

  it('surfaces an incoming verification request', () => {
    const { svc, client } = setup();
    svc.runProjection().subscribe();

    client.emit(
      CryptoEvent.VerificationRequestReceived,
      fakeRequest({ otherDeviceId: 'PHONE' }),
    );

    expect(svc.active()).toMatchObject({
      stage: 'requested',
      incoming: true,
      otherDeviceId: 'PHONE',
    });
  });

  it('ignores a new incoming request while one is active', () => {
    const { svc, client } = setup();
    svc.runProjection().subscribe();

    client.emit(
      CryptoEvent.VerificationRequestReceived,
      fakeRequest({ otherDeviceId: 'A' }),
    );
    client.emit(
      CryptoEvent.VerificationRequestReceived,
      fakeRequest({ otherDeviceId: 'B' }),
    );

    expect(svc.active()?.otherDeviceId).toBe('A'); // first one kept
  });

  it('does not present a request from someone the account ignores', () => {
    const { svc, client } = setup();
    svc.runProjection().subscribe();

    client.emit(
      CryptoEvent.VerificationRequestReceived,
      fakeRequest({ otherUserId: '@ignored:hs', isSelfVerification: false }),
    );
    expect(svc.active()).toBeNull();

    client.emit(
      CryptoEvent.VerificationRequestReceived,
      fakeRequest({ otherUserId: '@ignored:hs', isSelfVerification: true }),
    );
    expect(svc.active()?.isSelfVerification).toBe(true);
  });

  it('starts a cross-user verification over a DM and adopts it', async () => {
    const { svc, crypto } = setup();
    svc.runProjection().subscribe();
    const req = fakeRequest({
      phase: VerificationPhase.Requested,
      initiatedByMe: true,
      otherUserId: '@bob:hs',
      isSelfVerification: false,
    });
    crypto.requestVerificationDM.mockResolvedValue(req);

    await firstValueFrom(svc.startUserVerification('@bob:hs', of('!dm:hs')));

    expect(crypto.requestVerificationDM).toHaveBeenCalledWith(
      '@bob:hs',
      '!dm:hs',
    );
    expect(svc.active()?.otherUserId).toBe('@bob:hs');
    expect(svc.active()?.isSelfVerification).toBe(false);
  });

  // Without the private user-signing key the emoji flow runs to "done" and signs nobody.
  it('refuses to start verifying another user from a device that cannot sign users', async () => {
    const { svc, crypto } = setup({ userSigningKey: false });
    const directRoom = vi.fn(() => of('!dm:hs'));

    await expect(
      firstValueFrom(svc.startUserVerification('@bob:hs', defer(directRoom))),
    ).rejects.toMatchObject({
      operation: 'start-verification',
      kind: 'not-ready',
      recovery: 'review-security-settings',
    });
    expect(directRoom).not.toHaveBeenCalled();
    expect(crypto.requestVerificationDM).not.toHaveBeenCalled();
    expect(svc.active()).toBeNull();
  });

  it('refuses to accept another user’s request on a device that cannot sign users', async () => {
    const { svc, client } = setup({ userSigningKey: false });
    svc.runProjection().subscribe();
    const req = fakeRequest({
      otherUserId: '@bob:hs',
      isSelfVerification: false,
    });
    client.emit(CryptoEvent.VerificationRequestReceived, req);

    await expect(firstValueFrom(svc.accept())).rejects.toMatchObject({
      operation: 'accept-verification',
      kind: 'not-ready',
      recovery: 'review-security-settings',
    });
    expect(req.accept).not.toHaveBeenCalled();
    // Still shown, so the user can decline it or finish setup: never dropped.
    expect(svc.active()).toMatchObject({ stage: 'requested', incoming: true });
  });

  // This is how a device without the keys gets them.
  it('still accepts and starts self-verification on a device that cannot sign users', async () => {
    const { svc, client, crypto, health } = setup({ userSigningKey: false });
    svc.runProjection().subscribe();
    const req = fakeRequest({ isSelfVerification: true });
    client.emit(CryptoEvent.VerificationRequestReceived, req);

    await firstValueFrom(svc.accept());
    expect(req.accept).toHaveBeenCalledOnce();

    req.setPhase(VerificationPhase.Done);
    expect(health.reconcile).toHaveBeenCalledOnce();

    svc.dismiss();
    crypto.requestOwnUserVerification.mockResolvedValue(
      fakeRequest({ initiatedByMe: true }),
    );
    await firstValueFrom(svc.startSelfVerification(), {
      defaultValue: undefined,
    });
    expect(svc.active()?.isSelfVerification).toBe(true);
  });

  it('sends the request to one session when it is named', async () => {
    const { svc, crypto } = setup();
    crypto.requestDeviceVerification.mockResolvedValue(
      fakeRequest({ initiatedByMe: true, isSelfVerification: true }),
    );

    await firstValueFrom(svc.startSelfVerification('TABLET'), {
      defaultValue: undefined,
    });

    expect(crypto.requestDeviceVerification).toHaveBeenCalledWith(
      '@me:hs',
      'TABLET',
    );
    expect(crypto.requestOwnUserVerification).not.toHaveBeenCalled();
    expect(svc.active()).toMatchObject({ stage: 'requested', incoming: false });
  });

  it('waits for the counterpart identity before sending and presenting verification', async () => {
    const { svc, crypto, client } = setup();
    let identityReady = false;
    crypto.userHasCrossSigningKeys.mockImplementation(
      async () => identityReady,
    );
    crypto.requestVerificationDM.mockImplementation(async () => {
      if (!identityReady) throw new Error('unknown userId');
      return fakeRequest({
        initiatedByMe: true,
        otherUserId: '@bob:hs',
        isSelfVerification: false,
      });
    });
    const outcome = firstValueFrom(
      svc.startUserVerification('@bob:hs', of('!dm:hs')),
    ).then(
      () => 'started',
      () => 'failed',
    );
    await Promise.resolve();

    expect(crypto.requestVerificationDM).not.toHaveBeenCalled();
    expect(svc.active()).toBeNull();

    identityReady = true;
    client.emit(CryptoEvent.UserTrustStatusChanged, '@bob:hs');

    await expect(outcome).resolves.toBe('started');
    expect(svc.active()).toMatchObject({
      stage: 'requested',
      otherUserId: '@bob:hs',
      isSelfVerification: false,
    });
  });

  it('reports unavailable identity finitely and ignores a later refresh', async () => {
    vi.useFakeTimers();
    const { svc, crypto, client } = setup();
    crypto.userHasCrossSigningKeys.mockResolvedValue(false);
    crypto.requestVerificationDM.mockResolvedValue(fakeRequest());
    const errors: unknown[] = [];
    const attempt = svc
      .startUserVerification('@bob:hs', of('!dm:hs'))
      .subscribe({
        error: (error: unknown) => errors.push(error),
      });
    try {
      await vi.advanceTimersByTimeAsync(30_000);
      expect(errors).toEqual([
        expect.objectContaining({
          operation: 'start-verification',
          kind: 'not-ready',
          recovery: 'retry',
        }),
      ]);
      crypto.userHasCrossSigningKeys.mockResolvedValue(true);
      client.emit(CryptoEvent.UserTrustStatusChanged, '@bob:hs');
      await vi.advanceTimersByTimeAsync(0);
      expect(crypto.requestVerificationDM).not.toHaveBeenCalled();
      expect(svc.active()).toBeNull();
    } finally {
      attempt.unsubscribe();
      vi.useRealTimers();
    }
  });

  it('stops pending verification startup when the session lifetime ends', async () => {
    const { svc, crypto, client } = setup();
    crypto.userHasCrossSigningKeys.mockResolvedValue(false);
    crypto.requestVerificationDM.mockResolvedValue(fakeRequest());
    const lifetime = svc.runProjection().subscribe();
    const attempt = svc
      .startUserVerification('@bob:hs', of('!dm:hs'))
      .subscribe();
    await Promise.resolve();

    lifetime.unsubscribe();
    crypto.userHasCrossSigningKeys.mockResolvedValue(true);
    client.emit(CryptoEvent.UserTrustStatusChanged, '@bob:hs');
    await new Promise<void>((resolve) => queueMicrotask(resolve));
    await new Promise<void>((resolve) => queueMicrotask(resolve));

    try {
      expect(attempt.closed).toBe(true);
      expect(crypto.requestVerificationDM).not.toHaveBeenCalled();
      expect(svc.active()).toBeNull();
    } finally {
      attempt.unsubscribe();
    }
  });

  it.each(['signed out', 'replaced'])(
    'does not send after the captured Account client is %s during identity lookup',
    async (transition) => {
      const { svc, crypto, client, matrix } = setup();
      let ready!: (value: boolean) => void;
      crypto.userHasCrossSigningKeys.mockReturnValue(
        new Promise<boolean>((resolve) => {
          ready = resolve;
        }),
      );
      crypto.requestVerificationDM.mockResolvedValue(fakeRequest());
      const outcome = firstValueFrom(
        svc.startUserVerification('@bob:hs', of('!dm:hs')),
      ).catch((error: unknown) => error);

      if (transition === 'signed out') {
        ngMocks.stubMember(matrix, 'isInitialized', false);
      } else {
        ngMocks.stubMember(matrix, 'instance', {
          ...client,
        } as unknown as MatrixClient);
      }
      ready(true);

      await expect(outcome).resolves.toMatchObject({ kind: 'stale-state' });
      expect(crypto.requestVerificationDM).not.toHaveBeenCalled();
      expect(svc.active()).toBeNull();
    },
  );

  it('retains the initiating Account while its direct room is being created', async () => {
    const { svc, crypto, client, matrix } = setup();
    const directRoom = new Subject<string>();
    const outcome = firstValueFrom(
      svc.startUserVerification('@bob:hs', directRoom),
    ).catch((error: unknown) => error);

    // The direct room is asked for only once this device is known to hold its signing key.
    await vi.waitFor(() => expect(directRoom.observed).toBe(true));
    expect(crypto.userHasCrossSigningKeys).not.toHaveBeenCalled();
    ngMocks.stubMember(matrix, 'instance', {
      ...client,
    } as unknown as MatrixClient);
    directRoom.next('!dm:hs');
    directRoom.complete();

    await expect(outcome).resolves.toMatchObject({ kind: 'stale-state' });
    expect(crypto.userHasCrossSigningKeys).not.toHaveBeenCalled();
    expect(crypto.requestVerificationDM).not.toHaveBeenCalled();
    expect(svc.active()).toBeNull();
  });

  // The DM is created from whichever Account is active when it is subscribed, so an
  // Account replaced during the key check must stop the start before that.
  it('does not ask for the direct room when the Account changes during the key check', async () => {
    const { svc, crypto, client, matrix } = setup();
    let answer!: () => void;
    crypto.getCrossSigningStatus.mockReturnValue(
      new Promise((resolve) => {
        answer = () =>
          resolve({
            privateKeysCachedLocally: {
              userSigningKey: true,
              selfSigningKey: true,
            },
          });
      }),
    );
    const directRoom = new Subject<string>();
    const outcome = firstValueFrom(
      svc.startUserVerification('@bob:hs', directRoom),
    ).catch((error: unknown) => error);
    await vi.waitFor(() =>
      expect(crypto.getCrossSigningStatus).toHaveBeenCalled(),
    );

    ngMocks.stubMember(matrix, 'instance', {
      ...client,
    } as unknown as MatrixClient);
    answer();

    await expect(outcome).resolves.toMatchObject({ kind: 'stale-state' });
    expect(directRoom.observed).toBe(false);
  });

  it('does not accept a request that was replaced during the key check', async () => {
    const { svc, crypto, client } = setup();
    svc.runProjection().subscribe();
    const req = fakeRequest({
      otherUserId: '@bob:hs',
      isSelfVerification: false,
    });
    client.emit(CryptoEvent.VerificationRequestReceived, req);
    let answer!: () => void;
    crypto.getCrossSigningStatus.mockReturnValue(
      new Promise((resolve) => {
        answer = () =>
          resolve({
            privateKeysCachedLocally: {
              userSigningKey: true,
              selfSigningKey: true,
            },
          });
      }),
    );
    const outcome = firstValueFrom(svc.accept()).catch(
      (error: unknown) => error,
    );
    await vi.waitFor(() =>
      expect(crypto.getCrossSigningStatus).toHaveBeenCalled(),
    );

    svc.dismiss();
    answer();

    await expect(outcome).resolves.toMatchObject({
      operation: 'accept-verification',
      kind: 'stale-state',
    });
    expect(req.accept).not.toHaveBeenCalled();
  });

  // The projected key status only follows health events, so a request from another user
  // is the moment to read it again: a stale "cannot sign" would hide Accept.
  it('re-reads this device’s health when another user’s request arrives', () => {
    const { svc, client, health } = setup();
    svc.runProjection().subscribe();

    client.emit(CryptoEvent.VerificationRequestReceived, fakeRequest());
    expect(health.reconcile).not.toHaveBeenCalled();
    svc.dismiss();

    client.emit(
      CryptoEvent.VerificationRequestReceived,
      fakeRequest({ otherUserId: '@bob:hs', isSelfVerification: false }),
    );
    expect(health.reconcile).toHaveBeenCalledOnce();
  });

  it.each(['unsubscribe', 'session end', 'Account replacement'])(
    'cancels an unadopted request that arrives after %s',
    async (transition) => {
      const { svc, crypto, client, matrix } = setup();
      const request = fakeRequest();
      let sent!: (value: ReturnType<typeof fakeRequest>) => void;
      crypto.requestVerificationDM.mockReturnValue(
        new Promise<ReturnType<typeof fakeRequest>>((resolve) => {
          sent = resolve;
        }),
      );
      const lifetime = svc.runProjection().subscribe();
      const errors: unknown[] = [];
      const attempt = svc
        .startUserVerification('@bob:hs', of('!dm:hs'))
        .subscribe({
          error: (error: unknown) => errors.push(error),
        });
      await vi.waitFor(() =>
        expect(crypto.requestVerificationDM).toHaveBeenCalled(),
      );

      if (transition === 'unsubscribe') attempt.unsubscribe();
      else if (transition === 'session end') lifetime.unsubscribe();
      else {
        ngMocks.stubMember(matrix, 'instance', {
          ...client,
        } as unknown as MatrixClient);
      }
      sent(request);

      try {
        await vi.waitFor(() => expect(request.cancel).toHaveBeenCalledOnce());
        expect(svc.active()).toBeNull();
        if (transition === 'Account replacement') {
          expect(errors).toEqual([
            expect.objectContaining({ kind: 'stale-state' }),
          ]);
        }
      } finally {
        attempt.unsubscribe();
        lifetime.unsubscribe();
      }
    },
  );

  it('clears an active verification on disconnect even if connect never ran', async () => {
    // A verification can be started without connect(): startSelfVerification adopts the
    // request directly. The projection's reset only runs when listeners were attached,
    // so disconnect() has to clear unconditionally or the host keeps presenting a dead
    // request.
    const { svc, crypto } = setup();
    const req = fakeRequest({
      phase: VerificationPhase.Requested,
      initiatedByMe: true,
    });
    crypto.requestOwnUserVerification.mockResolvedValue(req);
    await firstValueFrom(svc.startSelfVerification());
    expect(svc.active()).not.toBeNull();

    const lifetime = svc.runProjection().subscribe();
    lifetime.unsubscribe();

    expect(svc.active()).toBeNull();
  });

  it('drives the SAS flow: start → waiting → emoji shown', async () => {
    const { svc, crypto } = setup();
    svc.runProjection().subscribe();
    const req = fakeRequest({
      phase: VerificationPhase.Ready,
      initiatedByMe: true,
    });
    crypto.requestOwnUserVerification.mockResolvedValue(req);

    await firstValueFrom(svc.startSelfVerification());
    expect(svc.active()?.stage).toBe('ready');

    const verifier = fakeVerifier();
    req.startVerification.mockResolvedValue(verifier);
    await firstValueFrom(svc.startSas());
    req.setPhase(VerificationPhase.Started);

    expect(verifier.verify).toHaveBeenCalledOnce();
    expect(svc.active()?.stage).toBe('waiting'); // started, no emoji yet

    verifier.showSas(fakeSas());
    expect(svc.active()?.stage).toBe('sas-shown');
    expect(svc.active()?.emoji).toHaveLength(7);
    expect(svc.active()?.emoji?.[0]).toEqual({ glyph: '🐶', name: 'Dog' });
  });

  it('cancels a self-verification request that answers after an account switch', async () => {
    const { svc, crypto, matrix } = setup();
    let resolveRequest!: (request: ReturnType<typeof fakeRequest>) => void;
    crypto.requestOwnUserVerification.mockReturnValue(
      new Promise((resolve) => {
        resolveRequest = resolve;
      }),
    );
    const start = firstValueFrom(svc.startSelfVerification());

    ngMocks.stubMember(matrix, 'instance', {
      ...fakeEmitter(),
      getCrypto: () => ({}),
      getUserId: () => '@b:hs',
    } as unknown as MatrixClient);
    const request = fakeRequest({ initiatedByMe: true });
    resolveRequest(request);

    await expect(start).rejects.toMatchObject({ kind: 'stale-state' });
    expect(request.cancel).toHaveBeenCalledOnce();
    expect(svc.active()).toBeNull();
  });

  it('cancels a late SAS verifier instead of attaching it to a replacement request', async () => {
    const { svc, client } = setup();
    svc.runProjection().subscribe();
    const oldRequest = fakeRequest({ phase: VerificationPhase.Ready });
    let resolveStart!: (verifier: ReturnType<typeof fakeVerifier>) => void;
    oldRequest.startVerification.mockReturnValue(
      new Promise((resolve) => {
        resolveStart = resolve;
      }),
    );
    client.emit(CryptoEvent.VerificationRequestReceived, oldRequest);
    const start = firstValueFrom(svc.startSas());

    oldRequest.setPhase(VerificationPhase.Cancelled);
    const replacement = fakeRequest({ phase: VerificationPhase.Ready });
    client.emit(CryptoEvent.VerificationRequestReceived, replacement);
    const staleVerifier = fakeVerifier();
    resolveStart(staleVerifier);
    await start;

    expect(staleVerifier.cancel).toHaveBeenCalledOnce();
    expect(staleVerifier.verify).not.toHaveBeenCalled();
    const verifier = fakeVerifier();
    replacement.startVerification.mockResolvedValue(verifier);
    await firstValueFrom(svc.startSas());
    expect(verifier.verify).toHaveBeenCalledOnce();
  });

  it('offers QR directions only for self-verification methods the other device supports', () => {
    const { svc, client } = setup();
    svc.runProjection().subscribe();
    client.emit(
      CryptoEvent.VerificationRequestReceived,
      fakeRequest({
        phase: VerificationPhase.Ready,
        supportedMethods: ['m.qr_code.scan.v1', 'm.qr_code.show.v1'],
      }),
    );

    expect(svc.active()).toMatchObject({
      qrShowAvailable: true,
      qrScanAvailable: true,
    });

    const crossUser = fakeRequest({
      phase: VerificationPhase.Ready,
      isSelfVerification: false,
      supportedMethods: ['m.qr_code.scan.v1', 'm.qr_code.show.v1'],
    });
    svc.dismiss();
    client.emit(CryptoEvent.VerificationRequestReceived, crossUser);

    expect(svc.active()).toMatchObject({
      qrShowAvailable: false,
      qrScanAvailable: false,
    });
  });

  it('does not expose QR bytes until the user explicitly asks to show them', async () => {
    const { svc, client } = setup();
    svc.runProjection().subscribe();
    const req = fakeRequest({
      phase: VerificationPhase.Ready,
      supportedMethods: ['m.qr_code.scan.v1'],
    });
    const payload = new Uint8ClampedArray([0, 255, 7, 128]);
    req.generateQRCode.mockResolvedValue(payload);
    client.emit(CryptoEvent.VerificationRequestReceived, req);

    const emitted = await firstValueFrom(svc.showQr());

    expect(svc.active()?.stage).toBe('qr-shown');
    expect(emitted).toEqual(payload);
    expect(emitted).not.toBe(payload);
    expect(svc.active()).not.toHaveProperty('qrCodeData');
  });

  it('shows the same QR code again after going back to the method chooser', async () => {
    const { svc, client } = setup();
    svc.runProjection().subscribe();
    const req = fakeRequest({
      phase: VerificationPhase.Ready,
      supportedMethods: ['m.qr_code.scan.v1'],
    });
    req.generateQRCode.mockResolvedValue(new Uint8ClampedArray([1, 2, 3]));
    client.emit(CryptoEvent.VerificationRequestReceived, req);

    await firstValueFrom(svc.showQr());
    svc.hideQr();
    await expect(firstValueFrom(svc.showQr())).resolves.toEqual(
      new Uint8ClampedArray([1, 2, 3]),
    );

    expect(req.generateQRCode).toHaveBeenCalledOnce();
    expect(svc.active()?.stage).toBe('qr-shown');
  });

  it('drops the sensitive QR payload once a verification method starts', async () => {
    const { svc, client } = setup();
    svc.runProjection().subscribe();
    const req = fakeRequest({
      phase: VerificationPhase.Ready,
      supportedMethods: ['m.qr_code.scan.v1'],
    });
    req.generateQRCode.mockResolvedValue(new Uint8ClampedArray([1, 2, 3]));
    client.emit(CryptoEvent.VerificationRequestReceived, req);
    await firstValueFrom(svc.showQr());

    const verifier = fakeVerifier();
    req.attachVerifier(verifier);
    req.setPhase(VerificationPhase.Started);

    expect(svc.active()).not.toHaveProperty('qrCodeData');
  });

  it('does not retain a QR payload generated after the request has started', async () => {
    const { svc, client } = setup();
    svc.runProjection().subscribe();
    const req = fakeRequest({
      phase: VerificationPhase.Ready,
      supportedMethods: ['m.qr_code.scan.v1'],
    });
    let resolveQr!: (payload: Uint8ClampedArray) => void;
    req.generateQRCode.mockReturnValue(
      new Promise((resolve) => {
        resolveQr = resolve;
      }),
    );
    client.emit(CryptoEvent.VerificationRequestReceived, req);

    const showQr = firstValueFrom(svc.showQr());
    req.attachVerifier(fakeVerifier());
    req.setPhase(VerificationPhase.Started);
    resolveQr(new Uint8ClampedArray([1, 2, 3]));
    await expect(showQr).rejects.toMatchObject({
      kind: 'stale-state',
      operation: 'show-qr',
    });

    expect(svc.active()).not.toHaveProperty('qrCodeData');
    expect(svc.active()?.stage).toBe('waiting');
  });

  it('drops the sensitive QR payload when the request is cancelled', async () => {
    const { svc, client } = setup();
    svc.runProjection().subscribe();
    const req = fakeRequest({
      phase: VerificationPhase.Ready,
      supportedMethods: ['m.qr_code.scan.v1'],
    });
    req.generateQRCode.mockResolvedValue(new Uint8ClampedArray([1, 2, 3]));
    client.emit(CryptoEvent.VerificationRequestReceived, req);
    await firstValueFrom(svc.showQr());

    req.setPhase(VerificationPhase.Cancelled);

    expect(svc.active()).not.toHaveProperty('qrCodeData');
    expect(svc.active()?.stage).toBe('cancelled');
  });

  it('keeps SAS available when QR generation has no usable payload', async () => {
    const { svc, client } = setup();
    svc.runProjection().subscribe();
    const req = fakeRequest({
      phase: VerificationPhase.Ready,
      supportedMethods: ['m.qr_code.scan.v1'],
    });
    req.generateQRCode.mockResolvedValue(undefined);
    client.emit(CryptoEvent.VerificationRequestReceived, req);

    await expect(firstValueFrom(svc.showQr())).rejects.toThrow(
      /QR verification isn’t available/i,
    );
    expect(svc.active()?.stage).toBe('ready');
  });

  it('passes scanned bytes to the SDK unchanged and drives its verifier', async () => {
    const { svc, client } = setup();
    svc.runProjection().subscribe();
    const req = fakeRequest({
      phase: VerificationPhase.Ready,
      supportedMethods: ['m.qr_code.show.v1'],
    });
    const verifier = fakeVerifier();
    req.scanQRCode.mockResolvedValue(verifier);
    client.emit(CryptoEvent.VerificationRequestReceived, req);
    const payload = new Uint8ClampedArray([0, 255, 7, 128]);

    await firstValueFrom(svc.scanQr(payload));

    expect(req.scanQRCode).toHaveBeenCalledWith(payload);
    expect(verifier.verify).toHaveBeenCalledOnce();
    expect(svc.active()?.stage).toBe('waiting');
  });

  it('says a scanned code belongs to something else when the verification is untouched by it', async () => {
    const { svc, client } = setup();
    svc.runProjection().subscribe();
    const req = fakeRequest({ phase: VerificationPhase.Ready });
    req.scanQRCode.mockRejectedValue(
      new Error('the decoded QR code is missing the Matrix header'),
    );
    client.emit(CryptoEvent.VerificationRequestReceived, req);
    const scan = svc.scanQr(new Uint8ClampedArray([1, 2, 3]));

    await expect(firstValueFrom(scan)).rejects.toMatchObject({
      operation: 'scan-qr',
      messageKey: 'trust.qrWrongCode',
    });
    expect(svc.active()?.stage).toBe('ready');
  });

  it('names no cause when it does not know why a scanned code was refused', async () => {
    const { svc, client } = setup();
    svc.runProjection().subscribe();
    const req = fakeRequest({ phase: VerificationPhase.Ready });
    req.scanQRCode.mockRejectedValue(
      new Error('The user @me:hs is missing a valid cross signing identity'),
    );
    client.emit(CryptoEvent.VerificationRequestReceived, req);

    await expect(
      firstValueFrom(svc.scanQr(new Uint8ClampedArray([1, 2, 3]))),
    ).rejects.toMatchObject({ messageKey: 'trust.qrRefused' });
    expect(svc.active()?.stage).toBe('ready');
    expect(req.cancel).not.toHaveBeenCalled();
  });

  it('stops the verification when the keys in a scanned code do not match', async () => {
    const { svc, client } = setup();
    svc.runProjection().subscribe();
    const req = fakeRequest({ phase: VerificationPhase.Ready });
    req.scanQRCode.mockRejectedValue(
      new Error(
        "The keys that are being verified didn't match (expected a, found b)",
      ),
    );
    // The other device may be out of reach; the warning must show all the same.
    req.cancel.mockRejectedValue(new Error('offline'));
    client.emit(CryptoEvent.VerificationRequestReceived, req);

    await firstValueFrom(svc.scanQr(new Uint8ClampedArray([1, 2, 3])));

    expect(req.cancel).toHaveBeenCalledOnce();
    expect(svc.active()).toMatchObject({
      stage: 'cancelled',
      cancelReasonKey: 'crypto.verify.stopped.mismatchedKeys',
    });

    svc.dismiss();
    client.emit(CryptoEvent.VerificationRequestReceived, fakeRequest());
    expect(svc.active()).toMatchObject({
      stage: 'requested',
      cancelReasonKey: null,
    });
  });

  it('blames the homeserver when the right code was scanned but the answer cannot be sent', async () => {
    const { svc, client } = setup();
    svc.runProjection().subscribe();
    const req = fakeRequest({ phase: VerificationPhase.Ready });
    req.scanQRCode.mockImplementation(async () => {
      req.phase = VerificationPhase.Started;
      throw new Error('offline');
    });
    client.emit(CryptoEvent.VerificationRequestReceived, req);

    await expect(
      firstValueFrom(svc.scanQr(new Uint8ClampedArray([1, 2, 3]))),
    ).rejects.toMatchObject({ messageKey: 'trust.serverFailure' });
  });

  it('cancels a late QR verifier instead of attaching it to a replacement request', async () => {
    const { svc, client } = setup();
    svc.runProjection().subscribe();
    const oldRequest = fakeRequest({
      phase: VerificationPhase.Ready,
      supportedMethods: ['m.qr_code.show.v1'],
    });
    let resolveScan!: (verifier: ReturnType<typeof fakeVerifier>) => void;
    oldRequest.scanQRCode.mockReturnValue(
      new Promise((resolve) => {
        resolveScan = resolve;
      }),
    );
    client.emit(CryptoEvent.VerificationRequestReceived, oldRequest);
    const scan = firstValueFrom(
      svc.scanQr(new Uint8ClampedArray([0, 255, 7, 128])),
    );

    oldRequest.setPhase(VerificationPhase.Cancelled);
    const replacement = fakeRequest({
      phase: VerificationPhase.Ready,
      otherDeviceId: 'REPLACEMENT',
    });
    client.emit(CryptoEvent.VerificationRequestReceived, replacement);
    const staleVerifier = fakeVerifier();
    resolveScan(staleVerifier);
    await scan;

    expect(staleVerifier.cancel).toHaveBeenCalledOnce();
    expect(staleVerifier.verify).not.toHaveBeenCalled();
    expect(svc.active()).toMatchObject({
      stage: 'ready',
      otherDeviceId: 'REPLACEMENT',
    });
  });

  it('asks before reciprocating a scan and confirms through the SDK callback', async () => {
    const { svc, client } = setup();
    svc.runProjection().subscribe();
    const req = fakeRequest({ phase: VerificationPhase.Started });
    const verifier = fakeVerifier();
    req.attachVerifier(verifier);
    client.emit(CryptoEvent.VerificationRequestReceived, req);
    const qr = { confirm: vi.fn(), cancel: vi.fn() };

    verifier.showReciprocateQr(qr);
    expect(svc.active()?.stage).toBe('qr-confirm');

    await firstValueFrom(svc.confirmQr());
    expect(qr.confirm).toHaveBeenCalledOnce();
    expect(svc.active()?.stage).toBe('waiting');
  });

  it('confirms the SAS via the verifier callbacks', async () => {
    const { svc, client } = setup();
    svc.runProjection().subscribe();
    const req = fakeRequest({ phase: VerificationPhase.Started });
    const verifier = fakeVerifier();
    req.attachVerifier(verifier);
    client.emit(CryptoEvent.VerificationRequestReceived, req);

    const sas = fakeSas();
    verifier.showSas(sas);
    expect(svc.active()?.sasConfirmed).toBe(false);
    await firstValueFrom(svc.confirmSas());

    expect(sas.confirm).toHaveBeenCalledOnce();
    // Our MAC is out but the other side hasn't answered, so the phase is still Started:
    // the flag is what lets the UI show the wait instead of asking again.
    expect(svc.active()?.stage).toBe('sas-shown');
    expect(svc.active()?.sasConfirmed).toBe(true);
  });

  // The spinner has to answer the click, not the round-trip: `confirm()` only resolves
  // once the MAC is queued, which on a slow link is exactly the gap we are covering.
  it('starts waiting as soon as the answer is given, not when it lands', async () => {
    const { svc, client } = setup();
    svc.runProjection().subscribe();
    const req = fakeRequest({ phase: VerificationPhase.Started });
    const verifier = fakeVerifier();
    req.attachVerifier(verifier);
    client.emit(CryptoEvent.VerificationRequestReceived, req);

    const sas = fakeSas();
    let queueTheMac!: () => void;
    sas.confirm.mockReturnValue(
      new Promise<void>((resolve) => (queueTheMac = resolve)),
    );
    verifier.showSas(sas);

    const confirmed = firstValueFrom(svc.confirmSas());
    expect(svc.active()?.sasConfirmed).toBe(true);

    queueTheMac();
    await confirmed;
    expect(svc.active()?.sasConfirmed).toBe(true);
  });

  it('goes back to asking when the SAS is shown again', async () => {
    const { svc, client } = setup();
    svc.runProjection().subscribe();
    const req = fakeRequest({ phase: VerificationPhase.Started });
    const verifier = fakeVerifier();
    req.attachVerifier(verifier);
    client.emit(CryptoEvent.VerificationRequestReceived, req);

    verifier.showSas(fakeSas());
    await firstValueFrom(svc.confirmSas());
    expect(svc.active()?.sasConfirmed).toBe(true);

    verifier.showSas(fakeSas());

    expect(svc.active()?.sasConfirmed).toBe(false);
  });

  // A stale wait carried into the next verification would show a spinner on a screen
  // that has not been answered yet — and hide the answer buttons with it.
  it('starts the next verification asking, not waiting', async () => {
    const { svc, client } = setup();
    svc.runProjection().subscribe();
    const req = fakeRequest({ phase: VerificationPhase.Started });
    const verifier = fakeVerifier();
    req.attachVerifier(verifier);
    client.emit(CryptoEvent.VerificationRequestReceived, req);

    verifier.showSas(fakeSas());
    await firstValueFrom(svc.confirmSas());
    expect(svc.active()?.sasConfirmed).toBe(true);

    // The first one ends, so the next incoming request is adopted in its place.
    req.setPhase(VerificationPhase.Cancelled);
    client.emit(
      CryptoEvent.VerificationRequestReceived,
      fakeRequest({ phase: VerificationPhase.Requested }),
    );

    expect(svc.active()?.stage).toBe('requested');
    expect(svc.active()?.sasConfirmed).toBe(false);
  });

  it('drops back to asking when confirming the SAS fails', async () => {
    const { svc, client } = setup();
    svc.runProjection().subscribe();
    const req = fakeRequest({ phase: VerificationPhase.Started });
    const verifier = fakeVerifier();
    req.attachVerifier(verifier);
    client.emit(CryptoEvent.VerificationRequestReceived, req);

    const sas = fakeSas();
    sas.confirm.mockRejectedValue(new Error('offline'));
    verifier.showSas(sas);

    await expect(firstValueFrom(svc.confirmSas())).rejects.toMatchObject({
      operation: 'confirm-verification',
      kind: 'server-failure',
      recovery: 'retry',
    });
    expect(svc.active()?.sasConfirmed).toBe(false);
  });

  // A client that offers decimals but not emoji yields a SAS with no emoji. This app shows
  // no decimals, so a confirmation would vouch for a comparison nobody made.
  it('refuses to confirm a SAS that has no emoji to compare', async () => {
    const { svc, client } = setup();
    svc.runProjection().subscribe();
    const req = fakeRequest({ phase: VerificationPhase.Started });
    const verifier = fakeVerifier();
    req.attachVerifier(verifier);
    client.emit(CryptoEvent.VerificationRequestReceived, req);

    const sas = fakeSas();
    sas.sas = { decimal: [1111, 2222, 3333] };
    verifier.showSas(sas);
    expect(svc.active()?.emoji).toBeNull();

    await expect(firstValueFrom(svc.confirmSas())).rejects.toMatchObject({
      operation: 'confirm-verification',
      kind: 'unsupported',
      recovery: 'none',
    });
    expect(sas.confirm).not.toHaveBeenCalled();
    expect(svc.active()?.sasConfirmed).toBe(false);
  });

  it('cancels with an Error and cancels the request', async () => {
    const { svc, client } = setup();
    svc.runProjection().subscribe();
    const req = fakeRequest({ phase: VerificationPhase.Started });
    const verifier = fakeVerifier();
    req.attachVerifier(verifier);
    client.emit(CryptoEvent.VerificationRequestReceived, req);

    await firstValueFrom(svc.cancel());

    expect(verifier.cancel).toHaveBeenCalledWith(expect.any(Error));
    expect(req.cancel).toHaveBeenCalledOnce();
  });

  it('maps a mismatched-SAS cancellation to a friendly reason', () => {
    const { svc, client } = setup();
    svc.runProjection().subscribe();
    const req = fakeRequest({ cancellationCode: 'm.mismatched_sas' });
    client.emit(CryptoEvent.VerificationRequestReceived, req);

    req.setPhase(VerificationPhase.Cancelled);

    expect(svc.active()?.stage).toBe('cancelled');
    expect(svc.active()?.cancelReasonKey).toBe(
      'crypto.verify.stopped.mismatchedSas',
    );
  });

  it('says when another of the user’s devices answered the request', () => {
    const { svc, client } = setup();
    svc.runProjection().subscribe();
    const req = fakeRequest({ cancellationCode: 'm.accepted' });
    client.emit(CryptoEvent.VerificationRequestReceived, req);

    req.setPhase(VerificationPhase.Cancelled);

    expect(svc.active()?.cancelReasonKey).toBe(
      'crypto.verify.stopped.answeredElsewhere',
    );
  });

  it.each([
    ['a comparison under way', {}, true],
    ['another person’s request', { isSelfVerification: false }, false],
    ['a request this device sent', { initiatedByMe: true }, false],
  ])(
    'calls %s cancelled, whatever code the other side gives',
    (_what, options, comparing) => {
      const { svc, client } = setup();
      svc.runProjection().subscribe();
      const req = fakeRequest({ cancellationCode: 'm.accepted', ...options });
      client.emit(CryptoEvent.VerificationRequestReceived, req);
      if (comparing) {
        req.attachVerifier(fakeVerifier());
        req.setPhase(VerificationPhase.Started);
      }

      req.setPhase(VerificationPhase.Cancelled);

      expect(svc.active()?.cancelReasonKey).toBe(
        'crypto.verify.stopped.cancelled',
      );
    },
  );

  it('knows whether a verify page is open until the last one closes', () => {
    const { svc } = setup();
    const page = () =>
      createEnvironmentInjector([], TestBed.inject(EnvironmentInjector));
    const routed = page();
    const dialog = page();
    expect(svc.pageOpen()).toBe(false);

    svc.trackPage(routed.get(DestroyRef));
    svc.trackPage(dialog.get(DestroyRef));
    dialog.destroy();
    expect(svc.pageOpen()).toBe(true);

    routed.destroy();
    expect(svc.pageOpen()).toBe(false);
  });

  it('reflects the done stage and dismiss() clears it', () => {
    const { svc, client } = setup();
    svc.runProjection().subscribe();
    const req = fakeRequest();
    client.emit(CryptoEvent.VerificationRequestReceived, req);

    req.setPhase(VerificationPhase.Done);
    expect(svc.active()?.stage).toBe('done');

    svc.dismiss();
    expect(svc.active()).toBeNull();
  });

  it('errors when an action runs with no verification in progress', async () => {
    const { svc } = setup();
    await expect(firstValueFrom(svc.accept())).rejects.toThrow(
      /no verification/i,
    );
  });

  it('rebinds the incoming-request listener onto the newly-active account on a switch', () => {
    // Asserted by behaviour rather than by spying on on/off: after the switch, a request
    // arriving on the OLD client must be ignored and one on the new client adopted.
    const { svc, client, matrix } = setup();
    activeUserId.set('@a:hs');
    svc.runProjection().subscribe();
    TestBed.inject(ApplicationRef).tick(); // effect's first run: still A

    const clientB = {
      ...fakeEmitter(),
      getCrypto: () => ({
        getVerificationRequestsToDeviceInProgress: vi.fn(() => []),
      }),
      getUserId: () => '@b:hs',
    };
    ngMocks.stubMember(matrix, 'instance', clientB as unknown as MatrixClient);
    activeUserId.set('@b:hs');
    TestBed.inject(ApplicationRef).tick();

    client.emit(
      CryptoEvent.VerificationRequestReceived,
      fakeRequest({
        phase: VerificationPhase.Requested,
        otherUserId: '@old:hs',
      }),
    );
    expect(svc.active()).toBeNull(); // the old client no longer reaches us

    clientB.emit(
      CryptoEvent.VerificationRequestReceived,
      fakeRequest({
        phase: VerificationPhase.Requested,
        otherUserId: '@new:hs',
      }),
    );
    expect(svc.active()?.otherUserId).toBe('@new:hs');
  });

  describe('once a verification between the user’s own devices is done', () => {
    async function finish(signedDevices: Set<string>) {
      const result = setup({ signedDevices });
      result.svc.runProjection().subscribe();
      const req = fakeRequest({ otherDeviceId: 'PHONE' });
      result.client.emit(CryptoEvent.VerificationRequestReceived, req);
      req.setPhase(VerificationPhase.Done);
      expect(result.svc.active()?.ownDevicesVerified).toBeNull();
      await vi.waitFor(() =>
        expect(result.svc.active()?.ownDevicesVerified).not.toBeNull(),
      );
      return result;
    }

    it('confirms it when the account has signed both devices', async () => {
      const { svc, crypto } = await finish(new Set(['THIS', 'PHONE']));

      expect(svc.active()?.ownDevicesVerified).toBe(true);
      // A signature sent just now is seen only after the keys are read again.
      expect(crypto.userHasCrossSigningKeys).toHaveBeenCalledWith(
        undefined,
        true,
      );
    });

    it.each([['THIS'], ['PHONE']])(
      'does not confirm it while only %s is signed, until the other one is',
      async (signed) => {
        const signedDevices = new Set([signed]);
        const { svc, client } = await finish(signedDevices);
        expect(svc.active()?.ownDevicesVerified).toBe(false);

        signedDevices.add('THIS').add('PHONE');
        client.emit(CryptoEvent.DevicesUpdated, ['@me:hs']);

        await vi.waitFor(() =>
          expect(svc.active()?.ownDevicesVerified).toBe(true),
        );
      },
    );

    it('confirms a request sent from here, answered by a device not known before', async () => {
      const { svc, crypto } = setup({
        signedDevices: new Set(['THIS', 'PHONE']),
      });
      const req = fakeRequest({
        phase: VerificationPhase.Requested,
        initiatedByMe: true,
      });
      req.otherDeviceId = undefined;
      crypto.requestOwnUserVerification.mockResolvedValue(req);
      await firstValueFrom(svc.startSelfVerification());

      req.otherDeviceId = 'PHONE';
      req.setPhase(VerificationPhase.Ready);
      req.setPhase(VerificationPhase.Done);

      await vi.waitFor(() =>
        expect(svc.active()?.ownDevicesVerified).toBe(true),
      );
    });

    it('does not confirm the next device with the result of the one before', async () => {
      const { svc, crypto } = await finish(new Set(['THIS', 'PHONE']));
      expect(svc.active()?.ownDevicesVerified).toBe(true);
      svc.dismiss();

      const next = fakeRequest({ initiatedByMe: true });
      next.otherDeviceId = undefined;
      crypto.requestOwnUserVerification.mockResolvedValue(next);
      await firstValueFrom(svc.startSelfVerification());
      next.setPhase(VerificationPhase.Done);

      await vi.waitFor(() =>
        expect(svc.active()?.ownDevicesVerified).toBe(false),
      );
    });

    it('says nothing until the keys are read again, whatever changes meanwhile', async () => {
      const signedDevices = new Set<string>();
      const { svc, client, crypto } = setup({ signedDevices });
      svc.runProjection().subscribe();
      let answer!: (has: boolean) => void;
      crypto.userHasCrossSigningKeys.mockReturnValue(
        new Promise<boolean>((resolve) => (answer = resolve)),
      );
      const req = fakeRequest({ otherDeviceId: 'PHONE' });
      client.emit(CryptoEvent.VerificationRequestReceived, req);
      req.setPhase(VerificationPhase.Done);

      client.emit(CryptoEvent.DevicesUpdated, ['@me:hs']);
      await new Promise((resolve) => setTimeout(resolve));
      expect(crypto.getDeviceVerificationStatus).toHaveBeenCalled();
      expect(svc.active()?.ownDevicesVerified).toBeNull();

      signedDevices.add('THIS').add('PHONE');
      answer(true);
      await vi.waitFor(() =>
        expect(svc.active()?.ownDevicesVerified).toBe(true),
      );
    });

    it('does not confirm it when the devices cannot be read', async () => {
      const { svc, client, crypto } = setup();
      svc.runProjection().subscribe();
      crypto.getDeviceVerificationStatus.mockRejectedValue(new Error('store'));
      const req = fakeRequest();
      client.emit(CryptoEvent.VerificationRequestReceived, req);
      req.setPhase(VerificationPhase.Done);

      await vi.waitFor(() =>
        expect(svc.active()?.ownDevicesVerified).toBe(false),
      );
    });
  });

  describe('on a verified device without the key that signs devices', () => {
    const options = { selfSigningKey: false, userSigningKey: false };

    it('refuses to verify a device that is not verified', async () => {
      const { svc, client, crypto } = setup({
        ...options,
        signedDevices: new Set(['THIS']),
      });
      svc.runProjection().subscribe();
      const req = fakeRequest({ otherDeviceId: 'PHONE' });
      client.emit(CryptoEvent.VerificationRequestReceived, req);

      await expect(firstValueFrom(svc.accept())).rejects.toMatchObject({
        operation: 'accept-verification',
        kind: 'not-ready',
        messageKey: 'trust.cannotVerifyDevices',
      });
      expect(req.accept).not.toHaveBeenCalled();
      await expect(
        firstValueFrom(svc.startSelfVerification('PHONE')),
      ).rejects.toMatchObject({ messageKey: 'trust.cannotVerifyDevices' });
      expect(crypto.requestDeviceVerification).not.toHaveBeenCalled();
    });

    it('still answers a verified device, which can send it the keys', async () => {
      const { svc, client } = setup({
        ...options,
        signedDevices: new Set(['THIS', 'PHONE']),
      });
      svc.runProjection().subscribe();
      const req = fakeRequest({ otherDeviceId: 'PHONE' });
      client.emit(CryptoEvent.VerificationRequestReceived, req);

      await firstValueFrom(svc.accept());

      expect(req.accept).toHaveBeenCalledOnce();
    });
  });

  describe('when the active account changes', () => {
    function switchAccount(matrix: MatrixClientService): void {
      ngMocks.stubMember(matrix, 'instance', {
        ...fakeEmitter(),
        getCrypto: () => ({
          getVerificationRequestsToDeviceInProgress: vi.fn(() => []),
        }),
        getUserId: () => '@b:hs',
      } as unknown as MatrixClient);
      activeUserId.set('@b:hs');
      TestBed.inject(ApplicationRef).tick();
    }

    beforeEach(() => activeUserId.set('@a:hs'));
    afterEach(() => activeUserId.set(null));

    it('tells the other device that a verification under way has stopped', () => {
      const { svc, client, matrix } = setup();
      svc.runProjection().subscribe();
      TestBed.inject(ApplicationRef).tick();
      const verifier = fakeVerifier();
      const req = fakeRequest();
      client.emit(CryptoEvent.VerificationRequestReceived, req);
      req.attachVerifier(verifier);
      req.setPhase(VerificationPhase.Started);

      switchAccount(matrix);

      expect(verifier.cancel).toHaveBeenCalledOnce();
      expect(req.cancel).toHaveBeenCalledOnce();
      expect(svc.active()).toBeNull();
    });

    it('tells the other device while the acceptance is still being sent', () => {
      const { svc, client, matrix } = setup();
      svc.runProjection().subscribe();
      TestBed.inject(ApplicationRef).tick();
      const req = fakeRequest();
      client.emit(CryptoEvent.VerificationRequestReceived, req);
      // The SDK keeps the phase at Requested until the acceptance has been sent.
      req.accepting = true;

      switchAccount(matrix);

      expect(req.cancel).toHaveBeenCalledOnce();
      expect(svc.active()).toBeNull();
    });

    it('does not answer a request the user has not answered', () => {
      const { svc, client, matrix } = setup();
      svc.runProjection().subscribe();
      TestBed.inject(ApplicationRef).tick();
      const req = fakeRequest();
      client.emit(CryptoEvent.VerificationRequestReceived, req);

      switchAccount(matrix);

      expect(req.cancel).not.toHaveBeenCalled();
      expect(svc.active()).toBeNull();
    });
  });

  describe('when the request on screen is dismissed', () => {
    beforeEach(() => activeUserId.set('@me:hs'));
    afterEach(() => activeUserId.set(null));

    it('presents the next unanswered one', () => {
      const { svc, client } = setup();
      let held: ReturnType<typeof fakeRequest> | null = null;
      const unanswered = vi.fn((accountId: string) =>
        accountId === '@me:hs' ? (held as never) : null,
      );
      ngMocks.stubMember(
        TestBed.inject(TrustVerificationRequestsService),
        'unanswered',
        unanswered,
      );
      svc.runProjection().subscribe();
      const bobs = fakeRequest({
        otherUserId: '@bob:hs',
        isSelfVerification: false,
      });
      client.emit(CryptoEvent.VerificationRequestReceived, bobs);
      held = fakeRequest({ otherDeviceId: 'PHONE' });
      client.emit(CryptoEvent.VerificationRequestReceived, held);
      expect(svc.active()?.otherUserId).toBe('@bob:hs');

      svc.dismiss();

      expect(svc.active()).toMatchObject({
        stage: 'requested',
        otherDeviceId: 'PHONE',
      });
      expect(unanswered).toHaveBeenLastCalledWith('@me:hs', bobs);
    });
  });

  it('presents a request the account received before it came on screen', () => {
    const req = fakeRequest({
      otherUserId: '@bob:hs',
      isSelfVerification: false,
    });
    const { svc } = setup();
    ngMocks.stubMember(
      TestBed.inject(TrustVerificationRequestsService),
      'unanswered',
      (accountId: string) => (accountId === '@me:hs' ? (req as never) : null),
    );

    svc.runProjection().subscribe();

    expect(svc.active()).toMatchObject({
      stage: 'requested',
      otherUserId: '@bob:hs',
      incoming: true,
    });
  });

  it('cancels a request it can no longer continue, and still takes the next one', async () => {
    const unreadable = fakeRequest();
    Object.defineProperty(unreadable, 'phase', {
      get: () => {
        throw new Error('no verifier');
      },
    });
    const { svc, client } = setup({ inProgress: unreadable });
    const failed = vi.fn();
    svc.runProjection().subscribe({ error: failed });

    await expect(
      firstValueFrom(
        TestBed.inject(ProjectionRuntime).waitFor({ kind: 'active-account' }),
      ),
    ).resolves.toBeDefined();
    expect(failed).not.toHaveBeenCalled();
    expect(unreadable.cancel).toHaveBeenCalledOnce();
    expect(svc.active()).toBeNull();

    client.emit(
      CryptoEvent.VerificationRequestReceived,
      fakeRequest({ otherDeviceId: 'PHONE' }),
    );
    expect(svc.active()?.otherDeviceId).toBe('PHONE');
  });

  it('keeps the verification under way when its projection is retried', async () => {
    const { svc, client, crypto } = setup();
    svc.runProjection().subscribe();
    const req = fakeRequest({ phase: VerificationPhase.Ready });
    client.emit(CryptoEvent.VerificationRequestReceived, req);
    const before = svc.active()?.requestId;
    crypto.getVerificationRequestsToDeviceInProgress.mockReturnValue([
      fakeRequest({ phase: VerificationPhase.Ready }),
    ]);

    svc.retryProjection();
    await Promise.resolve();

    expect(svc.active()?.requestId).toBe(before);
  });

  describe('a request from another of the user’s own sessions', () => {
    const newPhone: DeviceInfo = {
      id: 'PHONE',
      displayName: 'Pixel 9',
      lastSeenTs: 1_700_000_000_000,
      lastSeenIp: '203.0.113.7',
      isCurrent: false,
      isVerified: false,
    };

    function receive(
      options: Parameters<typeof setup>[0],
      request = fakeRequest({ otherDeviceId: 'PHONE' }),
    ) {
      const result = setup(options);
      result.svc.runProjection().subscribe();
      result.client.emit(CryptoEvent.VerificationRequestReceived, request);
      return { ...result, request };
    }

    it('describes the requester as a new session when this device is verified', () => {
      const { svc } = receive({
        thisDeviceVerified: true,
        devices: of([newPhone]),
      });

      expect(svc.active()?.newSession).toEqual({
        deviceId: 'PHONE',
        displayName: 'Pixel 9',
        lastSeenIp: '203.0.113.7',
        lastSeenTs: 1_700_000_000_000,
      });
    });

    it('presents the request at once and fills the details in when /devices answers', () => {
      const devices = new Subject<DeviceInfo[]>();
      const { svc } = receive({ thisDeviceVerified: true, devices });

      expect(svc.active()?.newSession).toEqual({
        deviceId: 'PHONE',
        displayName: null,
        lastSeenIp: null,
        lastSeenTs: null,
      });

      devices.next([newPhone]);

      expect(svc.active()?.newSession?.displayName).toBe('Pixel 9');
    });

    it('still fills the details in when /devices answers after the verification is done', () => {
      const devices = new Subject<DeviceInfo[]>();
      const { svc, request } = receive({ thisDeviceVerified: true, devices });
      request.setPhase(VerificationPhase.Done);

      devices.next([newPhone]);

      expect(svc.active()?.newSession?.displayName).toBe('Pixel 9');
    });

    it('keeps the device id and leaves the rest unknown when /devices fails', () => {
      const { svc } = receive({
        thisDeviceVerified: true,
        devices: throwError(() => new Error('devices unavailable')),
      });

      expect(svc.active()?.newSession).toEqual({
        deviceId: 'PHONE',
        displayName: null,
        lastSeenIp: null,
        lastSeenTs: null,
      });
    });

    it('removes control and format characters from what the session calls itself', () => {
      const { svc } = receive({
        thisDeviceVerified: true,
        devices: of([
          { ...newPhone, displayName: ' Pixel\u202E 9\u200B\u0007 ' },
        ]),
      });

      expect(svc.active()?.newSession?.displayName).toBe('Pixel 9');
    });

    it('treats a name made only of invisible characters as no name', () => {
      const { svc } = receive({
        thisDeviceVerified: true,
        devices: of([{ ...newPhone, displayName: '\u202E\u200B  ' }]),
      });

      expect(svc.active()?.newSession?.displayName).toBeNull();
    });

    it('removes control and format characters from the device id it shows', () => {
      const { svc } = receive(
        { thisDeviceVerified: true, devices: of([newPhone]) },
        fakeRequest({ otherDeviceId: 'PH\u202EON\u200BE' }),
      );

      expect(svc.active()?.newSession?.deviceId).toBe('PHONE');
    });

    it('does not repeat the device id as its name when the session is unnamed', () => {
      const { svc } = receive({
        thisDeviceVerified: true,
        devices: of([{ ...newPhone, displayName: 'PHONE' }]),
      });

      expect(svc.active()?.newSession?.displayName).toBeNull();
    });

    it('does not repeat a device id with hidden characters as its name', () => {
      const id = 'PH\u202EONE';
      const { svc } = receive(
        {
          thisDeviceVerified: true,
          devices: of([{ ...newPhone, id, displayName: id }]),
        },
        fakeRequest({ otherDeviceId: id }),
      );

      expect(svc.active()?.newSession?.deviceId).toBe('PHONE');
      expect(svc.active()?.newSession?.displayName).toBeNull();
      expect(svc.active()?.otherDeviceId).toBe('PHONE');
    });

    it('treats an unknown trust state as the verified side', () => {
      const { svc } = receive({ thisDeviceVerified: null });

      expect(svc.active()?.newSession?.deviceId).toBe('PHONE');
    });

    it('leaves the request unchanged when this device is the unverified one', () => {
      const { svc } = receive({
        thisDeviceVerified: false,
        devices: of([newPhone]),
      });

      expect(svc.active()?.newSession).toBeNull();
    });

    it('only fills in details when the device list shows the requester as verified', () => {
      const { svc } = receive({
        thisDeviceVerified: true,
        devices: of([{ ...newPhone, isVerified: true }]),
      });

      expect(svc.active()?.newSession).toEqual({
        deviceId: 'PHONE',
        displayName: 'Pixel 9',
        lastSeenIp: '203.0.113.7',
        lastSeenTs: 1_700_000_000_000,
      });
    });

    it('leaves a request this device started unchanged', () => {
      const { svc } = receive(
        { thisDeviceVerified: true },
        fakeRequest({ initiatedByMe: true }),
      );

      expect(svc.active()?.newSession).toBeNull();
    });

    it('leaves a cross-user request unchanged', () => {
      const { svc } = receive(
        { thisDeviceVerified: true },
        fakeRequest({ isSelfVerification: false, otherUserId: '@bob:hs' }),
      );

      expect(svc.active()?.newSession).toBeNull();
    });

    it('keeps describing the requester once it has been verified', () => {
      const { svc, request } = receive({
        thisDeviceVerified: true,
        devices: of([newPhone]),
      });

      request.setPhase(VerificationPhase.Done);

      expect(svc.active()).toMatchObject({
        stage: 'done',
        newSession: { deviceId: 'PHONE', displayName: 'Pixel 9' },
      });
    });

    it('does not let an earlier request’s /devices answer reach the next request', () => {
      const first = new Subject<DeviceInfo[]>();
      const second = new Subject<DeviceInfo[]>();
      const { svc, client, list } = setup({ thisDeviceVerified: true });
      list.mockReturnValueOnce(first).mockReturnValueOnce(second);
      svc.runProjection().subscribe();
      const firstRequest = fakeRequest({ otherDeviceId: 'PHONE' });
      client.emit(CryptoEvent.VerificationRequestReceived, firstRequest);
      firstRequest.setPhase(VerificationPhase.Cancelled);
      client.emit(
        CryptoEvent.VerificationRequestReceived,
        fakeRequest({ otherDeviceId: 'TABLET' }),
      );
      expect(list).toHaveBeenCalledTimes(2);

      first.next([newPhone]);

      expect(svc.active()?.newSession).toEqual({
        deviceId: 'TABLET',
        displayName: null,
        lastSeenIp: null,
        lastSeenTs: null,
      });

      second.next([{ ...newPhone, id: 'TABLET', displayName: 'Tab' }]);

      expect(svc.active()?.newSession?.displayName).toBe('Tab');
    });

    it('drops a /devices answer that arrives after an account switch', () => {
      const devices = new Subject<DeviceInfo[]>();
      const { svc, client, matrix } = setup({
        thisDeviceVerified: true,
        devices,
      });
      activeUserId.set('@a:hs');
      try {
        svc.runProjection().subscribe();
        TestBed.inject(ApplicationRef).tick();
        client.emit(
          CryptoEvent.VerificationRequestReceived,
          fakeRequest({ otherDeviceId: 'PHONE' }),
        );
        expect(svc.active()?.newSession?.deviceId).toBe('PHONE');

        ngMocks.stubMember(matrix, 'instance', {
          ...fakeEmitter(),
          getCrypto: () => ({
            getVerificationRequestsToDeviceInProgress: vi.fn(() => []),
          }),
          getUserId: () => '@b:hs',
        } as unknown as MatrixClient);
        activeUserId.set('@b:hs');
        TestBed.inject(ApplicationRef).tick();
        expect(svc.active()).toBeNull();

        devices.next([newPhone]);

        expect(svc.active()).toBeNull();
      } finally {
        activeUserId.set(null);
      }
    });

    describe('when this device’s trust state is not known yet', () => {
      function receiveUnknown() {
        const result = receive({ thisDeviceVerified: null });
        expect(result.svc.active()?.newSession).not.toBeNull();
        return result;
      }
      const flush = () => TestBed.inject(ApplicationRef).tick();

      it('decides the side again, once, when it resolves to unverified', () => {
        const { svc, thisDeviceVerified } = receiveUnknown();

        thisDeviceVerified.set(false);
        flush();

        expect(svc.active()?.newSession).toBeNull();
      });

      it('keeps the decision when it resolves to verified, and does not decide again', () => {
        const { svc, thisDeviceVerified } = receiveUnknown();

        thisDeviceVerified.set(true);
        flush();
        thisDeviceVerified.set(false);
        flush();

        expect(svc.active()?.newSession?.deviceId).toBe('PHONE');
      });

      it('does not decide again once the request has moved on from requested', () => {
        const { svc, thisDeviceVerified, request } = receiveUnknown();
        request.setPhase(VerificationPhase.Ready);

        thisDeviceVerified.set(false);
        flush();

        expect(svc.active()?.newSession?.deviceId).toBe('PHONE');
      });
    });
  });
});
