import { createClient, MatrixEvent, type MatrixClient } from 'matrix-js-sdk';
import { MatrixCall } from 'matrix-js-sdk/lib/webrtc/call.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { attachLegacyCalls } from './legacy-call-runtime';

describe('attachLegacyCalls', () => {
  let client: MatrixClient;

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

  it('ends the call and rejects when placing it fails', async () => {
    vi.stubGlobal('RTCPeerConnection', class {});
    const runtime = attachLegacyCalls(client);
    vi.spyOn(client.getMediaHandler(), 'getUserMediaStream').mockRejectedValue(
      new Error('denied'),
    );
    const calls: MatrixCall[] = [];
    const placeVoiceCall = MatrixCall.prototype.placeVoiceCall;
    vi.spyOn(MatrixCall.prototype, 'placeVoiceCall').mockImplementation(
      function (this: MatrixCall) {
        calls.push(this);
        return placeVoiceCall.call(this);
      },
    );

    await expect(runtime.place('!r:hs', false)).rejects.toMatchObject({
      code: 'no_user_media',
    });
    expect(calls[0].state).toBe('ended');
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

    await expect(runtime.place('!r:hs', true)).rejects.toThrow('boom');
    expect(hangup).toHaveBeenCalledOnce();
    vi.unstubAllGlobals();
  });
});
