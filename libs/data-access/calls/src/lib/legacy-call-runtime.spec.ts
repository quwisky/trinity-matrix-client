import {
  createClient,
  MatrixEvent,
  Room,
  type MatrixClient,
} from 'matrix-js-sdk';
import { logger } from 'matrix-js-sdk/lib/logger.js';
import { CallEvent, MatrixCall } from 'matrix-js-sdk/lib/webrtc/call.js';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { LegacyCall } from './legacy-call';
import { attachLegacyCalls } from './legacy-call-runtime';

describe('attachLegacyCalls', () => {
  let client: MatrixClient;

  // The SDK's root logger is a loglevel logger, which its exported type hides.
  const sdkLogger = logger as unknown as {
    setLevel(level: 'silent' | 'debug', persist: boolean): void;
  };
  beforeAll(() => sdkLogger.setLevel('silent', false));
  afterAll(() => sdkLogger.setLevel('debug', false));

  beforeEach(() => {
    const fetchFn = vi.fn(async (input: RequestInfo | URL) =>
      String(input).includes('/voip/turnServer')
        ? Response.json({
            uris: ['turn:t'],
            ttl: 86400,
            username: 'u',
            password: 'p',
          })
        : Response.json({}, { status: 404 }),
    );
    client = createClient({
      baseUrl: 'https://hs',
      userId: '@me:hs',
      deviceId: 'D',
      fetchFn,
    });
  });

  afterEach(() => attachLegacyCalls(client).stop());

  it('attaches media and voip to the client', () => {
    attachLegacyCalls(client);

    expect(client.supportsVoip()).toBe(true);
    expect(() => client.getMediaHandler()).not.toThrow();
  });

  it('fetches TURN servers on attach', async () => {
    attachLegacyCalls(client);

    await vi.waitFor(() =>
      expect(client.getTurnServers()).toEqual([
        { urls: ['turn:t'], username: 'u', credential: 'p' },
      ]),
    );
  });

  it('is attached once per client', () => {
    expect(attachLegacyCalls(client)).toBe(attachLegacyCalls(client));
  });

  it('replays fed events through the handler', () => {
    const runtime = attachLegacyCalls(client);
    const evaluate = vi
      .spyOn(client.callEventHandler!, 'evaluateEventBuffer')
      .mockResolvedValue(undefined);
    const invite = new MatrixEvent({
      type: 'm.call.invite',
      room_id: '!r:hs',
      sender: '@them:hs',
      content: { call_id: 'c', version: 1, lifetime: 60000 },
    });

    runtime.feed([invite]);

    expect(evaluate).toHaveBeenCalledWith([invite]);
  });

  it('fails a call whose media is denied once it is placed', async () => {
    vi.stubGlobal('RTCPeerConnection', class {});
    const runtime = attachLegacyCalls(client);
    vi.spyOn(client.getMediaHandler(), 'getUserMediaStream').mockRejectedValue(
      new Error('denied'),
    );
    const call = new LegacyCall(runtime.create('!r:hs'));
    expect(call.state()).toBe('connecting');

    await runtime.place(call['call'], false);

    expect(call.state()).toBe('failed');
    vi.unstubAllGlobals();
  });

  it('requests media again after a request fails', async () => {
    const stream = { getTracks: () => [] } as unknown as MediaStream;
    const getUserMedia = vi
      .fn()
      .mockRejectedValueOnce(new DOMException('denied', 'NotAllowedError'))
      .mockRejectedValueOnce(new DOMException('denied', 'NotAllowedError'))
      .mockResolvedValue(stream);
    vi.stubGlobal('navigator', {
      mediaDevices: {
        getUserMedia,
        enumerateDevices: async () => [{ kind: 'audioinput' }],
        addEventListener: () => undefined,
      },
    });
    attachLegacyCalls(client);
    const media = client.getMediaHandler();

    await expect(media.getUserMediaStream(true, false)).rejects.toThrow();
    // The SDK's camera fallback is exactly this: a second request after the first failed.
    await expect(media.getUserMediaStream(true, false)).resolves.toBe(stream);
    vi.unstubAllGlobals();
  });

  it('runs a media request queued behind one that fails', async () => {
    const stream = { getTracks: () => [] } as unknown as MediaStream;
    const getUserMedia = vi
      .fn()
      .mockRejectedValueOnce(new DOMException('denied', 'NotAllowedError'))
      .mockRejectedValueOnce(new DOMException('denied', 'NotAllowedError'))
      .mockResolvedValue(stream);
    vi.stubGlobal('navigator', {
      mediaDevices: {
        getUserMedia,
        enumerateDevices: async () => [{ kind: 'audioinput' }],
        addEventListener: () => undefined,
      },
    });
    attachLegacyCalls(client);
    const media = client.getMediaHandler();

    const first = media.getUserMediaStream(true, false);
    const second = media.getUserMediaStream(true, false);

    await expect(first).rejects.toThrow();
    await expect(second).resolves.toBe(stream);
    vi.unstubAllGlobals();
  });

  it('hangs up the call when placing it throws', async () => {
    vi.stubGlobal('RTCPeerConnection', class {});
    const runtime = attachLegacyCalls(client);
    vi.spyOn(MatrixCall.prototype, 'placeVideoCall').mockRejectedValue(
      new Error('boom'),
    );
    const hangup = vi
      .spyOn(MatrixCall.prototype, 'hangup')
      .mockReturnValue(undefined);

    const call = runtime.create('!r:hs');
    call.on(CallEvent.Error, () => undefined);

    await expect(runtime.place(call, true)).rejects.toThrow('boom');
    expect(hangup).toHaveBeenCalledOnce();
    vi.unstubAllGlobals();
  });

  // The SDK detects both sides calling at once only for an outgoing call with an invitee.
  it('invites the other member of the room', () => {
    vi.stubGlobal('RTCPeerConnection', class {});
    const room = new Room('!r:hs', client, '@me:hs');
    vi.spyOn(room, 'getJoinedMembers').mockReturnValue([
      { userId: '@me:hs' },
      { userId: '@them:hs' },
    ] as ReturnType<Room['getJoinedMembers']>);
    client.store.storeRoom(room);

    expect(attachLegacyCalls(client).create('!r:hs').invitee).toBe('@them:hs');
    vi.unstubAllGlobals();
  });
});
