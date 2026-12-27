import { computed, effect, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  IMAGE_PACK_EVENT_TYPE,
  IMAGE_PACK_ROOMS_EVENT_TYPE,
  ImagePackService,
  LEGACY_IMAGE_PACK_EVENT_TYPE,
  LEGACY_IMAGE_PACK_ROOMS_EVENT_TYPE,
  PERSONAL_IMAGE_PACK_EVENT_TYPE,
  PERSONAL_IMAGE_PACK_ID,
  LEGACY_TRINITY_IMAGE_PACK_ENABLED_USAGE,
  TRINITY_IMAGE_PACK_ENABLED_USAGE,
  isValidMxcUri,
  readImagePacks,
} from './image-pack.service';
import { ImagePackSelectionStore } from './image-pack-selection.store';

function event(
  type: string,
  stateKey: string,
  content: unknown,
  roomId = '!pack:hs',
) {
  return {
    getType: () => type,
    getStateKey: () => stateKey,
    getContent: () => content,
    getRoomId: () => roomId,
  };
}

function setup() {
  const activeUserId = signal<string | null>('@alice:hs');
  const account = new Map<string, ReturnType<typeof event>>();
  const roomEvents = new Map<string, ReturnType<typeof event>[]>();
  const rooms = new Map<string, unknown>();
  const memberships = new Map<string, string>();
  const rebuildRoom = (roomId: string) => {
    const state = {
      getStateEvents: (type: string, stateKey?: string) => {
        const matches = (roomEvents.get(roomId) ?? []).filter(
          (candidate) => candidate.getType() === type,
        );
        return stateKey === undefined
          ? matches
          : (matches.find(
              (candidate) => candidate.getStateKey() === stateKey,
            ) ?? null);
      },
    };
    rooms.set(roomId, {
      roomId,
      name: `Room ${roomId}`,
      getMyMembership: () => memberships.get(roomId) ?? 'join',
      getLiveTimeline: () => ({ getState: () => state }),
    });
  };
  const client = {
    getAccountData: (type: string) => account.get(type),
    getRoom: (roomId: string) => rooms.get(roomId) ?? null,
    on: vi.fn(),
    off: vi.fn(),
  };
  const matrix = {
    isInitialized: true,
    instance: client,
    activeUserId: activeUserId.asReadonly(),
  };
  TestBed.configureTestingModule({
    providers: [
      ImagePackService,
      { provide: MatrixClientService, useValue: matrix },
    ],
  });
  return {
    service: TestBed.inject(ImagePackService),
    client,
    account,
    roomEvents,
    memberships,
    rebuildRoom,
  };
}

function pack(name: string, usage?: unknown, extraImages = 0) {
  const images: Record<string, unknown> = {
    wave: {
      url: `mxc://hs/${name}`,
      body: `${name} wave`,
      info: {
        mimetype: 'image/png',
        size: 2048,
        w: 32,
        h: 24,
        thumbnail_url: 'mxc://hs/thumb',
        thumbnail_info: { mimetype: 'image/png', w: 16, h: 12 },
      },
    },
  };
  for (let index = 0; index < extraImages; index += 1) {
    images[`x${index.toString().padStart(3, '0')}`] = {
      url: `mxc://hs/${index}`,
    };
  }
  return {
    pack: { display_name: name, ...(usage === undefined ? {} : { usage }) },
    images,
  };
}

describe('ImagePackService', () => {
  beforeEach(() => TestBed.resetTestingModule());

  const personal = {
    pack: {},
    images: {
      smile: {
        url: 'mxc://hs/smile',
        info: { mimetype: 'image/png', w: 8, h: 9 },
        usage: ['emoticon'],
      },
      cat: { url: 'mxc://hs/cat', body: 'A cat', usage: ['sticker'] },
    },
  };

  it('puts the personal pack first', () => {
    const { client, account, roomEvents, rebuildRoom } = setup();
    account.set(
      PERSONAL_IMAGE_PACK_EVENT_TYPE,
      event(PERSONAL_IMAGE_PACK_EVENT_TYPE, '', personal),
    );
    roomEvents.set('!current:hs', [
      event(IMAGE_PACK_EVENT_TYPE, 'local', pack('Local')),
    ]);
    rebuildRoom('!current:hs');

    const packs = readImagePacks(client as never, '!current:hs');

    expect(packs.map((item) => item.name)).toEqual(['Your emoji', 'Local']);
    expect(packs[0]).toMatchObject({
      id: PERSONAL_IMAGE_PACK_ID,
      roomId: '',
      stateKey: '',
      attribution: null,
      scope: { emoticon: 'account', sticker: 'account' },
    });
    expect(packs[0].images).toEqual([
      expect.objectContaining({
        shortcode: 'smile',
        body: 'smile',
        mimetype: 'image/png',
        width: 8,
        height: 9,
        usage: ['emoticon'],
        packId: PERSONAL_IMAGE_PACK_ID,
      }),
      expect.objectContaining({ shortcode: 'cat', body: 'A cat' }),
    ]);
  });

  it('omits it when empty or absent', () => {
    const { client, account } = setup();
    expect(readImagePacks(client as never, '!x:hs')).toEqual([]);
    account.set(
      PERSONAL_IMAGE_PACK_EVENT_TYPE,
      event(PERSONAL_IMAGE_PACK_EVENT_TYPE, '', { pack: {}, images: {} }),
    );
    expect(readImagePacks(client as never, '!x:hs')).toEqual([]);
  });

  it('updates on an m.image_pack account-data event', async () => {
    const { service, client, account, roomEvents, rebuildRoom } = setup();
    roomEvents.set('!current:hs', []);
    rebuildRoom('!current:hs');
    const packs = service.packsFor('!current:hs');
    service.connect('!current:hs');
    account.set(
      PERSONAL_IMAGE_PACK_EVENT_TYPE,
      event(PERSONAL_IMAGE_PACK_EVENT_TYPE, '', personal),
    );
    const handler = client.on.mock.calls.find(
      ([name]) => name === 'accountData',
    )?.[1] as ((changed: ReturnType<typeof event>) => void) | undefined;
    handler?.(event(PERSONAL_IMAGE_PACK_EVENT_TYPE, '', personal));
    await Promise.resolve();

    expect(packs().map((item) => item.name)).toEqual(['Your emoji']);
  });

  it('orders account-selected packs before current-room packs and reads both usages', () => {
    const { client, account, roomEvents, rebuildRoom } = setup();
    account.set(
      IMAGE_PACK_ROOMS_EVENT_TYPE,
      event(IMAGE_PACK_ROOMS_EVENT_TYPE, '', {
        rooms: { '!pack:hs': { global: {} } },
      }),
    );
    roomEvents.set('!pack:hs', [
      event(IMAGE_PACK_EVENT_TYPE, 'global', pack('Global')),
    ]);
    roomEvents.set('!current:hs', [
      event(IMAGE_PACK_EVENT_TYPE, 'local', pack('Local', ['sticker'])),
    ]);
    rebuildRoom('!pack:hs');
    rebuildRoom('!current:hs');

    const packs = readImagePacks(client as never, '!current:hs');

    expect(packs.map((item) => item.name)).toEqual(['Global', 'Local']);
    expect(packs.map((item) => item.scope.sticker)).toEqual([
      'account',
      'room',
    ]);
    expect(packs[0].images[0].usage).toEqual(['emoticon', 'sticker']);
    expect(packs[1].images[0].usage).toEqual(['sticker']);
    expect(packs[0].images[0].info).toEqual({
      mimetype: 'image/png',
      size: 2048,
      w: 32,
      h: 24,
      thumbnail_url: 'mxc://hs/thumb',
      thumbnail_info: { mimetype: 'image/png', w: 16, h: 12 },
    });
  });

  it('skips account-selected keys that are not room ids', () => {
    const { client, account, roomEvents, rebuildRoom } = setup();
    // The SDK keeps rooms in a plain object, so such a key finds an inherited value.
    const known: Record<string, unknown> = { '!pack:hs': null };
    const getRoom = (roomId: string) => known[roomId] || null;
    account.set(
      IMAGE_PACK_ROOMS_EVENT_TYPE,
      event(IMAGE_PACK_ROOMS_EVENT_TYPE, '', {
        rooms: Object.fromEntries(
          ['constructor', 'toString', '__proto__', '!pack:hs'].map((key) => [
            key,
            { global: {} },
          ]),
        ),
      }),
    );
    roomEvents.set('!pack:hs', [
      event(IMAGE_PACK_EVENT_TYPE, 'global', pack('Global')),
    ]);
    rebuildRoom('!pack:hs');
    known['!pack:hs'] = client.getRoom('!pack:hs');

    const packs = readImagePacks({ ...client, getRoom } as never, '!other:hs');

    expect(packs.map((item) => item.name)).toEqual(['Global']);
  });

  it('uses account preferences per usage and falls back to current-room scope', () => {
    const { client, account, roomEvents, rebuildRoom } = setup();
    account.set(
      IMAGE_PACK_ROOMS_EVENT_TYPE,
      event(IMAGE_PACK_ROOMS_EVENT_TYPE, '', {
        rooms: {
          '!current:hs': {
            mixed: { [TRINITY_IMAGE_PACK_ENABLED_USAGE]: ['emoticon'] },
          },
        },
      }),
    );
    roomEvents.set('!current:hs', [
      event(IMAGE_PACK_EVENT_TYPE, 'mixed', pack('Mixed'), '!current:hs'),
    ]);
    rebuildRoom('!current:hs');

    const packs = readImagePacks(client as never, '!current:hs');

    expect(packs).toHaveLength(1);
    expect(packs[0].scope).toEqual({
      emoticon: 'account',
      sticker: 'room',
    });
    expect(packs[0].images[0].usage).toEqual(['emoticon', 'sticker']);
  });

  it('reads the retired enabled-usage key while only it exists', () => {
    const { client, account, roomEvents, rebuildRoom } = setup();
    account.set(
      IMAGE_PACK_ROOMS_EVENT_TYPE,
      event(IMAGE_PACK_ROOMS_EVENT_TYPE, '', {
        rooms: {
          '!current:hs': {
            mixed: { [LEGACY_TRINITY_IMAGE_PACK_ENABLED_USAGE]: ['emoticon'] },
          },
        },
      }),
    );
    roomEvents.set('!current:hs', [
      event(IMAGE_PACK_EVENT_TYPE, 'mixed', pack('Mixed'), '!current:hs'),
    ]);
    rebuildRoom('!current:hs');

    const packs = readImagePacks(client as never, '!current:hs');

    expect(packs).toHaveLength(1);
    expect(packs[0].scope).toEqual({
      emoticon: 'account',
      sticker: 'room',
    });
    expect(packs[0].images[0].usage).toEqual(['emoticon', 'sticker']);
  });

  it('prefers the new enabled-usage key over the retired one', () => {
    const { client, account, roomEvents, rebuildRoom } = setup();
    account.set(
      IMAGE_PACK_ROOMS_EVENT_TYPE,
      event(IMAGE_PACK_ROOMS_EVENT_TYPE, '', {
        rooms: {
          '!current:hs': {
            mixed: {
              [TRINITY_IMAGE_PACK_ENABLED_USAGE]: ['emoticon'],
              [LEGACY_TRINITY_IMAGE_PACK_ENABLED_USAGE]: ['sticker'],
            },
          },
        },
      }),
    );
    roomEvents.set('!current:hs', [
      event(IMAGE_PACK_EVENT_TYPE, 'mixed', pack('Mixed'), '!current:hs'),
    ]);
    rebuildRoom('!current:hs');

    const packs = readImagePacks(client as never, '!current:hs');

    expect(packs).toHaveLength(1);
    expect(packs[0].scope).toEqual({
      emoticon: 'account',
      sticker: 'room',
    });
    expect(packs[0].images[0].usage).toEqual(['emoticon', 'sticker']);
  });

  it('omits a fully disabled account pack outside its source room', () => {
    const { client, account, roomEvents, rebuildRoom } = setup();
    account.set(
      IMAGE_PACK_ROOMS_EVENT_TYPE,
      event(IMAGE_PACK_ROOMS_EVENT_TYPE, '', {
        rooms: {
          '!pack:hs': {
            disabled: { [TRINITY_IMAGE_PACK_ENABLED_USAGE]: [] },
          },
        },
      }),
    );
    roomEvents.set('!pack:hs', [
      event(IMAGE_PACK_EVENT_TYPE, 'disabled', pack('Disabled')),
    ]);
    rebuildRoom('!pack:hs');

    expect(readImagePacks(client as never, '!current:hs')).toEqual([]);
  });

  it('lets stable pack state override a legacy selection for the same source', () => {
    const { client, account, roomEvents, rebuildRoom } = setup();
    account.set(
      LEGACY_IMAGE_PACK_ROOMS_EVENT_TYPE,
      event(LEGACY_IMAGE_PACK_ROOMS_EVENT_TYPE, '', {
        rooms: { '!pack:hs': { same: {}, old: {} } },
      }),
    );
    roomEvents.set('!pack:hs', [
      event(LEGACY_IMAGE_PACK_EVENT_TYPE, 'same', pack('Legacy')),
      event(IMAGE_PACK_EVENT_TYPE, 'same', pack('Stable')),
      event(LEGACY_IMAGE_PACK_EVENT_TYPE, 'old', pack('Old')),
    ]);
    rebuildRoom('!pack:hs');

    expect(
      readImagePacks(client as never, '!current:hs').map((item) => item.name),
    ).toEqual(['Old', 'Stable']);
  });

  it('uses legacy account selections only when stable account data is absent', () => {
    const { client, account, roomEvents, rebuildRoom } = setup();
    account.set(
      LEGACY_IMAGE_PACK_ROOMS_EVENT_TYPE,
      event(LEGACY_IMAGE_PACK_ROOMS_EVENT_TYPE, '', {
        rooms: { '!pack:hs': { stale: {} } },
      }),
    );
    account.set(
      IMAGE_PACK_ROOMS_EVENT_TYPE,
      event(IMAGE_PACK_ROOMS_EVENT_TYPE, '', {
        rooms: { '!pack:hs': { selected: {} } },
      }),
    );
    roomEvents.set('!pack:hs', [
      event(IMAGE_PACK_EVENT_TYPE, 'stale', pack('Stale')),
      event(IMAGE_PACK_EVENT_TYPE, 'selected', pack('Selected')),
    ]);
    rebuildRoom('!pack:hs');

    expect(
      readImagePacks(client as never, '!current:hs').map((item) => item.name),
    ).toEqual(['Selected']);
  });

  it('rejects legacy boolean references in stable account data', () => {
    const { client, account, roomEvents, rebuildRoom } = setup();
    account.set(
      IMAGE_PACK_ROOMS_EVENT_TYPE,
      event(IMAGE_PACK_ROOMS_EVENT_TYPE, '', {
        rooms: { '!pack:hs': { malformed: true } },
      }),
    );
    roomEvents.set('!pack:hs', [
      event(IMAGE_PACK_EVENT_TYPE, 'malformed', pack('Malformed')),
    ]);
    rebuildRoom('!pack:hs');

    expect(readImagePacks(client as never, '!current:hs')).toEqual([]);
  });

  it('stops exposing a selected pack after leaving its source room', () => {
    const { client, account, roomEvents, memberships, rebuildRoom } = setup();
    account.set(
      IMAGE_PACK_ROOMS_EVENT_TYPE,
      event(IMAGE_PACK_ROOMS_EVENT_TYPE, '', {
        rooms: { '!pack:hs': { selected: {} } },
      }),
    );
    roomEvents.set('!pack:hs', [
      event(IMAGE_PACK_EVENT_TYPE, 'selected', pack('Selected')),
    ]);
    memberships.set('!pack:hs', 'leave');
    rebuildRoom('!pack:hs');

    expect(readImagePacks(client as never, '!current:hs')).toEqual([]);
  });

  it('uses the source room name when a pack has no display name', () => {
    const { client, roomEvents, rebuildRoom } = setup();
    roomEvents.set('!current:hs', [
      event(
        IMAGE_PACK_EVENT_TYPE,
        'opaque-state-key',
        { images: pack('Unnamed').images },
        '!current:hs',
      ),
    ]);
    rebuildRoom('!current:hs');

    expect(readImagePacks(client as never, '!current:hs')[0].name).toBe(
      'Room !current:hs',
    );
  });

  it('drops malformed URLs/usages and bounds oversized packs', () => {
    const { client, roomEvents, rebuildRoom } = setup();
    const oversized = pack('Big', [], 600);
    (oversized.images as Record<string, unknown>)['remote'] = {
      url: 'https://tracker.example/pixel.png',
    };
    roomEvents.set('!current:hs', [
      event(IMAGE_PACK_EVENT_TYPE, 'big', oversized, '!current:hs'),
      event(
        IMAGE_PACK_EVENT_TYPE,
        'invalid',
        pack('Invalid', ['not-a-usage']),
        '!current:hs',
      ),
    ]);
    rebuildRoom('!current:hs');

    const packs = readImagePacks(client as never, '!current:hs');
    expect(packs).toHaveLength(1);
    expect(packs[0].images).toHaveLength(500);
    expect(packs[0].images.some((item) => item.url.startsWith('https:'))).toBe(
      false,
    );
  });

  it('matches the Matrix SDK MXC server and media-ID validation', () => {
    expect(isValidMxcUri('mxc://example.org/media_1-2')).toBe(true);
    expect(isValidMxcUri('mxc://[2001:db8::1]:8448/media')).toBe(true);
    expect(isValidMxcUri('mxc://example.org/media/extra')).toBe(false);
    expect(isValidMxcUri('mxc://example.org:123456/media')).toBe(false);
    expect(isValidMxcUri('mxc://example.org/not%20valid')).toBe(false);
  });

  it('uses unambiguous ids for room and state-key pairs containing colons', () => {
    const { client, account, roomEvents, rebuildRoom } = setup();
    account.set(
      IMAGE_PACK_ROOMS_EVENT_TYPE,
      event(IMAGE_PACK_ROOMS_EVENT_TYPE, '', {
        rooms: {
          '!pack:hs': { '8448:fun': {} },
          '!pack:hs:8448': { fun: {} },
        },
      }),
    );
    roomEvents.set('!pack:hs', [
      event(IMAGE_PACK_EVENT_TYPE, '8448:fun', pack('First'), '!pack:hs'),
    ]);
    roomEvents.set('!pack:hs:8448', [
      event(IMAGE_PACK_EVENT_TYPE, 'fun', pack('Second'), '!pack:hs:8448'),
    ]);
    rebuildRoom('!pack:hs');
    rebuildRoom('!pack:hs:8448');

    const ids = readImagePacks(client as never, '!current:hs').map(
      (item) => item.id,
    );

    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
  });

  it('rebuilds for relevant live events and detaches cleanly', async () => {
    const { service, client, roomEvents, rebuildRoom } = setup();
    roomEvents.set('!current:hs', []);
    rebuildRoom('!current:hs');
    const packs = service.packsFor('!current:hs');
    service.connect('!current:hs');
    roomEvents
      .get('!current:hs')
      ?.push(
        event(IMAGE_PACK_EVENT_TYPE, 'local', pack('Live'), '!current:hs'),
      );
    const handler = client.on.mock.calls.find(
      ([name]) => name === 'RoomState.events',
    )?.[1] as ((changed: ReturnType<typeof event>) => void) | undefined;
    handler?.(event(IMAGE_PACK_EVENT_TYPE, 'local', {}, '!current:hs'));
    await Promise.resolve();

    expect(packs().map((item) => item.name)).toEqual(['Live']);
    service.disconnect('!current:hs');
    expect(packs()).toEqual([]);
    expect(client.off).toHaveBeenCalledWith('RoomState.events', handler);
    expect(client.on).toHaveBeenCalledWith(
      'Room.myMembership',
      expect.any(Function),
    );
    expect(client.off).toHaveBeenCalledWith(
      'Room.myMembership',
      expect.any(Function),
    );
  });

  it('keeps a room consumer current after an account selection change', async () => {
    const { service, client, roomEvents, rebuildRoom } = setup();
    roomEvents.set('!current:hs', []);
    rebuildRoom('!current:hs');
    const roomId = signal('!current:hs');
    // The room page's shape: its template reads the active room's packs, and an effect
    // holds that room's projection while the room is active.
    const packs = computed(() => service.packsFor(roomId())());
    TestBed.runInInjectionContext(() =>
      effect((onCleanup) => {
        const id = roomId();
        service.connect(id);
        onCleanup(() => service.disconnect(id));
      }),
    );
    TestBed.tick();
    expect(packs()).toEqual([]);

    // Installing a pack confirms new account data while the room still projects no pack.
    TestBed.inject(ImagePackSelectionStore).set(client as never, {
      present: true,
      content: { rooms: {} },
    });
    TestBed.tick();

    roomEvents
      .get('!current:hs')
      ?.push(
        event(IMAGE_PACK_EVENT_TYPE, 'local', pack('Live'), '!current:hs'),
      );
    const handler = client.on.mock.calls.find(
      ([name]) => name === 'RoomState.events',
    )?.[1] as ((changed: ReturnType<typeof event>) => void) | undefined;
    expect(handler).toBeDefined();
    handler!(event(IMAGE_PACK_EVENT_TYPE, 'local', {}, '!current:hs'));
    await Promise.resolve();

    expect(packs().map((item) => item.name)).toEqual(['Live']);
  });
});
