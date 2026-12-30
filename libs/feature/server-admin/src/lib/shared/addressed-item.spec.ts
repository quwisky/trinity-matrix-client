import {
  EnvironmentInjector,
  createEnvironmentInjector,
  signal,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ServerAdminError } from '@trinity/data-access/server-admin';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { Subject } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AddressedItem } from './addressed-item';
import { LeftChanges, type AcceptedChange } from './left-changes';

interface Address {
  readonly accountId: string;
  readonly id: string;
}
interface Item {
  readonly name: string;
  readonly isBlocked: boolean;
}

const ME = '@me:one.example';
const ALICE: Address = { accountId: ME, id: 'alice' };
const BOB: Address = { accountId: ME, id: 'bob' };
const BLOCKED: AcceptedChange = { room: { blocked: true } };
const NAMED_ALICE: Item = { name: 'Alice', isBlocked: false };
const NAMED_BOB: Item = { name: 'Bob', isBlocked: false };

/** An item whose requests are answered by hand, in the order they were made. */
function setup() {
  TestBed.configureTestingModule({
    providers: [provideI18nTesting(['common', 'serverAdmin'])],
  });
  const injector = createEnvironmentInjector(
    [],
    TestBed.inject(EnvironmentInjector),
  );
  const address = signal<Address | null>(ALICE);
  const requests: Subject<Item>[] = [];
  const read = vi.fn((_address: Address) => {
    const request = new Subject<Item>();
    requests.push(request);
    return request;
  });
  const item = injector.runInContext(
    () =>
      new AddressedItem<Address, Item>({
        address,
        read,
        name: 'test item',
        fallbackKey: 'serverAdmin.room.loadFailed',
        changeable: {
          idOf: ({ id }) => id,
          apply: (shown, { room }) => ({
            ...shown,
            isBlocked: room?.blocked ?? shown.isBlocked,
          }),
        },
      }),
  );
  TestBed.tick();
  return {
    item,
    read,
    requests,
    injector,
    /** Before the page has caught up with it. */
    readdress: (next: Address | null) => address.set(next),
    moveTo: (next: Address | null) => {
      address.set(next);
      TestBed.tick();
    },
    answer: (request: Subject<Item>, value: Item) => {
      request.next(value);
      request.complete();
    },
  };
}

const loaded = (value: Item) => ({ kind: 'loaded', outdated: null, ...value });
const LOADING = { kind: 'loading' };

describe('AddressedItem', () => {
  afterEach(() => vi.restoreAllMocks());

  it('reads the item in the address', () => {
    const { item, read, requests, answer } = setup();
    expect(read).toHaveBeenCalledExactlyOnceWith(ALICE);
    expect(item.view()).toEqual(LOADING);

    answer(requests[0], NAMED_ALICE);

    expect(item.view()).toEqual(loaded(NAMED_ALICE));
  });

  describe('never shows one item under the address of another', () => {
    it('from the moment the address changes', () => {
      const { item, requests, answer, readdress } = setup();
      answer(requests[0], NAMED_ALICE);

      readdress(BOB);

      expect(item.view()).toEqual(LOADING);
    });

    it('when the first one answers late', () => {
      const { item, requests, answer, moveTo } = setup();
      moveTo(BOB);
      expect(requests[0].observed).toBe(false);

      answer(requests[1], NAMED_BOB);

      expect(item.view()).toEqual(loaded(NAMED_BOB));
    });

    it('when the first one is read again and answers late', () => {
      const { item, requests, answer, moveTo } = setup();
      answer(requests[0], NAMED_ALICE);
      item.reload({}).subscribe();
      moveTo(BOB);
      answer(requests[2], NAMED_BOB);

      answer(requests[1], NAMED_ALICE);

      expect(item.view()).toEqual(loaded(NAMED_BOB));
    });

    it('when the address names none', () => {
      const { item, read, requests, answer, moveTo } = setup();
      answer(requests[0], NAMED_ALICE);

      moveTo(null);

      expect(item.view()).toEqual(LOADING);
      expect(read).toHaveBeenCalledOnce();
    });
  });

  it('says that the item is gone without logging it', () => {
    const warn = vi.spyOn(console, 'warn');
    const { item, requests } = setup();

    requests[0].error(new ServerAdminError('not-found'));

    expect(item.view()).toEqual({ kind: 'not-found' });
    expect(warn).not.toHaveBeenCalled();
  });

  it('keeps saying why it failed until another try has answered', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { item, requests, answer } = setup();
    requests[0].error(new Error('x'));
    const failed = { kind: 'failed', text: "Couldn't load the room." };
    expect(item.view()).toEqual(failed);

    item.load();
    expect(item.loading()).toBe(true);
    expect(item.view()).toEqual(failed);

    answer(requests[1], NAMED_ALICE);
    expect(item.view()).toEqual(loaded(NAMED_ALICE));
  });

  it('shows an accepted change before the item was read again', () => {
    const { item, requests, answer } = setup();
    answer(requests[0], NAMED_ALICE);

    item.reload(BLOCKED).subscribe();

    expect(item.view()).toEqual(loaded({ ...NAMED_ALICE, isBlocked: true }));
  });

  it('keeps an accepted change, and says that it is outdated, when an uncertain one cancels its reading and fails', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { item, requests, answer } = setup();
    answer(requests[0], NAMED_ALICE);
    item.reload(BLOCKED).subscribe();

    item.reload(null).subscribe();
    expect(requests[1].observed).toBe(false);
    requests[2].error(new Error('x'));

    expect(item.view()).toEqual({
      ...loaded({ ...NAMED_ALICE, isBlocked: true }),
      outdated: "The change was made, but this page couldn't be refreshed.",
    });
  });

  it('is not outdated by an uncertain change once an accepted one was read', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { item, requests, answer } = setup();
    answer(requests[0], NAMED_ALICE);
    item.reload(BLOCKED).subscribe();
    answer(requests[1], { ...NAMED_ALICE, isBlocked: true });

    item.reload(null).subscribe();
    requests[2].error(new Error('x'));

    expect(item.view()).toEqual(loaded({ ...NAMED_ALICE, isBlocked: true }));
  });

  it('keeps the item, with the change, when it cannot be read again', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { item, requests, answer } = setup();
    answer(requests[0], NAMED_ALICE);

    item.reload(BLOCKED).subscribe();
    requests[1].error(new Error('x'));

    expect(item.view()).toEqual({
      kind: 'loaded',
      name: 'Alice',
      isBlocked: true,
      outdated: "The change was made, but this page couldn't be refreshed.",
    });
  });

  it('stays as it is when it cannot be read again after an uncertain change', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { item, requests, answer } = setup();
    answer(requests[0], NAMED_ALICE);

    item.reload(null).subscribe();
    requests[1].error(new Error('x'));

    expect(item.view()).toEqual(loaded(NAMED_ALICE));
  });

  it('shows the last reading, though an earlier one answers after it', () => {
    const { item, requests, answer } = setup();
    answer(requests[0], NAMED_ALICE);
    const isDone = vi.fn();
    item.reload({}).subscribe({ complete: isDone });

    item.reload(BLOCKED).subscribe();
    expect(isDone).toHaveBeenCalledOnce();
    answer(requests[2], { ...NAMED_ALICE, isBlocked: true });
    answer(requests[1], NAMED_ALICE);

    expect(item.view()).toEqual(loaded({ ...NAMED_ALICE, isBlocked: true }));
  });

  it('shows the last reading when it is loaded anew while a reload is under way', () => {
    const { item, requests, answer } = setup();
    answer(requests[0], NAMED_ALICE);
    item.reload({}).subscribe();

    item.load();
    answer(requests[2], { ...NAMED_ALICE, isBlocked: true });
    answer(requests[1], NAMED_ALICE);

    expect(item.view()).toEqual(loaded({ ...NAMED_ALICE, isBlocked: true }));
  });

  describe('told of a change made from a page that was left', () => {
    const tell = (id: string, accountId = ME) =>
      TestBed.inject(LeftChanges).made$.next({
        accountId,
        id,
        change: BLOCKED,
      });

    it('shows it, and reads the item again', () => {
      const { item, requests, answer } = setup();
      answer(requests[0], NAMED_ALICE);

      tell('alice');
      expect(item.view()).toEqual(loaded({ ...NAMED_ALICE, isBlocked: true }));
      answer(requests[1], { name: 'Alice 2', isBlocked: true });

      expect(item.view()).toEqual(loaded({ name: 'Alice 2', isBlocked: true }));
    });

    it('starts over a reading under way, which may be from before it', () => {
      const { item, requests, answer } = setup();

      tell('alice');
      expect(requests[0].observed).toBe(false);
      answer(requests[1], { ...NAMED_ALICE, isBlocked: true });

      expect(item.view()).toEqual(loaded({ ...NAMED_ALICE, isBlocked: true }));
      expect(item.loading()).toBe(false);
    });

    it('starts over a reading under way of an item already shown', () => {
      const { item, requests, answer } = setup();
      answer(requests[0], NAMED_ALICE);
      item.load();

      tell('alice');

      expect(requests[1].observed).toBe(false);
      answer(requests[2], { ...NAMED_ALICE, isBlocked: true });
      expect(item.view()).toEqual(loaded({ ...NAMED_ALICE, isBlocked: true }));
      expect(item.loading()).toBe(false);
    });

    it('does nothing when it is about something else', () => {
      const { read, requests, answer } = setup();
      answer(requests[0], NAMED_ALICE);

      tell('bob');

      expect(read).toHaveBeenCalledOnce();
    });

    it.each([
      ["another server's", '@me:two.example', 1],
      ['another admin of the same server', '@other:one.example', 2],
    ])('heeds the account that made it: %s', (_case, accountId, reads) => {
      const { read, requests, answer } = setup();
      answer(requests[0], NAMED_ALICE);

      tell('alice', accountId);

      expect(read).toHaveBeenCalledTimes(reads);
    });

    it('stops listening once its page is gone', () => {
      const { read, requests, answer, injector } = setup();
      answer(requests[0], NAMED_ALICE);

      injector.destroy();
      tell('alice');

      expect(read).toHaveBeenCalledOnce();
    });
  });

  it('stops asking once its page is gone', () => {
    const { requests, injector } = setup();

    injector.destroy();

    expect(requests[0].observed).toBe(false);
  });
});
