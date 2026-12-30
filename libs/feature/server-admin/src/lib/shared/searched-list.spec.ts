import {
  EnvironmentInjector,
  createEnvironmentInjector,
  signal,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  ServerAdminAccessService,
  type AdminPage,
  type ServerAdminAccess,
} from '@trinity/data-access/server-admin';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { MockProvider } from 'ng-mocks';
import { Observable, Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ServerAdminNavigation } from '../server-admin-navigation';
import { SearchedList, perAccountSignal } from './searched-list';

const ALICE = '@alice:one.example';
const BOB = '@bob:two.example';

/** A list of names whose every request is answered by hand, with a filter as Users has. */
function openList() {
  const accountId = signal<string | null>(ALICE);
  const access = signal<ReadonlyMap<string, ServerAdminAccess>>(
    new Map([
      [ALICE, 'admin'],
      [BOB, 'admin'],
    ]),
  );
  TestBed.configureTestingModule({
    providers: [
      provideI18nTesting(['common', 'serverAdmin']),
      MockProvider(ServerAdminNavigation, { accountId }),
      MockProvider(ServerAdminAccessService, { access }),
    ],
  });
  const requests: Subject<AdminPage<string>>[] = [];
  const fetch = vi.fn((..._query: unknown[]): Observable<AdminPage<string>> => {
    const request = new Subject<AdminPage<string>>();
    requests.push(request);
    return request;
  });
  const { searched, filter } = createEnvironmentInjector(
    [],
    TestBed.inject(EnvironmentInjector),
  ).runInContext(() => {
    const filter = perAccountSignal(false);
    const searched = new SearchedList<string>({
      operation: 'load names',
      fallbackKey: 'serverAdmin.users.loadFailed',
      fetch,
      key: (name) => name,
      filter,
    });
    return { searched, filter };
  });
  TestBed.tick();
  return {
    searched,
    filter,
    accountId,
    access,
    requests,
    fetch,
    search: (text: string) => {
      searched.search.set(text);
      TestBed.tick();
      vi.advanceTimersByTime(300);
      TestBed.tick();
    },
    names: () => searched.list.items(),
  };
}

describe('SearchedList', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('keeps the rows until those of another search or filter are there', () => {
    const { searched, filter, requests, search, names } = openList();
    requests[0].next({ items: ['Ines', 'Sam'], next: null });

    search('sam');
    expect(requests).toHaveLength(2);
    expect(names()).toEqual(['Ines', 'Sam']);
    expect(searched.isSettled()).toBe(false);
    requests[1].next({ items: ['Sam'], next: null });
    expect(names()).toEqual(['Sam']);
    expect(searched.isSettled()).toBe(true);

    filter.set(true);
    TestBed.tick();
    expect(requests).toHaveLength(3);
    expect(names()).toEqual(['Sam']);
    expect(searched.isSettled()).toBe(false);
  });

  it('shows a failed search without the rows of the one before', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { searched, requests, search, names } = openList();
    requests[0].next({ items: ['Ines'], next: null });

    search('sam');
    requests[1].error(new Error('x'));

    expect(names()).toEqual([]);
    expect(searched.failure()).toBe("Couldn't load the users.");
  });

  it('drops the rows, the search and the filter at once for another account', () => {
    const context = openList();
    const { searched, filter, accountId, requests, fetch, names } = context;
    context.search('ines');
    filter.set(true);
    TestBed.tick();
    requests[2].next({ items: ['Ines'], next: null });

    accountId.set(BOB);
    TestBed.tick();

    expect(names()).toEqual([]);
    expect(searched.search()).toBe('');
    expect(filter()).toBe(false);
    expect(fetch).toHaveBeenLastCalledWith(BOB, { search: '', from: null });
  });

  describe('while the acting account is gone', () => {
    function loseAccount() {
      const context = openList();
      context.search('ines');
      context.filter.set(true);
      TestBed.tick();
      context.requests[2].next({ items: ['Ines'], next: null });
      context.fetch.mockClear();
      context.accountId.set(null);
      TestBed.tick();
      return context;
    }

    it('shows no rows, and keeps the search and the filter for its return', () => {
      const { searched, filter, accountId, fetch, names } = loseAccount();
      expect(names()).toEqual([]);
      expect(fetch).not.toHaveBeenCalled();

      accountId.set(ALICE);
      TestBed.tick();

      expect(searched.search()).toBe('ines');
      expect(filter()).toBe(true);
      expect(fetch).toHaveBeenCalledExactlyOnceWith(ALICE, {
        search: 'ines',
        from: null,
      });
    });

    it('starts over when another account takes its place', () => {
      const { searched, filter, accountId, fetch } = loseAccount();

      accountId.set(BOB);
      TestBed.tick();

      expect(searched.search()).toBe('');
      expect(filter()).toBe(false);
      expect(fetch).toHaveBeenCalledExactlyOnceWith(BOB, {
        search: '',
        from: null,
      });
    });
  });

  it('shows no rows once the account is no admin', () => {
    const { access, requests, names } = openList();
    requests[0].next({ items: ['Ines'], next: null });

    access.set(new Map([[ALICE, 'not-admin']]));
    TestBed.tick();

    expect(names()).toEqual([]);
  });
});
