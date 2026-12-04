import type { MatrixClient } from 'matrix-js-sdk';
import { firstValueFrom } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mutualRoomIds } from './mutual-rooms';

const STABLE = '/_matrix/client/v1/mutual_rooms';
const UNSTABLE =
  '/_matrix/client/unstable/uk.half-shot.msc2666/user/mutual_rooms';

function clientAdvertising(
  versions: {
    versions?: string[];
    unstable_features?: Record<string, boolean>;
  },
  ...pages: unknown[]
) {
  const authedRequest = vi.fn();
  for (const page of pages) {
    authedRequest.mockResolvedValueOnce(page);
  }
  const client = {
    getVersions: vi.fn(async () => versions),
    http: { authedRequest },
  } as unknown as MatrixClient;
  return { client, authedRequest };
}

const unstable = {
  unstable_features: { 'uk.half-shot.msc2666.query_mutual_rooms': true },
};

afterEach(() => vi.useRealTimers());

describe('mutualRoomIds', () => {
  it('asks the stable endpoint of a server that has it', async () => {
    const { client, authedRequest } = clientAdvertising(
      { versions: ['v1.19'], ...unstable },
      { joined: ['!a:hs', '!b:hs'] },
    );

    const ids = await firstValueFrom(mutualRoomIds(client, '@u:hs'));

    expect([...(ids ?? [])]).toEqual(['!a:hs', '!b:hs']);
    expect(authedRequest).toHaveBeenCalledWith(
      'GET',
      STABLE,
      { user_id: '@u:hs' },
      undefined,
      { prefix: '' },
    );
  });

  it('falls back to the unstable endpoint, and follows its pages', async () => {
    const { client, authedRequest } = clientAdvertising(
      unstable,
      { joined: ['!a:hs'], next_batch: 'p2' },
      { joined: ['!a:hs', '!b:hs'] },
    );

    const ids = await firstValueFrom(mutualRoomIds(client, '@u:hs'));

    expect([...(ids ?? [])]).toEqual(['!a:hs', '!b:hs']);
    expect(authedRequest.mock.calls.map((call) => [call[1], call[2]])).toEqual([
      [UNSTABLE, { user_id: '@u:hs' }],
      [UNSTABLE, { user_id: '@u:hs', from: 'p2' }],
    ]);
  });

  it('ignores what is not a room id in a malformed answer', async () => {
    const { client } = clientAdvertising(
      unstable,
      { joined: ['!a:hs', 7, null], next_batch: 'p2' },
      { joined: 'nothing', next_batch: 3 },
    );

    const ids = await firstValueFrom(mutualRoomIds(client, '@u:hs'));

    expect([...(ids ?? [])]).toEqual(['!a:hs']);
  });

  it('stops after 10 pages of a server that never ends', async () => {
    const { client, authedRequest } = clientAdvertising(unstable);
    authedRequest.mockResolvedValue({ joined: ['!a:hs'], next_batch: 'more' });

    const ids = await firstValueFrom(mutualRoomIds(client, '@u:hs'));

    expect([...(ids ?? [])]).toEqual(['!a:hs']);
    expect(authedRequest).toHaveBeenCalledTimes(10);
  });

  it('is null, without a request, when the server does not advertise it', async () => {
    const { client, authedRequest } = clientAdvertising({
      versions: ['v1.18'],
    });

    expect(await firstValueFrom(mutualRoomIds(client, '@u:hs'))).toBeNull();
    expect(authedRequest).not.toHaveBeenCalled();
  });

  it('is null when the request fails', async () => {
    const { client, authedRequest } = clientAdvertising(unstable);
    authedRequest.mockRejectedValueOnce(new Error('M_FORBIDDEN'));

    expect(await firstValueFrom(mutualRoomIds(client, '@u:hs'))).toBeNull();
  });

  it('is null when the server has not answered in 10 seconds', async () => {
    vi.useFakeTimers();
    const { client, authedRequest } = clientAdvertising(unstable);
    authedRequest.mockReturnValue(new Promise(() => undefined));
    let answer: ReadonlySet<string> | null | undefined;
    mutualRoomIds(client, '@u:hs').subscribe((ids) => (answer = ids));

    await vi.advanceTimersByTimeAsync(9_999);
    expect(answer).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(answer).toBeNull();
  });
});
