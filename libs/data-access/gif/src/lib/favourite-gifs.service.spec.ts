import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { ClientEvent, MatrixError, type Method } from 'matrix-js-sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FAVOURITE_GIFS_EVENT_TYPE,
  FavouriteGifsService,
} from './favourite-gifs.service';
import { GifSettingsService } from './gif-settings.service';

type Content = { gifs: unknown };

function fakeAccount(userId: string, gifs?: unknown) {
  let server: Content | undefined = gifs === undefined ? undefined : { gifs };
  const listeners = new Map<string, (event: unknown) => void>();
  const event = (content: Content) => ({
    getType: () => FAVOURITE_GIFS_EVENT_TYPE,
    getContent: () => content,
  });
  let local = server && event(server);
  const write = vi.fn(async (_type: string, content: Content) => {
    server = structuredClone(content);
  });
  const client = {
    getUserId: () => userId,
    getAccountData: () => local,
    setAccountDataRaw: write,
    http: {
      authedRequest: vi.fn(async (_method: Method, _path: string) => {
        if (!server) throw new MatrixError({ errcode: 'M_NOT_FOUND' }, 404);
        return structuredClone(server);
      }),
    },
    on: (name: string, listener: (event: unknown) => void) =>
      listeners.set(name, listener),
    off: () => undefined,
  };
  /** Leaves the next write open until the test answers it. */
  const holdWrite = () => {
    let answer = { succeed: () => {}, fail: () => {} };
    write.mockImplementationOnce(
      (_type: string, content: Content) =>
        new Promise<void>((resolve, reject) => {
          answer = {
            succeed: () => {
              server = structuredClone(content);
              resolve();
            },
            fail: () => reject(new Error('offline')),
          };
        }),
    );
    return { succeed: () => answer.succeed(), fail: () => answer.fail() };
  };
  return {
    userId,
    client,
    write,
    holdWrite,
    written: () => server?.gifs,
    /** Another device's write that sync has not delivered yet. */
    writeElsewhere: (next: string[]) => (server = { gifs: next }),
    sync: (next: string[]) => {
      server = { gifs: next };
      local = event(server);
      listeners.get(ClientEvent.AccountData)?.(local);
    },
  };
}

function setup(gifs?: unknown) {
  const alice = fakeAccount('@alice:hs', gifs);
  const bob = fakeAccount('@bob:hs');
  const active = signal(alice);
  const activeUserId = signal(alice.userId);
  TestBed.configureTestingModule({
    providers: [
      {
        provide: MatrixClientService,
        useValue: {
          isInitialized: true,
          get instance() {
            return active().client;
          },
          activeUserId,
        },
      },
    ],
  });
  const service = TestBed.inject(FavouriteGifsService);
  const settings = TestBed.inject(GifSettingsService);
  const failures = vi.fn();
  service.saveFailed.subscribe(failures);
  service.run().subscribe();
  TestBed.tick();
  /** Without a tick, the shown list has not followed the switch yet. */
  const switchTo = (account: typeof alice, { tick = true } = {}) => {
    active.set(account);
    activeUserId.set(account.userId);
    if (tick) TestBed.tick();
  };
  const shown = () => [...service.ids()];
  return { service, settings, alice, bob, switchTo, shown, failures };
}

async function settle() {
  await vi.advanceTimersByTimeAsync(0);
  TestBed.tick();
}

describe('FavouriteGifsService', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('is empty without account data', () => {
    const { shown } = setup();

    expect(shown()).toEqual([]);
  });

  it("shows only the active provider's favourites and keeps the others stored", async () => {
    const { service, settings, alice, shown } = setup(['giphy:abc', 'klipy:1']);

    expect(shown()).toEqual(['1']);
    service.toggle('2');
    await settle();

    expect(alice.written()).toEqual(['klipy:2', 'giphy:abc', 'klipy:1']);
    settings.save('giphy', 'KEY');
    expect(shown()).toEqual(['abc']);
  });

  it('ignores stored content that is not a list of GIF ids', () => {
    const { shown } = setup(['klipy:1', 'klipy:1', 'nope', null, 'klipy:x']);

    expect(shown()).toEqual(['1']);
  });

  it('keeps the favourites of a service it does not know, and shows none of them', async () => {
    const { service, alice, shown } = setup([
      'tenor:Ab-3_x',
      'klipy:1',
      'klipy:x',
      'tenor:',
      'tenor: 5',
      ':7',
      'plain',
      `tenor:${'9'.repeat(300)}`,
    ]);

    expect(shown()).toEqual(['1']);
    service.toggle('2');
    await settle();

    expect(alice.written()).toEqual(['klipy:2', 'tenor:Ab-3_x', 'klipy:1']);
  });

  it('stars and unstars at once', async () => {
    const { service, alice, shown } = setup(['klipy:1']);

    service.toggle('2');
    expect(shown()).toEqual(['2', '1']);
    service.toggle('1');
    expect(shown()).toEqual(['2']);
    await settle();

    expect(alice.written()).toEqual(['klipy:2']);
  });

  it('unstars a saved star before sync has echoed it', async () => {
    const { service, alice, shown } = setup();
    service.toggle('2');
    await settle();

    service.toggle('2');
    await settle();

    expect(shown()).toEqual([]);
    expect(alice.written()).toEqual([]);
  });

  it("applies the star to the server's copy", async () => {
    const { service, alice, shown } = setup(['klipy:1']);
    alice.writeElsewhere(['klipy:9', 'klipy:1']);

    service.toggle('2');
    await settle();

    expect(alice.written()).toEqual(['klipy:2', 'klipy:9', 'klipy:1']);
    expect(shown()).toEqual(['2', '9', '1']);
  });

  it('drops the oldest at the 101st favourite', async () => {
    const { service, alice } = setup(
      Array.from({ length: 100 }, (_, i) => `klipy:${i + 1}`),
    );

    service.toggle('500');
    await settle();

    expect(alice.written()).toHaveLength(100);
    expect(alice.written()).not.toContain('klipy:100');
  });

  it('writes a star to the account it was given in after a switch', async () => {
    const { service, alice, bob, switchTo, shown } = setup();

    service.toggle('1');
    switchTo(bob);
    await settle();

    expect(alice.written()).toEqual(['klipy:1']);
    expect(bob.write).not.toHaveBeenCalled();
    expect(shown()).toEqual([]);
  });

  it('puts the star back and reports each save that failed', async () => {
    const { service, alice, shown, failures } = setup(['klipy:1']);
    alice.write.mockRejectedValue(new Error('offline'));

    service.toggle('2');
    expect(shown()).toEqual(['2', '1']);
    await settle();

    expect(shown()).toEqual(['1']);
    expect(failures).toHaveBeenCalledTimes(1);
    service.toggle('2');
    await settle();
    expect(failures).toHaveBeenCalledTimes(2);
  });

  it('writes to the account whose list is still shown during a switch', async () => {
    const { service, alice, bob, switchTo } = setup(['klipy:1']);

    switchTo(bob, { tick: false });
    service.toggle('1');
    await settle();

    expect(alice.written()).toEqual([]);
    expect(bob.write).not.toHaveBeenCalled();
  });

  it('applies a toggle made while a write runs, in order', async () => {
    const { service, alice, shown } = setup();
    const first = alice.holdWrite();

    service.toggle('1');
    await settle();
    service.toggle('2');
    await settle();
    expect(alice.write).toHaveBeenCalledTimes(1);
    expect(shown()).toEqual(['2', '1']);

    first.succeed();
    await settle();

    expect(alice.written()).toEqual(['klipy:2', 'klipy:1']);
    expect(shown()).toEqual(['2', '1']);
  });

  it('takes back only the failed star when a queued one succeeds', async () => {
    const { service, alice, shown, failures } = setup();
    const first = alice.holdWrite();

    service.toggle('1');
    await settle();
    service.toggle('2');
    first.fail();
    await settle();

    expect(alice.written()).toEqual(['klipy:2']);
    expect(shown()).toEqual(['2']);
    expect(failures).toHaveBeenCalledTimes(1);
  });

  it('reports a failure once, also after a switch to another account and back', async () => {
    const { service, alice, bob, switchTo, failures } = setup();
    const write = alice.holdWrite();
    service.toggle('1');
    await settle();

    switchTo(bob);
    write.fail();
    await settle();
    switchTo(alice);

    expect(failures).toHaveBeenCalledTimes(1);
  });

  it("keeps another device's newer list when a save is answered late", async () => {
    const { service, alice, shown } = setup(['klipy:1']);
    const write = alice.holdWrite();
    service.toggle('2');
    await settle();

    alice.sync(['klipy:3', 'klipy:2', 'klipy:1']);
    write.succeed();
    await settle();

    expect(shown()).toEqual(['3', '2', '1']);
  });

  it('follows another device as it syncs', async () => {
    const { alice, shown } = setup(['klipy:1']);

    alice.sync(['klipy:3']);
    await settle();

    expect(shown()).toEqual(['3']);
  });
});
