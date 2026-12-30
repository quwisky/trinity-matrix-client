import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  ServerAdminAccessService,
  ServerAdminError,
  ServerAdminReportsService,
  type AdminPage,
  type MessageReport,
  type PersonReport,
  type ServerAdminAccess,
} from '@trinity/data-access/server-admin';
import { DateTimeFormatService } from '@trinity/platform-native';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { render, screen, within } from '@trinity/testing';
import { MockProvider } from 'ng-mocks';
import { Observable, Subject } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ServerAdminNavigation } from '../server-admin-navigation';
import { ReportsListComponent } from './reports-list.component';
import { ReportsStore } from './reports-store';

const ALICE = '@alice:one.example';
const BOB = '@bob:two.example';

const messageReport = (
  id: number,
  part: Partial<MessageReport> = {},
): MessageReport => ({
  id,
  receivedAt: 1_700_000_000_000,
  roomId: '!room:one.example',
  eventId: `$${id}`,
  roomName: 'Lounge',
  senderId: '@deals:one.example',
  reporterId: '@sam:one.example',
  reason: 'keeps posting ads',
  ...part,
});
const personReport = (id: number): PersonReport => ({
  id,
  receivedAt: 1_700_000_000_000,
  userId: '@marek:one.example',
  reporterId: '@ines:one.example',
  reason: 'insulting people',
});

/** A report list whose requests are answered by hand. */
function reportRequests<T>() {
  const requests: Subject<AdminPage<T>>[] = [];
  const load = vi.fn(
    (_accountId: string, _from: string | null): Observable<AdminPage<T>> => {
      const request = new Subject<AdminPage<T>>();
      requests.push(request);
      return request;
    },
  );
  return { load, requests };
}

async function renderList(
  answers: Readonly<Record<string, ServerAdminAccess>> = {
    [ALICE]: 'admin',
    [BOB]: 'admin',
  },
) {
  const messages = reportRequests<MessageReport>();
  const people = reportRequests<PersonReport>();
  const accountId = signal<string | null>(ALICE);
  const access = signal(new Map(Object.entries(answers)));
  const openItem = vi.fn();
  const view = await render(ReportsListComponent, {
    providers: [
      provideI18nTesting(['common', 'serverAdmin']),
      ReportsStore,
      MockProvider(ServerAdminNavigation, {
        accountId,
        returnedFrom: signal(null),
        openItem,
      }),
      MockProvider(ServerAdminAccessService, { access }),
      MockProvider(ServerAdminReportsService, {
        messageReports: messages.load,
        personReports: people.load,
      }),
    ],
  });
  return {
    ...view,
    messages,
    people,
    accountId,
    access,
    openItem,
    answer: async <T>(
      request: Subject<AdminPage<T>>,
      items: readonly T[],
      next: string | null = null,
    ) => {
      request.next({ items, next });
      await view.fixture.whenStable();
    },
    fail: async <T>(request: Subject<T>, error: unknown) => {
      request.error(error);
      await view.fixture.whenStable();
    },
  };
}

const rows = () => screen.queryAllByTestId('server-admin-report');

describe('ReportsListComponent', () => {
  afterEach(() => vi.restoreAllMocks());

  it('shows who was reported, where, why, by whom and when', async () => {
    const { messages, answer } = await renderList();
    vi.spyOn(TestBed.inject(DateTimeFormatService), 'relative').mockReturnValue(
      '2 hr. ago',
    );
    expect(screen.getByTestId('server-admin-reports-loading')).toBeVisible();

    await answer(messages.requests[0], [
      messageReport(12),
      messageReport(11, { senderId: null, roomName: null, reason: null }),
    ]);

    expect(
      screen.queryByTestId('server-admin-reports-loading'),
    ).not.toBeInTheDocument();
    const shown = (row: HTMLElement, ...parts: readonly string[]) =>
      parts.forEach((part) => expect(row).toHaveTextContent(part));
    shown(
      rows()[0],
      '@deals:one.example in Lounge',
      '2 hr. ago',
      '“keeps posting ads”',
      'Reported by @sam:one.example',
    );
    shown(rows()[1], 'Unknown sender in !room:one.example', 'No reason given');
  });

  it('leaves out a date the server does not give', async () => {
    const { messages, answer } = await renderList();
    const relative = vi.spyOn(
      TestBed.inject(DateTimeFormatService),
      'relative',
    );

    await answer(messages.requests[0], [
      messageReport(12, { receivedAt: null }),
    ]);

    expect(rows()[0]).toHaveTextContent(
      /@deals:one.example in Lounge\s*“keeps posting ads”/,
    );
    expect(relative).not.toHaveBeenCalled();
  });

  it('opens a report from anywhere in its row', async () => {
    const { messages, answer, openItem } = await renderList();
    await answer(messages.requests[0], [messageReport(12)]);

    const list = screen.getByRole('list');
    expect(within(list).getAllByRole('button')).toEqual(rows());
    screen.getByText('“keeps posting ads”').click();

    expect(openItem).toHaveBeenCalledExactlyOnceWith(
      'reports',
      'message',
      '12',
    );
  });

  it('keeps reported people under a tab of their own', async () => {
    const { people, answer, openItem, fixture } = await renderList();
    await answer(people.requests[0], [personReport(3)]);
    expect(rows()).toEqual([]);

    screen.getByRole('tab', { name: 'People' }).click();
    await fixture.whenStable();

    expect(rows()[0]).toHaveTextContent('@marek:one.example');
    expect(rows()[0]).toHaveTextContent('“insulting people”');
    rows()[0].click();
    expect(openItem).toHaveBeenCalledExactlyOnceWith('reports', 'person', '3');
  });

  it('loads more until the server has no more', async () => {
    const { messages, answer } = await renderList();
    await answer(messages.requests[0], [messageReport(12)], '1');

    screen.getByRole('button', { name: 'Load more' }).click();
    expect(messages.load).toHaveBeenLastCalledWith(ALICE, '1');
    await answer(messages.requests[1], [messageReport(11)]);

    expect(rows()).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
  });

  it('says that there are none, and that rooms are never listed', async () => {
    const { messages, answer } = await renderList();
    await answer(messages.requests[0], []);

    expect(screen.getByTestId('server-admin-reports-empty')).toHaveTextContent(
      'No reports',
    );
    expect(
      screen.getByText("Your server doesn't list reports about rooms."),
    ).toBeVisible();
  });

  it('loads more, and claims no lack of reports, once every loaded one is dismissed', async () => {
    const { messages, answer, fixture } = await renderList();
    await answer(messages.requests[0], [messageReport(12)], '1');

    fixture.debugElement.injector.get(ReportsStore).remove('message', 12);
    await fixture.whenStable();

    expect(screen.queryByTestId('server-admin-reports-empty')).toBeNull();
    expect(screen.getByTestId('server-admin-reports-loading')).toBeVisible();
    await answer(messages.requests[1], [messageReport(11)]);
    expect(rows()).toHaveLength(1);
  });

  it('says that the server offers no reports, without logging a fault', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { messages, fail } = await renderList();
    // A screen reader announces a change inside a region it already knows, not a new region.
    const region = screen.getByRole('status');
    expect(region).toHaveTextContent('Loading reports…');

    await fail(messages.requests[0], new ServerAdminError('unsupported'));

    expect(region).toBeVisible();
    expect(region).toHaveTextContent("This server doesn't offer reports.");
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(warn).not.toHaveBeenCalled();
  });

  it('says why the list could not load, and tries again', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { messages, fail, answer } = await renderList();

    await fail(
      messages.requests[0],
      Object.assign(new Error('https://one.example'), { name: 'TimeoutError' }),
    );
    expect(screen.getByRole('alert')).toHaveTextContent(
      'The request timed out. Try again.',
    );
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      '[trinity] Matrix request failed',
      { operation: 'load server reports', kind: 'timeout' },
    );

    screen.getByRole('button', { name: 'Try again' }).click();
    await answer(messages.requests[1], [messageReport(12)]);
    expect(rows()).toHaveLength(1);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('keeps the rows when more could not load', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { messages, fail, answer } = await renderList();
    await answer(messages.requests[0], [messageReport(12)], '1');
    screen.getByRole('button', { name: 'Load more' }).click();

    await fail(messages.requests[1], new Error('x'));

    expect(rows()).toHaveLength(1);
    expect(screen.getByRole('alert')).toHaveTextContent(
      "Couldn't load the reports.",
    );
    screen.getByRole('button', { name: 'Load more' }).click();
    expect(messages.load).toHaveBeenLastCalledWith(ALICE, '1');
  });

  describe('focus', () => {
    const press = (name: string) => {
      const button = screen.getByRole('button', { name });
      button.focus();
      button.click();
    };

    it('moves to the list and then its first row after Try again', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const { messages, fail, answer, fixture } = await renderList();
      await fail(messages.requests[0], new Error('x'));

      press('Try again');
      await fixture.whenStable();
      expect(screen.getByRole('tabpanel')).toHaveFocus();
      await answer(messages.requests[1], [
        messageReport(12),
        messageReport(11),
      ]);

      expect(rows()[0]).toHaveFocus();
    });

    it('moves to the first new row when the last page takes Load more away', async () => {
      const { messages, answer } = await renderList();
      await answer(messages.requests[0], [messageReport(12)], '1');

      press('Load more');
      await answer(messages.requests[1], [
        messageReport(11),
        messageReport(10),
      ]);

      expect(rows()[1]).toHaveFocus();
    });

    it('moves to the last row when the last page brought nothing new', async () => {
      const { messages, answer } = await renderList();
      await answer(messages.requests[0], [messageReport(12)], '1');

      press('Load more');
      await answer(messages.requests[1], [messageReport(12)]);

      expect(rows()[0]).toHaveFocus();
    });

    it('stays on Load more while there are more pages', async () => {
      const { messages, answer } = await renderList();
      await answer(messages.requests[0], [messageReport(12)], '1');

      press('Load more');
      await answer(messages.requests[1], [messageReport(11)], '2');

      expect(screen.getByRole('button', { name: 'Load more' })).toHaveFocus();
    });

    it('stays where the user moved it while the list was loading', async () => {
      const { messages, answer } = await renderList();
      await answer(messages.requests[0], [messageReport(12)], '1');
      press('Load more');

      const tab = screen.getByRole('tab', { name: 'Messages' });
      tab.focus();
      await answer(messages.requests[1], [messageReport(11)]);

      expect(tab).toHaveFocus();
    });
  });

  it('starts over for another account and drops the old answer', async () => {
    const { messages, people, accountId, answer, fixture } = await renderList();
    await answer(messages.requests[0], [messageReport(12)], '1');
    screen.getByRole('button', { name: 'Load more' }).click();

    accountId.set(BOB);
    await fixture.whenStable();

    expect(rows()).toEqual([]);
    expect(messages.requests[1].observed).toBe(false);
    expect(people.requests[0].observed).toBe(false);
    expect(messages.load).toHaveBeenLastCalledWith(BOB, null);
    expect(people.load).toHaveBeenLastCalledWith(BOB, null);
    await answer(messages.requests[2], [messageReport(7)]);
    expect(rows()).toHaveLength(1);
  });

  it('asks nothing for an account that is not known to be an admin', async () => {
    const { messages, people, access, fixture } = await renderList({
      [ALICE]: 'not-admin',
    });
    expect(messages.load).not.toHaveBeenCalled();
    expect(people.load).not.toHaveBeenCalled();

    access.set(new Map([[ALICE, 'admin']]));
    await fixture.whenStable();
    expect(messages.load).toHaveBeenCalledExactlyOnceWith(ALICE, null);

    access.set(new Map([[ALICE, 'not-admin']]));
    await fixture.whenStable();
    expect(messages.requests[0].observed).toBe(false);
    expect(messages.load).toHaveBeenCalledOnce();
  });
});
