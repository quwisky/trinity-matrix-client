import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { firstValueFrom, type Observable } from 'rxjs';
import { MatrixError, Method } from 'matrix-js-sdk';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  IMAGE_PACK_EVENT_TYPE,
  IMAGE_PACK_ROOMS_EVENT_TYPE,
  LEGACY_IMAGE_PACK_EVENT_TYPE,
  LEGACY_TRINITY_IMAGE_PACK_ENABLED_USAGE,
  TRINITY_IMAGE_PACK_ENABLED_USAGE,
} from './image-pack.service';
import { mutateSelectionEnabledUsage } from './image-pack-management.model';
import {
  ImagePackManagementError,
  ImagePackManagementService,
  inspectStatePacks,
  readManagedImagePacks,
  validateImagePackSource,
} from './image-pack-management.service';

function event(type: string, stateKey: string, content: unknown) {
  return {
    getType: () => type,
    getStateKey: () => stateKey,
    getContent: () => content,
  };
}

function pack(name: string, usage: unknown = ['sticker']) {
  return {
    pack: { display_name: name, usage, attribution: `${name} authors` },
    images: { wave: { url: `mxc://hs/${name.toLowerCase()}` } },
  };
}

function room(roomId: string, events: ReturnType<typeof event>[]) {
  const state = {
    getStateEvents: (type: string, stateKey?: string) => {
      const matches = events.filter(
        (candidate) => candidate.getType() === type,
      );
      return stateKey === undefined
        ? matches
        : (matches.find((candidate) => candidate.getStateKey() === stateKey) ??
            null);
    },
  };
  return {
    roomId,
    name: `Room ${roomId}`,
    getMyMembership: () => 'join',
    getLiveTimeline: () => ({ getState: () => state }),
  };
}

function setup(options?: {
  stable?: unknown | null;
  legacy?: unknown | null;
  roomEvents?: ReturnType<typeof event>[];
}) {
  const activeUserId = signal<string | null>('@alice:hs');
  let stable: unknown | null = options?.stable ?? null;
  const legacy: unknown | null = options?.legacy ?? null;
  const packRoom = room('!pack:hs', options?.roomEvents ?? []);
  const setAccountData = vi.fn(async (_type: string, content: unknown) => {
    stable = structuredClone(content);
  });
  const client = {
    getUserId: vi.fn(() => '@alice:hs'),
    getAccountData: vi.fn((type: string) => {
      const content = type === IMAGE_PACK_ROOMS_EVENT_TYPE ? stable : legacy;
      return content === null ? undefined : event(type, '', content);
    }),
    http: {
      authedRequest: vi.fn(async (_method: Method, path: string) => {
        const content = path.endsWith(
          encodeURIComponent(IMAGE_PACK_ROOMS_EVENT_TYPE),
        )
          ? stable
          : legacy;
        if (content === null) {
          throw new MatrixError({ errcode: 'M_NOT_FOUND' }, 404);
        }
        return structuredClone(content);
      }),
    },
    setAccountData,
    setAccountDataRaw: setAccountData,
    getRoom: vi.fn((roomId: string) =>
      roomId === '!pack:hs' ? packRoom : null,
    ),
    getRoomIdForAlias: vi.fn(async () => ({
      room_id: '!pack:hs',
      servers: ['hs'],
    })),
    joinRoom: vi.fn(async () => packRoom),
    roomState: vi.fn(async () =>
      (options?.roomEvents ?? []).map((candidate) => ({
        type: candidate.getType(),
        state_key: candidate.getStateKey(),
        content: candidate.getContent(),
        room_id: '!pack:hs',
      })),
    ),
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
      ImagePackManagementService,
      { provide: MatrixClientService, useValue: matrix },
    ],
  });
  return {
    client,
    service: TestBed.inject(ImagePackManagementService),
    stable: () => stable,
  };
}

describe('image-pack management parsing', () => {
  beforeEach(() => TestBed.resetTestingModule());

  it('accepts room ids and aliases but rejects unsafe source text', () => {
    expect(validateImagePackSource(' #packs:example.org ')).toBe(
      '#packs:example.org',
    );
    expect(validateImagePackSource('!packs:example.org')).toBe(
      '!packs:example.org',
    );
    expect(validateImagePackSource('#packs:example.org:8448')).toBe(
      '#packs:example.org:8448',
    );
    expect(validateImagePackSource('#packs:[2001:db8::1]:8448')).toBe(
      '#packs:[2001:db8::1]:8448',
    );
    expect(() => validateImagePackSource('https://example.org')).toThrow(
      ImagePackManagementError,
    );
  });

  it('lets stable state mask same-key legacy state even when malformed', () => {
    const packs = inspectStatePacks('!pack:hs', 'Pack room', [
      {
        type: LEGACY_IMAGE_PACK_EVENT_TYPE,
        state_key: 'same',
        content: pack('Legacy'),
      },
      {
        type: IMAGE_PACK_EVENT_TYPE,
        state_key: 'same',
        content: {},
      },
    ]);

    expect(packs).toMatchObject([
      { stateKey: 'same', eventType: 'stable', status: 'malformed' },
    ]);
  });

  it('reports empty packs and bounds image counts', () => {
    const images = Object.fromEntries(
      Array.from({ length: 510 }, (_, index) => [
        `image-${index}`,
        { url: `mxc://hs/${index}` },
      ]),
    );
    const packs = inspectStatePacks('!pack:hs', null, [
      {
        type: IMAGE_PACK_EVENT_TYPE,
        state_key: '',
        content: { images: {} },
      },
      {
        type: IMAGE_PACK_EVENT_TYPE,
        state_key: 'large',
        content: { images },
      },
    ]);

    expect(packs[0]).toMatchObject({ stateKey: '', status: 'empty' });
    expect(packs[1]).toMatchObject({ imageCount: 500, status: 'available' });
  });

  it('excludes unsafe state keys from discovery without truncating identity', () => {
    const packs = inspectStatePacks('!pack:hs', null, [
      {
        type: IMAGE_PACK_EVENT_TYPE,
        state_key: 'safe',
        content: pack('Safe'),
      },
      {
        type: IMAGE_PACK_EVENT_TYPE,
        state_key: 'x'.repeat(256),
        content: pack('Oversized'),
      },
      {
        type: IMAGE_PACK_EVENT_TYPE,
        state_key: 'control\u0000key',
        content: pack('Control'),
      },
    ]);

    expect(packs.map((candidate) => candidate.stateKey)).toEqual(['safe']);
  });

  it('keeps inaccessible references removable and ignores room-level empty maps', () => {
    const client = {
      getAccountData: () =>
        event(IMAGE_PACK_ROOMS_EVENT_TYPE, '', {
          rooms: {
            '!empty:hs': {},
            '!missing:hs': { pack: {} },
          },
        }),
      getRoom: () => null,
    };

    expect(readManagedImagePacks(client as never)).toMatchObject([
      {
        roomId: '!missing:hs',
        stateKey: 'pack',
        status: 'unavailable',
      },
    ]);
  });

  it('keeps references that are not room ids removable', () => {
    // The SDK keeps rooms in a plain object, so such a key finds an inherited value.
    const known: Record<string, unknown> = {};
    const client = {
      getAccountData: () =>
        event(IMAGE_PACK_ROOMS_EVENT_TYPE, '', {
          rooms: { constructor: { pack: {} } },
        }),
      getRoom: (roomId: string) => known[roomId] || null,
    };

    expect(readManagedImagePacks(client as never)).toMatchObject([
      { roomId: 'constructor', stateKey: 'pack', status: 'unavailable' },
    ]);
  });

  it('reads a namespaced enabled-usage preference from installed references', () => {
    const client = {
      getAccountData: () =>
        event(IMAGE_PACK_ROOMS_EVENT_TYPE, '', {
          rooms: {
            '!pack:hs': {
              fun: { [TRINITY_IMAGE_PACK_ENABLED_USAGE]: ['emoticon'] },
            },
          },
        }),
      getRoom: () =>
        room('!pack:hs', [
          event(
            IMAGE_PACK_EVENT_TYPE,
            'fun',
            pack('Fun', ['emoticon', 'sticker']),
          ),
        ]),
    };

    expect(readManagedImagePacks(client as never)).toMatchObject([
      { usage: ['emoticon', 'sticker'], enabledUsage: ['emoticon'] },
    ]);
  });

  it('uses stable account data exclusively when legacy references also exist', () => {
    const client = {
      getAccountData: (type: string) =>
        type === IMAGE_PACK_ROOMS_EVENT_TYPE
          ? event(type, '', { rooms: {} })
          : event(type, '', { rooms: { '!legacy:hs': { old: true } } }),
      getRoom: () => null,
    };

    expect(readManagedImagePacks(client as never)).toEqual([]);
  });
});

describe('ImagePackManagementService', () => {
  beforeEach(() => TestBed.resetTestingModule());

  it('resolves an alias, discovers authoritative state, and deduplicates legacy', async () => {
    const { service, client } = setup({
      roomEvents: [
        event(LEGACY_IMAGE_PACK_EVENT_TYPE, 'fun', pack('Old')),
        event(IMAGE_PACK_EVENT_TYPE, 'fun', pack('Fun')),
        event(IMAGE_PACK_EVENT_TYPE, 'second', pack('Second')),
      ],
    });

    const result = await firstValueFrom(service.discover('#packs:hs'));

    expect(client.getRoomIdForAlias).toHaveBeenCalledWith('#packs:hs');
    expect(client.roomState).toHaveBeenCalledWith('!pack:hs');
    expect(result.packs.map((candidate) => candidate.name)).toEqual([
      'Fun',
      'Second',
    ]);
    expect(result.packs[0].eventType).toBe('stable');
  });

  it('migrates legacy references on first stable install and writes empty objects', async () => {
    const { service, stable } = setup({
      legacy: {
        rooms: { '!old:hs': { old: true } },
      },
    });

    await firstValueFrom(
      service.install({ roomId: '!pack:hs', stateKey: 'new' }),
    );

    expect(stable()).toEqual({
      rooms: {
        '!old:hs': { old: {} },
        '!pack:hs': { new: {} },
      },
    });
  });

  it('preserves unknown stable fields and removes empty room maps', async () => {
    const { service, stable } = setup({
      stable: {
        future: { value: 1 },
        rooms: {
          '!pack:hs': { remove: {} },
          '!other:hs': { keep: { future: true } },
        },
      },
    });

    await firstValueFrom(
      service.uninstall({ roomId: '!pack:hs', stateKey: 'remove' }),
    );

    expect(stable()).toEqual({
      future: { value: 1 },
      rooms: { '!other:hs': { keep: { future: true } } },
    });
  });

  it('preserves future fields on an already-installed reference', async () => {
    const { service, stable } = setup({
      stable: {
        rooms: { '!pack:hs': { keep: { future: 'value' } } },
      },
    });

    await firstValueFrom(
      service.install({ roomId: '!pack:hs', stateKey: 'keep' }),
    );

    expect(stable()).toEqual({
      rooms: { '!pack:hs': { keep: { future: 'value' } } },
    });
  });

  it('round-trips a prototype-named state key as account data', async () => {
    const { service, stable } = setup({ stable: { rooms: {} } });
    const source = { roomId: '!pack:hs', stateKey: '__proto__' };

    await firstValueFrom(service.install(source));
    expect(
      Object.hasOwn(
        (stable() as { rooms: Record<string, Record<string, unknown>> }).rooms[
          source.roomId
        ],
        source.stateKey,
      ),
    ).toBe(true);

    await firstValueFrom(
      service.setEnabledUsage({ ...source, usage: ['emoticon', 'sticker'] }, [
        'sticker',
      ]),
    );
    expect(stable()).toEqual({
      rooms: {
        '!pack:hs': {
          ['__proto__']: {
            [TRINITY_IMAGE_PACK_ENABLED_USAGE]: ['sticker'],
          },
        },
      },
    });

    await firstValueFrom(service.uninstall(source));
    expect(stable()).toEqual({ rooms: {} });
  });

  it('stores enabled usages in a namespaced field and preserves extensions', async () => {
    const { service, stable } = setup({
      stable: {
        future: { value: 1 },
        rooms: {
          '!pack:hs': { fun: { future: true } },
          '!other:hs': { keep: {} },
        },
      },
    });

    await firstValueFrom(
      service.setEnabledUsage(
        {
          roomId: '!pack:hs',
          stateKey: 'fun',
          usage: ['emoticon', 'sticker'],
        },
        ['emoticon'],
      ),
    );

    expect(stable()).toEqual({
      future: { value: 1 },
      rooms: {
        '!pack:hs': {
          fun: {
            future: true,
            [TRINITY_IMAGE_PACK_ENABLED_USAGE]: ['emoticon'],
          },
        },
        '!other:hs': { keep: {} },
      },
    });
  });

  it('removes the extension when every supported usage is enabled', async () => {
    const { service, stable } = setup({
      stable: {
        rooms: {
          '!pack:hs': {
            fun: { [TRINITY_IMAGE_PACK_ENABLED_USAGE]: ['emoticon'] },
          },
        },
      },
    });

    await firstValueFrom(
      service.setEnabledUsage(
        {
          roomId: '!pack:hs',
          stateKey: 'fun',
          usage: ['emoticon', 'sticker'],
        },
        ['sticker', 'emoticon'],
      ),
    );

    expect(stable()).toEqual({ rooms: { '!pack:hs': { fun: {} } } });
  });

  it('migrates legacy references when changing an enabled usage', async () => {
    const { service, stable } = setup({
      legacy: {
        rooms: {
          '!old:hs': { old: true },
          '!pack:hs': { fun: true },
        },
      },
    });

    await firstValueFrom(
      service.setEnabledUsage(
        {
          roomId: '!pack:hs',
          stateKey: 'fun',
          usage: ['emoticon', 'sticker'],
        },
        ['sticker'],
      ),
    );

    expect(stable()).toEqual({
      rooms: {
        '!old:hs': { old: {} },
        '!pack:hs': {
          fun: { [TRINITY_IMAGE_PACK_ENABLED_USAGE]: ['sticker'] },
        },
      },
    });
  });

  it('reads account data directly from the server before merging', async () => {
    const { service, client, stable } = setup({
      stable: { rooms: { '!other:hs': { remote: {} } } },
    });
    client.getAccountData.mockReturnValue(undefined);

    await firstValueFrom(
      service.install({ roomId: '!pack:hs', stateKey: 'local' }),
    );

    expect(client.http.authedRequest).toHaveBeenCalledWith(
      Method.Get,
      '/user/%40alice%3Ahs/account_data/m.image_pack.rooms',
    );
    expect(stable()).toEqual({
      rooms: {
        '!other:hs': { remote: {} },
        '!pack:hs': { local: {} },
      },
    });
  });

  it('retries when verification contains an unrelated remote change', async () => {
    const { service, client, stable } = setup({ stable: { rooms: {} } });
    client.http.authedRequest
      .mockResolvedValueOnce({ rooms: {} })
      .mockResolvedValueOnce({
        remote: { revision: 1 },
        rooms: { '!pack:hs': { local: {} } },
      })
      .mockResolvedValueOnce({
        remote: { revision: 1 },
        rooms: { '!pack:hs': { local: {} } },
      });

    await firstValueFrom(
      service.install({ roomId: '!pack:hs', stateKey: 'local' }),
    );

    expect(client.setAccountData).toHaveBeenCalledTimes(2);
    expect(stable()).toEqual({
      remote: { revision: 1 },
      rooms: { '!pack:hs': { local: {} } },
    });
  });

  it('serializes same-client writes and merges each against fresh state', async () => {
    const { service, client, stable } = setup({ stable: { rooms: {} } });
    let releaseFirst: (() => void) | undefined;
    client.setAccountData.mockImplementationOnce(
      async (_type: string, content: unknown) => {
        await new Promise<void>((resolve) => (releaseFirst = resolve));
        await Promise.resolve();
        const target = stable() as Record<string, unknown>;
        Object.assign(target, structuredClone(content));
      },
    );

    const first = firstValueFrom(
      service.install({ roomId: '!pack:hs', stateKey: 'one' }),
    );
    const second = firstValueFrom(
      service.install({ roomId: '!pack:hs', stateKey: 'two' }),
    );
    await vi.waitFor(() => expect(releaseFirst).toBeTypeOf('function'));
    expect(client.setAccountData).toHaveBeenCalledTimes(1);
    releaseFirst?.();
    await Promise.all([first, second]);

    expect(client.setAccountData).toHaveBeenCalledTimes(2);
    expect(stable()).toEqual({
      rooms: { '!pack:hs': { one: {}, two: {} } },
    });
  });

  it('reports a conflict after bounded failed verification', async () => {
    const { service, client } = setup({ stable: { rooms: {} } });
    client.setAccountData.mockResolvedValue(undefined);

    await expect(
      firstValueFrom(service.install({ roomId: '!pack:hs', stateKey: 'lost' })),
    ).rejects.toMatchObject({ code: 'write-conflict' });
    expect(client.setAccountData).toHaveBeenCalledTimes(3);
  });
});

describe('mutateSelectionEnabledUsage', () => {
  it('drops the retired enabled-usage key when it rewrites a reference', () => {
    const content = {
      rooms: {
        '!pack:hs': {
          fun: { [LEGACY_TRINITY_IMAGE_PACK_ENABLED_USAGE]: ['sticker'] },
        },
      },
    };
    const source = {
      roomId: '!pack:hs',
      stateKey: 'fun',
      usage: ['emoticon', 'sticker'],
    } as never;
    const next = mutateSelectionEnabledUsage(content, source, ['emoticon']);
    const reference = (
      next['rooms'] as Record<string, Record<string, Record<string, unknown>>>
    )['!pack:hs']['fun'];
    expect(reference[TRINITY_IMAGE_PACK_ENABLED_USAGE]).toEqual(['emoticon']);
    expect(LEGACY_TRINITY_IMAGE_PACK_ENABLED_USAGE in reference).toBe(false);
  });
});

describe('ImagePackManagementService installed packs', () => {
  beforeEach(() => TestBed.resetTestingModule());

  const installedFun = {
    stable: { rooms: { '!pack:hs': { fun: {} } } },
    roomEvents: [event(IMAGE_PACK_EVENT_TYPE, 'fun', pack('Fun'))],
  };

  /** The listener the service attached for `eventName`, as the SDK would call it. */
  function listener(
    client: ReturnType<typeof setup>['client'],
    eventName: string,
  ): (event: { getType(): string }) => void {
    const bound = client.on.mock.calls.find(([name]) => name === eventName);
    if (!bound) throw new Error(`no ${eventName} listener`);
    return bound[1];
  }

  it('shows the installed packs only while someone is connected', () => {
    const { service } = setup(installedFun);
    expect(service.installed()).toEqual([]);

    service.connect();
    service.connect();
    expect(service.installed()).toMatchObject([
      { roomId: '!pack:hs', stateKey: 'fun', name: 'Fun' },
    ]);

    service.disconnect();
    expect(service.installed()).toHaveLength(1);
    service.disconnect();
    expect(service.installed()).toEqual([]);
  });

  it('removes its listeners with the last consumer', () => {
    const { service, client } = setup(installedFun);

    service.connect();
    service.disconnect();

    expect(client.off.mock.calls.map(([name]) => name).sort()).toEqual(
      client.on.mock.calls.map(([name]) => name).sort(),
    );
    expect(client.off.mock.calls.map(([, handler]) => handler)).toEqual(
      expect.arrayContaining(
        client.on.mock.calls.map(([, handler]) => handler),
      ),
    );
  });

  it('reads the packs again when pack state or the pack list changes, and for nothing else', async () => {
    const { service, client } = setup(installedFun);
    service.connect();
    const rebuilt = () => client.getAccountData.mock.calls.length;
    const settled = async (emit: () => void) => {
      const before = rebuilt();
      emit();
      await Promise.resolve();
      return rebuilt() > before;
    };
    const onState = listener(client, 'RoomState.events');
    const onAccountData = listener(client, 'accountData');

    expect(await settled(() => onState(event('m.room.topic', '', {})))).toBe(
      false,
    );
    expect(await settled(() => onAccountData(event('m.direct', '', {})))).toBe(
      false,
    );
    for (const type of [IMAGE_PACK_EVENT_TYPE, LEGACY_IMAGE_PACK_EVENT_TYPE]) {
      expect(await settled(() => onState(event(type, 'fun', {})))).toBe(true);
    }
    for (const type of [IMAGE_PACK_ROOMS_EVENT_TYPE, 'im.ponies.emote_rooms']) {
      expect(await settled(() => onAccountData(event(type, '', {})))).toBe(
        true,
      );
    }
  });
});

describe('ImagePackManagementService discovery failures', () => {
  beforeEach(() => TestBed.resetTestingModule());

  it('joins a pack room the account is not in, through the alias’s servers', async () => {
    const { service, client } = setup({
      roomEvents: [event(IMAGE_PACK_EVENT_TYPE, 'fun', pack('Fun'))],
    });
    client.getRoom.mockReturnValue(null);

    const result = await firstValueFrom(service.discover('#packs:hs'));

    expect(client.joinRoom).toHaveBeenCalledWith('!pack:hs', {
      viaServers: ['hs'],
    });
    expect(result.roomName).toBeNull();
  });

  it('does not join a room the account is already in', async () => {
    const { service, client } = setup({
      roomEvents: [event(IMAGE_PACK_EVENT_TYPE, 'fun', pack('Fun'))],
    });

    const result = await firstValueFrom(service.discover('!pack:hs'));

    expect(client.joinRoom).not.toHaveBeenCalled();
    expect(client.getRoomIdForAlias).not.toHaveBeenCalled();
    expect(result.roomName).toBe('Room !pack:hs');
  });

  it('reports a room that publishes no usable pack', async () => {
    const { service } = setup({
      roomEvents: [event('m.room.topic', '', { topic: 'no packs here' })],
    });

    await expect(
      firstValueFrom(service.discover('!pack:hs')),
    ).rejects.toMatchObject({ code: 'no-packs' });
  });

  it('refuses every command while signed out, without a request', async () => {
    const { service, client } = setup();
    (
      TestBed.inject(MatrixClientService) as unknown as {
        isInitialized: boolean;
      }
    ).isInitialized = false;
    const source = { roomId: '!pack:hs', stateKey: 'fun' };

    const commands: Observable<unknown>[] = [
      service.discover('!pack:hs'),
      service.install(source),
      service.uninstall(source),
      service.setEnabledUsage({ ...source, usage: ['sticker'] }, ['sticker']),
    ];
    for (const command of commands) {
      await expect(firstValueFrom(command)).rejects.toMatchObject({
        code: 'not-signed-in',
      });
    }

    expect(client.http.authedRequest).not.toHaveBeenCalled();
    expect(client.roomState).not.toHaveBeenCalled();
  });
});
