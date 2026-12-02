import { createClient, MatrixEvent, type MatrixClient } from 'matrix-js-sdk';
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
});
