import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap } from '@angular/router';
import {
  WorkspaceNavigationService,
  type WorkspaceNavigationOutcome,
} from '@trinity/application/workspace';
import {
  TrnAlertService,
  TrnToastService,
  type ConfirmOptions,
} from '@trinity/components/overlay';
import {
  ServerAdminAccessService,
  ServerAdminError,
  ServerAdminReportsService,
  ServerAdminUsersService,
  type AdminPage,
  type AdminUser,
  type MessageReport,
  type PersonReport,
  type ReportKind,
  type ReportedContent,
  type ServerAdminAccess,
} from '@trinity/data-access/server-admin';
import { DateTimeFormatService } from '@trinity/platform-native';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { render, screen } from '@trinity/testing';
import { MatrixError, encodeRoomSegment } from '@trinity/util/matrix';
import { MockProvider } from 'ng-mocks';
import {
  BehaviorSubject,
  Subject,
  defer,
  of,
  throwError,
  type Observable,
} from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ServerAdminNavigation,
  type ItemIdentity,
} from '../server-admin-navigation';
import { LeftChanges } from '../shared/left-changes';
import { ReportPage } from './report.page';
import { ReportsStore } from './reports-store';

const ME = '@me:one.example';
const OTHER_ME = '@me:other.example';
const DEALS = '@deals:one.example';
const BOB = '@bob:one.example';

const MESSAGE_REPORT: MessageReport = {
  id: 12,
  receivedAt: 1_700_000_000_000,
  roomId: '!room:one.example',
  eventId: '$12',
  roomName: 'Lounge',
  senderId: DEALS,
  reporterId: '@sam:one.example',
  reason: 'keeps posting ads',
};
const BOBS_REPORT: MessageReport = {
  ...MESSAGE_REPORT,
  id: 13,
  eventId: '$13',
  senderId: BOB,
};
/** About the same person as MESSAGE_REPORT. */
const NEXT_REPORT: MessageReport = {
  ...MESSAGE_REPORT,
  id: 14,
  eventId: '$14',
};
const PERSON_REPORT: PersonReport = {
  id: 3,
  receivedAt: 1_700_000_000_000,
  userId: DEALS,
  reporterId: '@sam:one.example',
  reason: null,
};
const TEXT = {
  kind: 'text',
  text: 'Buy now',
  formatted: null,
  isEdit: false,
  outer: null,
} as const;
const FILE = {
  kind: 'media',
  name: 'cat.jpg',
  caption: null,
  formatted: null,
  isEdit: false,
  outer: null,
} as const;
const USER: AdminUser = {
  userId: DEALS,
  displayName: 'Crypto Deals',
  avatarMxc: 'mxc://one.example/deals',
  admin: false,
  locked: false,
  deactivated: false,
  suspended: false,
  createdAt: null,
  bridgeId: null,
  manageable: 'yes',
};

const failing = (error: unknown): Observable<never> => throwError(() => error);
const refused = failing(new MatrixError({ errcode: 'M_UNKNOWN' }, 400));
const uncertain = (change: string) =>
  `It isn't certain whether ${change}, because your server didn't answer clearly.`;
const notFound = failing(new ServerAdminError('not-found'));

async function openReport(
  options: {
    readonly kind?: ReportKind;
    readonly report?: Partial<MessageReport>;
    readonly personId?: string;
    readonly content?: ReportedContent;
    readonly messageId?: string;
    readonly joined?: boolean;
    readonly user?: Partial<AdminUser>;
    /** Answers the request for the reported account. */
    readonly account?: Observable<never>;
    /** Answers the request for the report in place of the parts above. */
    readonly answer?: Observable<never>;
    readonly listed?: Observable<AdminPage<MessageReport>>;
  } = {},
) {
  const kind = options.kind ?? 'message';
  const report = { ...MESSAGE_REPORT, ...options.report };
  const user = { ...USER, ...options.user };
  const messageReport = vi.fn(
    (_accountId: string, id: number) =>
      options.answer ??
      of({
        report:
          [BOBS_REPORT, NEXT_REPORT].find((other) => other.id === id) ?? report,
        messageId: options.messageId ?? report.eventId,
        content: options.content ?? TEXT,
        joined: options.joined ?? false,
      }),
  );
  const personReport = vi.fn(
    () =>
      options.answer ??
      of({ ...PERSON_REPORT, userId: options.personId ?? DEALS }),
  );
  const dismiss = vi.fn((): Observable<void> => of(undefined));
  const loadUser = vi.fn(
    (_accountId: string, userId: string): Observable<AdminUser> =>
      options.account ??
      of(
        userId === BOB
          ? { ...user, userId, displayName: 'Bob' }
          : { ...user, userId },
      ),
  );
  const setSuspended = vi.fn((): Observable<void> => of(undefined));
  const asked = vi.fn();
  const confirm$ = vi.fn((_options: ConfirmOptions) =>
    defer(() => {
      asked();
      return of(true);
    }),
  );
  const navigate = vi.fn((): Observable<WorkspaceNavigationOutcome> =>
    of({ kind: 'ready', change: 'committed' }),
  );
  const showToast = vi.fn();
  const up = vi.fn();
  const openItem = vi.fn();
  const itemTitle = signal<string | null>(null);
  const accountId = signal(ME);
  const itemIdentity = signal<ItemIdentity | null>(null);
  const params$ = new BehaviorSubject(
    convertToParamMap({ kind, id: kind === 'message' ? '12' : '3' }),
  );
  const view = await render(ReportPage, {
    providers: [
      provideI18nTesting(['common', 'serverAdmin']),
      ReportsStore,
      MockProvider(ActivatedRoute, { paramMap: params$ }),
      MockProvider(ServerAdminNavigation, {
        accountId,
        itemTitle,
        itemIdentity,
        up,
        openItem,
      }),
      MockProvider(ServerAdminAccessService, {
        access: signal(
          new Map<string, ServerAdminAccess>([
            [ME, 'admin'],
            [OTHER_ME, 'admin'],
          ]),
        ),
      }),
      MockProvider(ServerAdminReportsService, {
        messageReports: () =>
          options.listed ?? of({ items: [report], next: null }),
        personReports: () => of({ items: [PERSON_REPORT], next: null }),
        messageReport,
        personReport,
        dismiss,
      }),
      MockProvider(ServerAdminUsersService, { user: loadUser, setSuspended }),
      MockProvider(WorkspaceNavigationService, { navigate }),
      MockProvider(TrnAlertService, { confirm$ }),
      MockProvider(TrnToastService, { show: showToast }),
    ],
  });
  await view.fixture.whenStable();
  /** The router keeps the page when only the report in its address changes. */
  const moveTo = async (id: number) => {
    params$.next(convertToParamMap({ kind: 'message', id: `${id}` }));
    await view.fixture.whenStable();
  };
  return {
    ...view,
    messageReport,
    dismiss,
    loadUser,
    setSuspended,
    confirm$,
    asked,
    navigate,
    showToast,
    up,
    openItem,
    itemTitle,
    itemIdentity,
    store: view.fixture.debugElement.injector.get(ReportsStore),
    user,
    accountId,
    settle: () => view.fixture.whenStable(),
    moveTo,
    moveToBobsReport: () => moveTo(BOBS_REPORT.id),
  };
}

const content = () => screen.getByTestId('server-admin-report-content');
const editNote = () => screen.queryByTestId('server-admin-report-edit-note');
const formatted = () => screen.queryByTestId('server-admin-report-formatted');
const outer = () => screen.queryByTestId('server-admin-report-outer');
const suspended = () => screen.queryByRole('switch', { name: 'Suspended' });
const viewUserRow = () => screen.queryByTestId('server-admin-report-user');
const viewRoomRow = () => screen.queryByTestId('server-admin-report-room');
const dismissRow = () => screen.getByTestId('server-admin-report-dismiss');

describe('ReportPage', () => {
  afterEach(() => vi.restoreAllMocks());

  it('says who reported what, where and when', async () => {
    vi.spyOn(DateTimeFormatService.prototype, 'dateTime').mockReturnValue(
      '14 Nov 2023, 22:13',
    );
    await openReport();

    expect(screen.getByTestId('server-admin-report-summary')).toHaveTextContent(
      /^“keeps posting ads”\s*Reported by @sam:one.example\s*Lounge · 14 Nov 2023, 22:13$/,
    );
  });

  it('leaves out a date the server does not give', async () => {
    await openReport({ report: { receivedAt: null } });

    expect(screen.getByText('Lounge')).toBeVisible();
  });

  it('says that a reported person was reported without a reason', async () => {
    const page = await openReport({ kind: 'person' });

    expect(screen.getByTestId('server-admin-report-summary')).toHaveTextContent(
      /^No reason given\s*Reported by @sam:one.example/,
    );
    expect(
      screen.queryByTestId('server-admin-report-content'),
    ).not.toBeInTheDocument();
    expect(page.itemTitle()).toBe('Crypto Deals');
  });

  describe('the message', () => {
    it('opens in its room when the account is in it', async () => {
      const page = await openReport({ joined: true });

      const open = screen.getByRole('button', { name: 'Open message' });
      expect(screen.getAllByRole('button')).toEqual([
        open,
        viewUserRow(),
        viewRoomRow(),
        dismissRow(),
      ]);
      open.click();

      expect(page.navigate).toHaveBeenCalledExactlyOnceWith({
        kind: 'room',
        accountId: ME,
        roomId: '!room:one.example',
        eventId: '$12',
        origin: 'deep-link',
      });
    });

    it.each<[string, ReportedContent, string]>([
      ['a text', TEXT, 'Buy now'],
      ['a file', FILE, 'Photo or file: cat.jpg'],
      [
        'anything else',
        { kind: 'other', eventType: 'm.poll.start' },
        "This can't be shown here. Its type is m.poll.start.",
      ],
    ])(
      'shows what the server holds of %s beside the way into the room',
      async (_case, reported, text) => {
        await openReport({ joined: true, content: reported });

        expect(content()).toHaveTextContent(text);
        expect(
          screen.getByRole('button', { name: 'Open message' }),
        ).toBeVisible();
      },
    );

    it('says nothing of an encrypted one that can be opened', async () => {
      await openReport({ joined: true, content: { kind: 'encrypted' } });

      expect(screen.queryByTestId('server-admin-report-content')).toBeNull();
      expect(
        screen.getByRole('button', { name: 'Open message' }),
      ).toBeVisible();
    });

    it('opens as the message that the reported edit changes', async () => {
      const page = await openReport({ joined: true, messageId: '$edited' });

      screen.getByRole('button', { name: 'Open message' }).click();

      expect(page.navigate).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ eventId: '$edited' }),
      );
    });

    it('goes on opening once the page has made way for the room', async () => {
      const page = await openReport({ joined: true });
      const outcome$ = new Subject<WorkspaceNavigationOutcome>();
      page.navigate.mockReturnValue(outcome$);
      screen.getByRole('button', { name: 'Open message' }).click();

      page.fixture.destroy();
      expect(outcome$.observed).toBe(true);
      outcome$.next({
        kind: 'unavailable',
        reason: 'account-transition-failed',
      });

      expect(page.showToast).toHaveBeenCalledExactlyOnceWith(
        "Couldn't open the message.",
        { variant: 'danger' },
      );
    });

    it.each<[string, ReportedContent, string]>([
      ['a text', TEXT, 'Buy now'],
      ['a file', FILE, 'Photo or file: cat.jpg'],
      [
        'a file with a caption',
        { ...FILE, caption: '<b>Go away</b>' },
        'Photo or file: cat.jpg <b>Go away</b>',
      ],
      [
        'an encrypted message',
        { kind: 'encrypted' },
        'This message is encrypted. It can only be read from inside the room.',
      ],
      [
        'a deleted message',
        { kind: 'gone' },
        'This message is no longer on the server.',
      ],
      [
        'anything else',
        { kind: 'other', eventType: 'm.poll.start' },
        "This can't be shown here. Its type is m.poll.start.",
      ],
    ])('is shown as text when it is %s', async (_case, reported, text) => {
      await openReport({ content: reported });

      expect(content()).toHaveTextContent(text);
      expect(
        screen.queryByRole('button', { name: 'Open message' }),
      ).not.toBeInTheDocument();
    });

    it('cannot be opened once it is gone, even from inside the room', async () => {
      await openReport({ joined: true, content: { kind: 'gone' } });

      expect(content()).toHaveTextContent(
        'This message is no longer on the server.',
      );
      expect(
        screen.queryByRole('button', { name: 'Open message' }),
      ).not.toBeInTheDocument();
    });

    it('never becomes markup', async () => {
      const text = '<img src=x onerror=alert(1)>';
      await openReport({ content: { ...TEXT, text, formatted: text } });

      expect(content()).toHaveTextContent(text);
      expect(formatted()).toHaveTextContent(text);
      expect(content().querySelector('img')).toBeNull();
    });

    it.each<[string, ReportedContent]>([
      ['a text', { ...TEXT, formatted: 'Go away' }],
      ['a file', { ...FILE, caption: 'Buy now', formatted: 'Go away' }],
    ])(
      'shows how most apps show %s when that differs',
      async (_case, reported) => {
        await openReport({ content: reported });

        expect(content()).toHaveTextContent(
          /Buy now\s*How most apps show it\s*Go away$/,
        );
        expect(formatted()).toHaveTextContent(/^Go away$/);
      },
    );

    it.each<[string, ReportedContent]>([
      ['a text', { ...TEXT, isEdit: true, outer: '<b>Go away</b>' }],
      [
        'a file',
        { ...FILE, caption: 'Buy now', isEdit: true, outer: '<b>Go away</b>' },
      ],
    ])(
      'shows what apps without edits show of an edit to %s when that differs',
      async (_case, reported) => {
        await openReport({ content: reported });

        expect(content()).toHaveTextContent(
          /Buy now\s*How apps that don't support edits show it\s*<b>Go away<\/b>$/,
        );
        expect(outer()).toHaveAttribute('dir', 'auto');
      },
    );

    it('is shown as most apps show it when it has no plain text', async () => {
      await openReport({
        content: { ...TEXT, text: '', formatted: 'Go away' },
      });

      expect(content()).toHaveTextContent(/^How most apps show it\s*Go away$/);
    });

    it('is shown once when most apps show the same', async () => {
      await openReport();

      expect(content()).toHaveTextContent(/^Buy now$/);
      expect(formatted()).toBeNull();
      expect(outer()).toBeNull();
    });

    it.each<[string, ReportedContent]>([
      ['a text', TEXT],
      ['a file', FILE],
    ])('says that a later edit of %s is not shown', async (_case, reported) => {
      await openReport({ content: reported });

      expect(editNote()).toHaveTextContent(
        "If this message was edited, the change isn't shown here.",
      );
    });

    it.each<[string, ReportedContent]>([
      ['an edited text', { ...TEXT, isEdit: true }],
      ['an edited file', { ...FILE, isEdit: true }],
      ['an encrypted message', { kind: 'encrypted' }],
      ['a deleted message', { kind: 'gone' }],
      ['anything else', { kind: 'other', eventType: 'm.poll.start' }],
    ])('says nothing about edits under %s', async (_case, reported) => {
      await openReport({ content: reported });

      expect(content()).toBeVisible();
      expect(editNote()).toBeNull();
    });

    it('says so also when it can be opened', async () => {
      await openReport({ joined: true });

      expect(editNote()).toBeVisible();
    });

    it('takes the direction of each text from that text', async () => {
      await openReport({
        content: { ...FILE, caption: 'שלום', formatted: 'לך מפה' },
      });

      expect(screen.getByText('שלום')).toHaveAttribute('dir', 'auto');
      expect(formatted()).toHaveAttribute('dir', 'auto');
    });
  });

  describe('the heading', () => {
    it("is the reported person's name and picture", async () => {
      const page = await openReport();

      expect(page.loadUser).toHaveBeenCalledExactlyOnceWith(ME, DEALS);
      expect(page.itemTitle()).toBe('Crypto Deals');
      expect(page.itemIdentity()).toEqual({
        id: DEALS,
        avatarMxc: 'mxc://one.example/deals',
      });
    });

    it('is the ID of someone from another server, who is not looked up', async () => {
      const page = await openReport({
        report: { senderId: '@jax:other.example' },
      });

      expect(page.loadUser).not.toHaveBeenCalled();
      expect(page.itemTitle()).toBe('@jax:other.example');
      expect(
        screen.getByText('This person belongs to other.example.'),
      ).toBeVisible();
      expect(suspended()).toBeNull();
      expect(viewUserRow()).toBeNull();
    });

    it('is their ID when the account cannot be loaded, and the report stays', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const page = await openReport({ account: failing(new Error('x')) });

      expect(page.itemTitle()).toBe(DEALS);
      expect(suspended()).toBeNull();
      expect(screen.getByRole('alert')).toHaveTextContent(
        "Couldn't load this person's account.",
      );
      expect(content()).toBeVisible();
      expect(viewUserRow()).toBeVisible();
    });

    it('stays when the account cannot be read again after a suspension', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const page = await openReport();
      page.loadUser.mockReturnValueOnce(failing(new Error('x')));

      suspended()!.click();
      await page.settle();

      expect(page.itemTitle()).toBe('Crypto Deals');
      expect(page.itemIdentity()?.avatarMxc).toBe('mxc://one.example/deals');
      expect(suspended()).toBeChecked();
      expect(screen.getByRole('alert')).toHaveTextContent(
        "The change was made, but this page couldn't be refreshed.",
      );

      suspended()!.click();
      await page.settle();
      expect(page.setSuspended).toHaveBeenLastCalledWith(ME, DEALS, false);
      expect(screen.queryByRole('alert')).toBeNull();
    });
  });

  it('leads to the page of a user of this server', async () => {
    const page = await openReport();

    viewUserRow()!.click();

    expect(page.openItem).toHaveBeenCalledExactlyOnceWith(
      'users',
      encodeRoomSegment(DEALS),
    );
  });

  it.each([
    ['', {}],
    [' when its message is gone', { content: { kind: 'gone' } as const }],
    [
      ' when its sender is from elsewhere',
      { report: { senderId: '@jax:two.example' } },
    ],
  ])('leads to the room of a message%s', async (_case, options) => {
    const page = await openReport(options);

    screen.getByRole('button', { name: 'View room' }).click();

    expect(page.openItem).toHaveBeenCalledExactlyOnceWith(
      'rooms',
      encodeRoomSegment(MESSAGE_REPORT.roomId),
    );
  });

  it('leads to no room from a report about a person', async () => {
    await openReport({ kind: 'person' });

    expect(viewUserRow()).toBeVisible();
    expect(viewRoomRow()).toBeNull();
  });

  describe('Suspended', () => {
    it.each([
      ['another admin', { admin: true }, 'This person is a server admin.'],
      [
        "a bridge's account",
        { bridgeId: 'irc' },
        'A bridge manages this account.',
      ],
    ])('warns about %s before it asks', async (_case, user, warning) => {
      const page = await openReport({ user });

      suspended()!.click();
      await page.settle();

      expect(page.confirm$.mock.calls[0][0].message).toBe(
        `Their user ID: ${DEALS}\n\nThey can read messages but not send any.\n\n${warning}`,
      );
    });

    it('is on for a suspended user of this server', async () => {
      await openReport({ user: { suspended: true } });

      expect(suspended()).toBeChecked();
    });

    it.each([
      ['the acting account', { report: { senderId: ME } }],
      ['a deactivated person', { user: { deactivated: true } }],
      [
        'a server that does not say',
        { user: { suspended: null } as Partial<AdminUser> },
      ],
    ])('is not offered for %s', async (_case, options) => {
      await openReport(options);

      expect(suspended()).toBeNull();
      expect(dismissRow()).toBeVisible();
    });

    it('goes back when the answer is no', async () => {
      const page = await openReport();
      page.confirm$.mockReturnValue(of(false));

      suspended()!.click();
      await page.settle();

      expect(suspended()).not.toBeChecked();
      expect(page.setSuspended).not.toHaveBeenCalled();
    });

    it('asks, then reloads the user and leaves the report in place', async () => {
      const page = await openReport();
      page.loadUser.mockReturnValue(of({ ...page.user, suspended: true }));

      suspended()!.click();
      await page.settle();

      expect(page.confirm$.mock.calls[0][0].header).toBe(
        'Suspend Crypto Deals?',
      );
      expect(page.setSuspended).toHaveBeenCalledExactlyOnceWith(
        ME,
        DEALS,
        true,
      );
      expect(suspended()).toBeChecked();
      expect(page.messageReport).toHaveBeenCalledOnce();
      expect(page.dismiss).not.toHaveBeenCalled();
      expect(page.store.messages.items()).toHaveLength(1);
    });

    it('lifts a suspension', async () => {
      const page = await openReport({ user: { suspended: true } });

      suspended()!.click();
      await page.settle();

      expect(page.confirm$.mock.calls[0][0].header).toBe(
        'Lift the suspension of Crypto Deals?',
      );
      expect(page.setSuspended).toHaveBeenCalledExactlyOnceWith(
        ME,
        DEALS,
        false,
      );
    });

    it('sends one request, however often it is tapped', async () => {
      const page = await openReport();
      page.setSuspended.mockReturnValue(new Subject());

      suspended()!.click();
      await page.settle();
      suspended()!.click();
      dismissRow().click();
      await page.settle();

      expect(page.asked).toHaveBeenCalledOnce();
      expect(page.setSuspended).toHaveBeenCalledOnce();
      expect(page.dismiss).not.toHaveBeenCalled();
      expect(suspended()).toHaveAttribute('aria-disabled', 'true');
    });

    it.each([
      ['shows what the server says by then', false, true],
      ['stays as it was when the server cannot be asked', true, false],
    ])(
      'is uncertain after a lost answer, and %s',
      async (_case, isUnreachable, isSuspended) => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const page = await openReport();
        page.setSuspended.mockReturnValue(failing(new TypeError('x')));
        page.loadUser.mockReturnValue(
          isUnreachable
            ? failing(new TypeError('x'))
            : of({ ...page.user, suspended: true }),
        );

        suspended()!.click();
        await page.settle();

        expect(screen.getByRole('alert')).toHaveTextContent(
          uncertain('the suspension was changed'),
        );
        expect(suspended()!.getAttribute('aria-checked')).toBe(
          `${isSuspended}`,
        );
        expect(page.itemTitle()).toBe('Crypto Deals');
      },
    );

    it('says why it failed and changes nothing', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const page = await openReport();
      page.setSuspended.mockReturnValue(refused);

      suspended()!.click();
      await page.settle();

      expect(screen.getByRole('alert')).toHaveTextContent(
        "Couldn't change the suspension.",
      );
      expect(suspended()).not.toBeChecked();
    });
  });

  describe('Dismiss report', () => {
    it('asks, deletes the report and returns to the list without it', async () => {
      const page = await openReport();

      dismissRow().click();
      await page.settle();

      expect(page.confirm$).toHaveBeenCalledOnce();
      expect(page.dismiss).toHaveBeenCalledExactlyOnceWith(ME, 'message', 12);
      expect(page.store.messages.items()).toEqual([]);
      expect(page.up).toHaveBeenCalledOnce();
    });

    it('deletes nothing when the answer is no', async () => {
      const page = await openReport();
      page.confirm$.mockReturnValue(of(false));

      dismissRow().click();

      expect(page.dismiss).not.toHaveBeenCalled();
      expect(page.up).not.toHaveBeenCalled();
    });

    it('takes a report another admin dismissed first as done', async () => {
      const page = await openReport({ kind: 'person' });
      page.dismiss.mockReturnValue(notFound);

      dismissRow().click();
      await page.settle();

      expect(screen.queryByRole('alert')).toBeNull();
      expect(page.store.people.items()).toEqual([]);
      expect(page.up).toHaveBeenCalledOnce();
    });

    it('is uncertain after a lost answer, and keeps a report that is still there', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const page = await openReport();
      page.dismiss.mockReturnValue(failing(new TypeError('x')));
      const report$ = new Subject<never>();
      page.messageReport.mockReturnValueOnce(report$);

      dismissRow().click();
      await page.settle();
      expect(screen.getByRole('alert')).toHaveTextContent(
        uncertain('the report was dismissed'),
      );
      expect(page.itemTitle()).toBe('Crypto Deals');
      expect(suspended()).toBeVisible();

      report$.error(new TypeError('x'));
      await page.settle();
      expect(screen.getByRole('alert')).toHaveTextContent(
        uncertain('the report was dismissed'),
      );
      expect(content()).toBeVisible();
      expect(page.store.messages.items()).toHaveLength(1);
      expect(page.up).not.toHaveBeenCalled();
    });

    it('takes the report off the list when it is gone after a lost answer', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const page = await openReport();
      page.dismiss.mockReturnValue(failing(new TypeError('x')));
      page.messageReport.mockReturnValue(notFound);

      dismissRow().click();
      await page.settle();

      expect(
        screen.getByText('This report is no longer available.'),
      ).toBeVisible();
      expect(page.store.messages.items()).toEqual([]);
    });

    it('stays on the report when it failed', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const page = await openReport();
      page.dismiss.mockReturnValue(refused);

      dismissRow().click();
      await page.settle();

      expect(screen.getByRole('alert')).toHaveTextContent(
        "Couldn't dismiss the report.",
      );
      expect(page.store.messages.items()).toHaveLength(1);
      expect(page.up).not.toHaveBeenCalled();
    });
  });

  describe('moved to another report', () => {
    it("keeps that report's person when a suspension finishes", async () => {
      const page = await openReport();
      const suspension$ = new Subject<void>();
      page.setSuspended.mockReturnValueOnce(suspension$);
      suspended()!.click();

      await page.moveToBobsReport();
      suspension$.next();
      suspension$.complete();
      await page.settle();

      expect(page.itemTitle()).toBe('Bob');
      expect(page.itemIdentity()?.id).toBe(BOB);
      suspended()!.click();
      expect(page.setSuspended).toHaveBeenLastCalledWith(ME, BOB, true);
    });

    it('stays there when a dismissal finishes, which still leaves the list', async () => {
      const page = await openReport();
      const dismissal$ = new Subject<void>();
      page.dismiss.mockReturnValueOnce(dismissal$);
      dismissRow().click();

      await page.moveToBobsReport();
      dismissal$.next();
      dismissal$.complete();

      expect(page.up).not.toHaveBeenCalled();
      expect(page.store.messages.items()).toEqual([]);
    });

    it.each([
      ['suspend', () => suspended()!, "Couldn't change the suspension."],
      ['dismiss', dismissRow, "Couldn't dismiss the report."],
    ])('says whom it failed to %s for', async (_case, control, failure) => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const page = await openReport();
      const response$ = new Subject<void>();
      page.setSuspended.mockReturnValueOnce(response$);
      page.dismiss.mockReturnValueOnce(response$);
      control().click();

      await page.moveToBobsReport();
      refused.subscribe(response$);

      expect(page.showToast.mock.calls[0][0]).toBe(
        `About ${DEALS}: ${failure}`,
      );
    });

    it('leaves the error behind', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const page = await openReport();
      page.dismiss.mockReturnValue(refused);
      dismissRow().click();
      await page.settle();
      expect(screen.getByRole('alert')).toBeVisible();

      await page.moveToBobsReport();

      expect(screen.queryByRole('alert')).toBeNull();
    });

    it.each([
      ['suspend', () => suspended()!],
      ['dismiss', dismissRow],
    ])('withdraws the question to %s', async (_case, control) => {
      const page = await openReport();
      const answer$ = new Subject<boolean>();
      page.confirm$.mockReturnValue(answer$);
      control().click();
      const withdrawn = vi.fn();
      page.confirm$.mock.calls[0][0].closeWhen!.subscribe(withdrawn);

      await page.moveToBobsReport();
      expect(withdrawn).toHaveBeenCalledOnce();
      answer$.next(true);

      expect(page.setSuspended).not.toHaveBeenCalled();
      expect(page.dismiss).not.toHaveBeenCalled();
    });
  });

  describe('moved to another report about the same person during a suspension', () => {
    const startSuspension = async () => {
      const page = await openReport();
      const suspension$ = new Subject<void>();
      page.setSuspended.mockReturnValueOnce(suspension$);
      suspended()!.click();
      return { page, suspension$ };
    };
    const accept = (suspension$: Subject<void>) => {
      suspension$.next();
      suspension$.complete();
    };

    it('shows it once the server has accepted it', async () => {
      const { page, suspension$ } = await startSuspension();
      await page.moveTo(NEXT_REPORT.id);
      expect(suspended()).not.toBeChecked();

      page.loadUser.mockReturnValue(of({ ...page.user, suspended: true }));
      accept(suspension$);
      await page.settle();

      expect(suspended()).toBeChecked();
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('shows it when the person was being read before it was accepted', async () => {
      const { page, suspension$ } = await startSuspension();
      const before$ = new Subject<AdminUser>();
      const after$ = new Subject<AdminUser>();
      page.loadUser.mockReturnValueOnce(before$).mockReturnValueOnce(after$);
      await page.moveTo(NEXT_REPORT.id);

      accept(suspension$);
      after$.next({ ...page.user, suspended: true });
      before$.next({ ...page.user, suspended: false });
      await page.settle();

      expect(suspended()).toBeChecked();
    });

    it('shows a later change made there, whichever reading answers last', async () => {
      const { page, suspension$ } = await startSuspension();
      const accepted$ = new Subject<AdminUser>();
      await page.moveTo(NEXT_REPORT.id);
      page.loadUser.mockReturnValueOnce(accepted$);
      accept(suspension$);
      page.loadUser.mockReturnValue(of({ ...page.user, suspended: false }));
      suspended()!.click();
      await page.settle();

      accepted$.next({ ...page.user, suspended: true });
      await page.settle();

      expect(suspended()).not.toBeChecked();
    });

    it('shows it, and that it could not refresh, when the person cannot be read', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const { page, suspension$ } = await startSuspension();
      await page.moveTo(NEXT_REPORT.id);

      page.loadUser.mockReturnValue(failing(new Error('x')));
      accept(suspension$);
      await page.settle();

      expect(suspended()).toBeChecked();
      expect(screen.getByRole('alert')).toHaveTextContent(
        "The change was made, but this page couldn't be refreshed.",
      );
    });

    it('keeps it when an uncertain change cancels its reading and cannot read either', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const { page, suspension$ } = await startSuspension();
      await page.moveTo(NEXT_REPORT.id);
      page.loadUser.mockReturnValueOnce(new Subject());
      accept(suspension$);
      await page.settle();
      expect(suspended()).toBeChecked();

      page.loadUser.mockReturnValue(failing(new Error('x')));
      TestBed.inject(LeftChanges).made$.next({
        accountId: ME,
        id: DEALS,
        change: null,
      });
      await page.settle();

      expect(suspended()).toBeChecked();
      expect(screen.getByRole('alert')).toHaveTextContent(
        "The change was made, but this page couldn't be refreshed.",
      );
    });

    it.each([
      ["another server's", OTHER_ME, false],
      ['another admin of the same server', '@other:one.example', true],
    ])(
      'heeds the account that made it: %s',
      async (_case, accountId, isSuspended) => {
        const page = await openReport();
        page.loadUser.mockReturnValue(of({ ...page.user, suspended: true }));

        TestBed.inject(LeftChanges).made$.next({
          accountId,
          id: DEALS,
          change: { user: { suspended: true } },
        });
        await page.settle();

        expect(suspended()!.getAttribute('aria-checked')).toBe(
          `${isSuspended}`,
        );
      },
    );

    it('reads the person again after a lost answer too', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const { page, suspension$ } = await startSuspension();
      await page.moveTo(NEXT_REPORT.id);

      page.loadUser.mockReturnValue(of({ ...page.user, suspended: true }));
      suspension$.error(new TypeError('x'));
      await page.settle();

      expect(suspended()).toBeChecked();
      expect(page.showToast.mock.calls[0][0]).toBe(
        `About ${DEALS}: ${uncertain('the suspension was changed')}`,
      );
    });
  });

  describe('left for another report and returned to before the answer', () => {
    it('shows a suspension once the server has accepted it', async () => {
      const page = await openReport();
      const suspension$ = new Subject<void>();
      page.setSuspended.mockReturnValueOnce(suspension$);
      suspended()!.click();
      await page.moveToBobsReport();
      await page.moveTo(MESSAGE_REPORT.id);
      expect(suspended()).not.toBeChecked();
      expect(suspended()).not.toHaveAttribute('aria-disabled', 'true');

      page.loadUser.mockReturnValue(of({ ...page.user, suspended: true }));
      suspension$.next();
      suspension$.complete();
      await page.settle();

      expect(suspended()).toBeChecked();
      expect(page.itemTitle()).toBe('Crypto Deals');
    });

    it('keeps showing a dismissed report, which dismissing again closes', async () => {
      const page = await openReport();
      const dismissal$ = new Subject<void>();
      page.dismiss.mockReturnValueOnce(dismissal$);
      dismissRow().click();
      await page.moveToBobsReport();
      await page.moveTo(MESSAGE_REPORT.id);

      dismissal$.next();
      dismissal$.complete();
      await page.settle();
      expect(page.store.messages.items()).toEqual([]);
      expect(content()).toBeVisible();
      expect(page.up).not.toHaveBeenCalled();
      expect(page.showToast).not.toHaveBeenCalled();

      page.dismiss.mockReturnValue(notFound);
      dismissRow().click();
      await page.settle();
      expect(page.up).toHaveBeenCalledOnce();
    });
  });

  describe('keeps focus on the page', () => {
    const focusAndChoose = async (
      page: Awaited<ReturnType<typeof openReport>>,
      control: HTMLElement,
    ) => {
      document.body.append(page.fixture.nativeElement);
      control.focus();
      control.click();
      await page.settle();
      expect(control.isConnected).toBe(false);
      expect(screen.getByTestId('server-admin-report-page')).toHaveFocus();
    };

    it('when another try finds the report gone', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const page = await openReport({ answer: failing(new Error('x')) });
      page.messageReport.mockReturnValue(notFound);
      await focusAndChoose(
        page,
        screen.getByRole('button', { name: 'Try again' }),
      );
    });

    it('when the person turns out to be deactivated after a suspension', async () => {
      const page = await openReport();
      page.loadUser.mockReturnValue(of({ ...page.user, deactivated: true }));
      await focusAndChoose(page, suspended()!);
    });
  });

  it('takes a dismissed report off the list after the page was left for it', async () => {
    const page = await openReport();
    const dismissal$ = new Subject<void>();
    page.dismiss.mockReturnValue(dismissal$);
    dismissRow().click();

    page.fixture.destroy();
    dismissal$.next();
    dismissal$.complete();

    expect(page.store.messages.items()).toEqual([]);
    expect(page.up).not.toHaveBeenCalled();
  });

  it("leaves another account's list alone when a dismissal finishes", async () => {
    const page = await openReport();
    const dismissal$ = new Subject<void>();
    page.dismiss.mockReturnValue(dismissal$);
    dismissRow().click();

    page.accountId.set(OTHER_ME);
    await page.settle();
    dismissal$.next();
    dismissal$.complete();

    expect(page.store.messages.items()).toHaveLength(1);
  });

  describe('a report the server does not return', () => {
    it('is said to be gone, whatever the cause, and leaves the list', async () => {
      const warn = vi.spyOn(console, 'warn');
      const page = await openReport({ answer: notFound });

      expect(
        screen.getByText('This report is no longer available.'),
      ).toBeVisible();
      expect(screen.queryByRole('button')).toBeNull();
      expect(page.store.messages.items()).toEqual([]);
      expect(warn).not.toHaveBeenCalled();
    });

    it('is not said to be dismissed when it was opened by a link and only its message is gone', async () => {
      const page = await openReport({
        answer: notFound,
        // The first page of the list, which does not reach back to the report.
        listed: of({ items: [NEXT_REPORT], next: '50' }),
      });

      expect(
        screen.getByText('This report is no longer available.'),
      ).toBeVisible();
      expect(page.store.messages.items()).toEqual([NEXT_REPORT]);
    });

    it('is shown from the list when only its message is gone', async () => {
      const page = await openReport({
        answer: notFound,
        report: { senderId: null },
      });

      expect(content()).toHaveTextContent(
        'This message is no longer on the server.',
      );
      expect(
        screen.getByTestId('server-admin-report-summary'),
      ).toHaveTextContent('“keeps posting ads”');
      expect(page.itemTitle()).toBe('Unknown sender');
      expect(page.itemIdentity()).toBeNull();
      expect(page.store.messages.items()).toHaveLength(1);

      dismissRow().click();
      await page.settle();
      expect(page.dismiss).toHaveBeenCalledExactlyOnceWith(ME, 'message', 12);
      expect(page.store.messages.items()).toEqual([]);
    });

    it('waits for the list, which may still hold it', async () => {
      const listed = new Subject<AdminPage<MessageReport>>();
      const page = await openReport({ answer: notFound, listed });
      expect(screen.getByTestId('server-admin-report-loading')).toBeVisible();

      listed.next({
        items: [{ ...MESSAGE_REPORT, senderId: null }],
        next: null,
      });
      await page.settle();

      expect(content()).toBeVisible();
    });
  });

  it('says why the report could not load, and tries again', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const page = await openReport({ answer: failing(new Error('x')) });

    expect(screen.getByRole('alert')).toHaveTextContent(
      "Couldn't load the report.",
    );
    expect(page.itemTitle()).toBeNull();
    expect(page.store.messages.items()).toHaveLength(1);

    screen.getByRole('button', { name: 'Try again' }).click();
    expect(page.messageReport).toHaveBeenCalledTimes(2);
  });
});
