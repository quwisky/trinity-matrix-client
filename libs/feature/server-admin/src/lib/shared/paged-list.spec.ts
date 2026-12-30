import { EnvironmentInjector, createEnvironmentInjector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { AdminPage } from '@trinity/data-access/server-admin';
import { Subject } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { PagedList } from './paged-list';

interface Item {
  readonly id: number;
  readonly read?: boolean;
}

const page = (next: string | null, ...ids: number[]): AdminPage<Item> => ({
  items: ids.map((id) => ({ id })),
  next,
});

/** A list whose every request is answered by hand. */
function openList() {
  const requests: Subject<AdminPage<Item>>[] = [];
  const fetch = vi.fn((_from: string | null) => {
    const request = new Subject<AdminPage<Item>>();
    requests.push(request);
    return request;
  });
  const injector = createEnvironmentInjector(
    [],
    TestBed.inject(EnvironmentInjector),
  );
  const list = injector.runInContext(
    () => new PagedList<Item>(fetch, ({ id }) => id),
  );
  return {
    list,
    fetch,
    requests,
    injector,
    ids: () => list.items().map(({ id }) => id),
  };
}

describe('PagedList', () => {
  it('loads the first page and then the next', () => {
    const { list, fetch, requests, ids } = openList();

    list.reload();
    expect(list.loading()).toBe(true);
    requests[0].next(page('2', 5, 4));
    expect(list.loading()).toBe(false);
    expect(list.hasMore()).toBe(true);

    list.loadMore();
    expect(ids()).toEqual([5, 4]);
    requests[1].next(page(null, 3));

    expect(fetch.mock.calls).toEqual([[null], ['2']]);
    expect(ids()).toEqual([5, 4, 3]);
    expect(list.hasMore()).toBe(false);
  });

  it('drops the items and the running request when it reloads', () => {
    const { list, requests, ids } = openList();
    list.reload();
    requests[0].next(page('1', 5));
    list.loadMore();

    list.reload();

    expect(ids()).toEqual([]);
    expect(requests[1].observed).toBe(false);
    requests[1].next(page(null, 4));
    expect(ids()).toEqual([]);
    expect(list.loading()).toBe(true);
    requests[2].next(page(null, 9));
    expect(ids()).toEqual([9]);
  });

  it('loads no more while a page loads, or after the last one', () => {
    const { list, fetch, requests } = openList();
    list.reload();
    list.loadMore();
    expect(fetch).toHaveBeenCalledOnce();

    requests[0].next(page('1', 5));
    list.loadMore();
    list.loadMore();
    expect(fetch).toHaveBeenCalledTimes(2);

    requests[1].next(page(null, 4));
    list.loadMore();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('keeps an item once when newer ones pushed it onto the next page', () => {
    const { list, requests, ids } = openList();
    list.reload();
    requests[0].next(page('2', 5, 4));

    list.loadMore();
    requests[1].next(page(null, 4, 3));

    expect(ids()).toEqual([5, 4, 3]);
  });

  it('keeps the items when more could not load, and tries again', () => {
    const { list, fetch, requests, ids } = openList();
    list.reload();
    requests[0].next(page('1', 5));

    list.loadMore();
    const failure = new Error('x');
    requests[1].error(failure);
    expect(list.error()).toBe(failure);
    expect(list.loading()).toBe(false);
    expect(ids()).toEqual([5]);

    list.loadMore();
    expect(list.error()).toBeNull();
    expect(fetch).toHaveBeenLastCalledWith('1');
    requests[2].next(page(null, 4));
    expect(ids()).toEqual([5, 4]);
  });

  it('removes one item, and asks for the page that moved up behind it', () => {
    const { list, fetch, requests, ids } = openList();
    list.reload();
    requests[0].next(page('3', 5, 4, 3));

    list.remove(4);
    list.remove(99);
    expect(ids()).toEqual([5, 3]);

    list.loadMore();
    expect(fetch).toHaveBeenLastCalledWith('2');
  });

  it('asks again from the moved position when an item goes while more load', () => {
    const { list, fetch, requests, ids } = openList();
    list.reload();
    requests[0].next(page('3', 5, 4, 3));
    list.loadMore();

    list.remove(4);

    expect(requests[1].observed).toBe(false);
    expect(fetch.mock.calls).toEqual([[null], ['3'], ['2']]);
    requests[2].next(page(null, 2, 1));
    expect(ids()).toEqual([5, 3, 2, 1]);
  });

  it('asks again for a page that may still hold the removed item', () => {
    const { list, fetch, requests } = openList();
    list.reload();

    list.remove(5);

    expect(requests[0].observed).toBe(false);
    expect(fetch.mock.calls).toEqual([[null], [null]]);
  });

  it('loads the next page once every loaded item is removed', () => {
    const { list, fetch, requests, ids } = openList();
    list.reload();
    requests[0].next(page('2', 5, 4));

    list.remove(5);
    expect(fetch).toHaveBeenCalledOnce();
    list.remove(4);

    expect(list.loading()).toBe(true);
    expect(fetch).toHaveBeenLastCalledWith('0');
    requests[1].next(page(null, 3));
    expect(ids()).toEqual([3]);

    list.remove(3);
    expect(list.loading()).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('changes one item where it stands, and adds none', () => {
    const { list, fetch, requests } = openList();
    list.reload();
    requests[0].next(page('2', 5, 4));

    list.update(5, { read: true });
    list.update(99, { read: true });

    expect(list.items()).toEqual([{ id: 5, read: true }, { id: 4 }]);
    list.loadMore();
    expect(fetch).toHaveBeenLastCalledWith('2');
  });

  it('asks again for a page that may still hold the old state of an item', () => {
    const { list, fetch, requests } = openList();
    list.reload();

    list.update(5, { read: true });

    expect(requests[0].observed).toBe(false);
    expect(fetch.mock.calls).toEqual([[null], [null]]);
  });

  describe('reloading with its items kept', () => {
    /** Lists 5 and 4, and asks for the first page of something else. */
    function reloadKept() {
      const context = openList();
      context.list.reload();
      context.requests[0].next(page('2', 5, 4));
      context.list.reload({ keepItems: true });
      return context;
    }

    it('keeps them until the first page replaces them', () => {
      const { list, fetch, requests, ids } = reloadKept();
      expect(ids()).toEqual([5, 4]);
      expect(list.isReplacing()).toBe(true);
      expect(list.loading()).toBe(true);

      requests[1].next(page('7', 9, 5));

      expect(ids()).toEqual([9, 5]);
      expect(list.isReplacing()).toBe(false);
      list.loadMore();
      expect(fetch.mock.calls).toEqual([[null], [null], ['7']]);
    });

    it('does not load more of the old ones', () => {
      const { list, fetch } = reloadKept();

      list.loadMore();

      expect(fetch).toHaveBeenCalledTimes(2);
    });

    it('drops them when the first page could not load', () => {
      const { list, fetch, requests, ids } = reloadKept();

      requests[1].error(new Error('x'));

      expect(ids()).toEqual([]);
      expect(list.isReplacing()).toBe(false);
      expect(list.hasMore()).toBe(false);
      list.reload();
      expect(fetch).toHaveBeenLastCalledWith(null);
    });

    it('drops them at once for a reload without them', () => {
      const { list, ids } = reloadKept();

      list.reload();

      expect(ids()).toEqual([]);
      expect(list.isReplacing()).toBe(false);
    });

    it('asks for the first page again when one of them goes or changes', () => {
      const { list, fetch, requests, ids } = reloadKept();

      list.remove(4);
      expect(ids()).toEqual([5]);
      list.update(5, { read: true });
      expect(list.items()).toEqual([{ id: 5, read: true }]);
      list.remove(5);
      expect(list.loading()).toBe(true);

      expect(fetch.mock.calls).toEqual([
        [null],
        [null],
        [null],
        [null],
        [null],
      ]);
      expect(requests.slice(0, 4).some(({ observed }) => observed)).toBe(false);
      requests[4].next(page(null, 3));
      expect(ids()).toEqual([3]);
    });

    it('has nothing to keep in an empty list', () => {
      const { list, requests } = openList();
      list.reload();
      requests[0].next(page('250'));

      list.reload({ keepItems: true });

      expect(list.isReplacing()).toBe(false);
      expect(list.hasMore()).toBe(false);
    });
  });

  it('stops with the injector it was built in', () => {
    const { list, requests, injector } = openList();
    list.reload();

    injector.destroy();

    expect(requests[0].observed).toBe(false);
  });
});
