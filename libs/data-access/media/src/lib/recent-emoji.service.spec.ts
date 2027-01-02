import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { ClientEvent, MatrixError, type Method } from 'matrix-js-sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ELEMENT_RECENT_EMOJI_EVENT_TYPE,
  RECENT_EMOJI_EVENT_TYPE,
  RecentEmojiService,
  UNSTABLE_RECENT_EMOJI_EVENT_TYPE,
} from './recent-emoji.service';

type Content = Record<string, unknown>;

function accountEvent(type: string, content: unknown) {
  return { getType: () => type, getContent: () => content };
}

function setup(
  local: Record<string, Content> = {},
  { connected = true }: { connected?: boolean } = {},
) {
  const store = new Map(
    Object.entries(structuredClone(local)).map(([type, content]) => [
      type,
      accountEvent(type, content),
    ]),
  );
  const server: Record<string, Content> = structuredClone(local);
  const listeners = new Map<string, (event: unknown) => void>();
  const write = vi.fn(async (type: string, content: Content) => {
    server[type] = structuredClone(content);
  });
  const client = {
    getUserId: () => '@alice:hs',
    getAccountData: vi.fn((type: string) => store.get(type)),
    setAccountDataRaw: write,
    http: {
      authedRequest: vi.fn(async (_method: Method, path: string) => {
        const type = decodeURIComponent(path.split('/').at(-1) ?? '');
        const content = server[type];
        if (!content) throw new MatrixError({ errcode: 'M_NOT_FOUND' }, 404);
        return structuredClone(content);
      }),
    },
    on: vi.fn((name: string, listener: (event: unknown) => void) =>
      listeners.set(name, listener),
    ),
    off: vi.fn(),
  };
  TestBed.configureTestingModule({
    providers: [
      {
        provide: MatrixClientService,
        useValue: {
          isInitialized: true,
          instance: client,
          activeUserId: signal('@alice:hs').asReadonly(),
        },
      },
    ],
  });
  const service = TestBed.inject(RecentEmojiService);
  const lifetime = connected ? service.run().subscribe() : null;
  TestBed.tick();
  /** Another device's write, as sync delivers it. */
  const sync = async (type: string, content: Content) => {
    const event = accountEvent(type, content);
    store.set(type, event);
    server[type] = content;
    listeners.get(ClientEvent.AccountData)?.(event);
    await vi.advanceTimersByTimeAsync(0);
    TestBed.tick();
  };
  return { service, client, write, server, sync, lifetime };
}

const stable = (...entries: [string, number][]) => ({
  recent_emoji: entries.map(([emoji, total]) => ({ emoji, total })),
});

const shown = (service: RecentEmojiService) =>
  service.recent().map(({ emoji }) => emoji);

const parseRecent = (content: Content | undefined) =>
  ((content?.['recent_emoji'] ?? []) as { emoji: string; total: number }[]).map(
    ({ emoji }) => emoji,
  );

async function settle(ms = 2_000) {
  await vi.advanceTimersByTimeAsync(ms);
  TestBed.tick();
}

describe('RecentEmojiService', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('is empty without recent emoji account data', () => {
    const { service } = setup();

    expect(service.recent()).toEqual([]);
  });

  it('gives every stored entry with its count, latest first', () => {
    const entries: [string, number][] = [
      ['👍🏽', 1],
      ['mxc://hs/a', 1],
      ['👍', 10],
      ...Array.from({ length: 30 }, (_, index): [string, number] => [
        String.fromCodePoint(0x1f400 + index),
        9,
      ]),
    ];
    const { service } = setup({
      [RECENT_EMOJI_EVENT_TYPE]: stable(...entries),
    });

    expect(service.recent()).toEqual(stable(...entries).recent_emoji);
  });

  it('leaves out entries that are not valid', () => {
    const { service } = setup({
      [RECENT_EMOJI_EVENT_TYPE]: {
        recent_emoji: [
          { emoji: '', total: 1 },
          { emoji: '😀', total: 0 },
          { emoji: '🎉', total: 1.5 },
          { emoji: 42, total: 1 },
          'nope',
          { emoji: '👍', total: 2 },
        ],
      },
    });

    expect(shown(service)).toEqual(['👍']);
  });

  it('starts from the unstable type when the stable one is absent', () => {
    const { service } = setup({
      [UNSTABLE_RECENT_EMOJI_EVENT_TYPE]: stable(['🙂', 1]),
      [ELEMENT_RECENT_EMOJI_EVENT_TYPE]: { recent_emoji: [['😀', 1]] },
    });

    expect(shown(service)).toEqual(['🙂']);
  });

  it("starts from Element's recent emoji when neither MSC type is present", () => {
    const { service } = setup({
      [ELEMENT_RECENT_EMOJI_EVENT_TYPE]: {
        recent_emoji: [['😀', 2], ['🎉', 5], ['bad']],
      },
    });

    expect(shown(service)).toEqual(['😀', '🎉']);
  });

  it('prefers the stable type over both seeds', () => {
    const { service } = setup({
      [RECENT_EMOJI_EVENT_TYPE]: stable(['👍', 1]),
      [UNSTABLE_RECENT_EMOJI_EVENT_TYPE]: stable(['🙂', 1]),
      [ELEMENT_RECENT_EMOJI_EVENT_TYPE]: { recent_emoji: [['😀', 1]] },
    });

    expect(shown(service)).toEqual(['👍']);
  });

  it('saves a pick made while nothing keeps the projection open', async () => {
    const { service, write } = setup(
      { [RECENT_EMOJI_EVENT_TYPE]: stable(['👍', 1]) },
      { connected: false },
    );

    service.record('🎉');
    await settle();

    expect(write).toHaveBeenCalledWith(
      RECENT_EMOJI_EVENT_TYPE,
      stable(['🎉', 1], ['👍', 1]),
    );
  });

  it('puts a pick first at once, counting it', () => {
    const { service } = setup({
      [RECENT_EMOJI_EVENT_TYPE]: stable(['👍', 1], ['🎉', 1]),
    });

    service.record('🎉');
    service.record('😀');

    expect(service.recent()).toEqual(
      stable(['😀', 1], ['🎉', 2], ['👍', 1]).recent_emoji,
    );
  });

  it('writes a burst of picks once, about two seconds after the last', async () => {
    const { service, write } = setup();

    service.record('😀');
    await settle(1_500);
    service.record('🎉');
    await settle(1_500);
    expect(write).not.toHaveBeenCalled();

    await settle(500);

    expect(write).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledWith(
      RECENT_EMOJI_EVENT_TYPE,
      stable(['🎉', 1], ['😀', 1]),
    );
  });

  it("merges into the server's copy, keeping custom emoji and dropping invalid entries", async () => {
    const { service, server } = setup({
      [RECENT_EMOJI_EVENT_TYPE]: stable(['👍', 1]),
    });
    // Another device wrote since the last sync.
    server[RECENT_EMOJI_EVENT_TYPE] = {
      recent_emoji: [
        { emoji: 'mxc://hs/party', total: 4 },
        { emoji: '😀', total: 2 },
        { emoji: '', total: 1 },
        { emoji: '👍', total: 1 },
      ],
    };

    service.record('😀');
    await settle();

    expect(server[RECENT_EMOJI_EVENT_TYPE]).toEqual(
      stable(['😀', 3], ['mxc://hs/party', 4], ['👍', 1]),
    );
  });

  it('writes only the stable type when it starts from a seed', async () => {
    const { service, write } = setup({
      [ELEMENT_RECENT_EMOJI_EVENT_TYPE]: { recent_emoji: [['😀', 2]] },
    });

    service.record('🎉');
    await settle();

    expect(write).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledWith(
      RECENT_EMOJI_EVENT_TYPE,
      stable(['🎉', 1], ['😀', 2]),
    );
  });

  it('keeps at most 100 entries', async () => {
    const entries: [string, number][] = Array.from({ length: 100 }, (_, i) => [
      String.fromCodePoint(0x1f400 + i),
      1,
    ]);
    const { service, server } = setup({
      [RECENT_EMOJI_EVENT_TYPE]: stable(...entries),
    });

    service.record('😀');
    await settle();

    const written = server[RECENT_EMOJI_EVENT_TYPE]?.['recent_emoji'];
    expect(written).toHaveLength(100);
    expect(written).toContainEqual({ emoji: '😀', total: 1 });
    expect(written).not.toContainEqual({
      emoji: String.fromCodePoint(0x1f400 + 99),
      total: 1,
    });
  });

  it('keeps picks that failed to save and writes them with the next burst', async () => {
    const { service, write, server } = setup();
    write.mockRejectedValueOnce(new Error('offline'));

    service.record('😀');
    await settle();
    expect(shown(service)).toEqual(['😀']);

    service.record('🎉');
    await settle();

    expect(server[RECENT_EMOJI_EVENT_TYPE]).toEqual(
      stable(['🎉', 1], ['😀', 1]),
    );
  });

  it('waits for a write in flight, then writes on top of it', async () => {
    const { service, write, server } = setup();
    let release = (): void => undefined;
    write.mockImplementationOnce(
      (type: string, content: Content) =>
        new Promise<void>((resolve) => {
          release = () => {
            server[type] = structuredClone(content);
            resolve();
          };
        }),
    );

    service.record('😀');
    await settle();
    service.record('🎉');
    await settle();
    expect(write).toHaveBeenCalledTimes(1);

    release();
    await settle(0);

    expect(write).toHaveBeenCalledTimes(2);
    expect(write).toHaveBeenLastCalledWith(
      RECENT_EMOJI_EVENT_TYPE,
      stable(['🎉', 1], ['😀', 1]),
    );
  });

  it.each([
    ['before', ['😀']],
    ['after', ['👋']],
  ])(
    'ends with what the server holds when another device writes just %s',
    async (order, held) => {
      const { service, write, server, sync } = setup();
      let release = (): void => undefined;
      write.mockImplementationOnce(
        (type: string, content: Content) =>
          new Promise<void>((resolve) => {
            release = () => {
              server[type] = structuredClone(content);
              resolve();
            };
          }),
      );
      service.record('😀');
      await settle();

      await sync(RECENT_EMOJI_EVENT_TYPE, stable(['👋', 1]));
      expect(shown(service)).toEqual(['😀', '👋']);

      // The answer comes late either way, and sync brings only what was written last.
      release();
      const ours = server[RECENT_EMOJI_EVENT_TYPE];
      if (order === 'after') {
        server[RECENT_EMOJI_EVENT_TYPE] = stable(['👋', 1]);
      }
      await settle(0);
      if (order === 'before') await sync(RECENT_EMOJI_EVENT_TYPE, ours);

      expect(shown(service)).toEqual(held);
      expect(parseRecent(server[RECENT_EMOJI_EVENT_TYPE])).toEqual(held);
    },
  );

  it('saves the fields other apps added', async () => {
    const { service, server } = setup({
      [RECENT_EMOJI_EVENT_TYPE]: {
        recent_emoji: [
          { emoji: '👍', total: 1, 'org.example.tone': 3 },
          { emoji: '🎉', total: 1 },
        ],
        'org.example.version': 2,
      },
    });

    service.record('🎉');
    service.record('👍');
    await settle();

    expect(server[RECENT_EMOJI_EVENT_TYPE]).toEqual({
      recent_emoji: [
        { emoji: '👍', total: 2, 'org.example.tone': 3 },
        { emoji: '🎉', total: 2 },
      ],
      'org.example.version': 2,
    });
  });

  it("follows another device's picks as they sync", async () => {
    const { service, sync } = setup({
      [RECENT_EMOJI_EVENT_TYPE]: stable(['👍', 1]),
    });

    await sync(RECENT_EMOJI_EVENT_TYPE, stable(['🎉', 1], ['👍', 1]));

    expect(shown(service)).toEqual(['🎉', '👍']);
  });
});
