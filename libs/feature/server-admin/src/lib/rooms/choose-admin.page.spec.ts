import { inspect } from 'node:util';
import { signal } from '@angular/core';
import { ActivatedRoute, convertToParamMap } from '@angular/router';
import {
  TrnAlertService,
  TrnToastService,
  type ConfirmOptions,
} from '@trinity/components/overlay';
import {
  ChangeNotConfirmedError,
  ChangeNotSentError,
  ServerAdminAccessService,
  ServerAdminError,
  ServerAdminRoomAdminsService,
  type MadeAdmin,
  type RoomAdmins,
  type ServerAdminAccess,
} from '@trinity/data-access/server-admin';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { fireEvent, render, screen } from '@trinity/testing';
import {
  ConnectionError,
  MatrixError,
  encodeRoomSegment,
} from '@trinity/util/matrix';
import { MockProvider } from 'ng-mocks';
import { NEVER, Observable, Subject, TimeoutError, of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ServerAdminNavigation } from '../server-admin-navigation';
import { ChooseAdminPage } from './choose-admin.page';
import { RoomAdminsStore } from './room-admins-store';
import {
  ANNA,
  LOUNGE,
  ME,
  PROJECT,
  PageHostComponent,
  TOM,
  VIK,
  idsOf,
  people,
  person,
  reading,
} from './room-admins.spec-harness';

const INES = person('@ines:one.example', 'Ines');
const NAMELESS = person('@noname:one.example');

/** The room before anybody is chosen. */
const choosable = (changes: Partial<RoomAdmins> = {}) =>
  reading({ candidates: [ANNA, INES, NAMELESS], ...changes });
const MADE: MadeAdmin = {
  outcome: 'made',
  admins: reading({ admins: [ANNA, TOM], candidates: [INES, NAMELESS] }),
};

const failing = (error: unknown): Observable<never> => throwError(() => error);
const refusal = (errcode: string, status: number) =>
  new MatrixError({ errcode, error: `no to ${ANNA.userId} (Anna)` }, status);

async function openChooser(answer: Observable<RoomAdmins> = of(choosable())) {
  const read = vi.fn(
    (_accountId: string, _roomId: string): Observable<RoomAdmins> => answer,
  );
  const makeAdmin = vi.fn((..._person: string[]): Observable<MadeAdmin> =>
    of(MADE),
  );
  const confirm$ = vi.fn((_options: ConfirmOptions): Observable<boolean> =>
    of(true),
  );
  const up = vi.fn();
  const showToast = vi.fn();
  const itemTitle = signal<string | null>(null);
  const { fixture } = await render(PageHostComponent, {
    inputs: { page: ChooseAdminPage },
    providers: [
      provideI18nTesting(['common', 'serverAdmin']),
      RoomAdminsStore,
      MockProvider(ActivatedRoute, {
        paramMap: of(convertToParamMap({ room: encodeRoomSegment(PROJECT) })),
      }),
      MockProvider(ServerAdminNavigation, {
        accountId: signal(ME),
        path: signal(`rooms/${encodeRoomSegment(PROJECT)}/admins/add`),
        itemTitle,
        up,
      }),
      MockProvider(ServerAdminAccessService, {
        access: signal(new Map<string, ServerAdminAccess>([[ME, 'admin']])),
      }),
      MockProvider(ServerAdminRoomAdminsService, { admins: read, makeAdmin }),
      MockProvider(TrnAlertService, { confirm$ }),
      MockProvider(TrnToastService, { show: showToast }),
    ],
  });
  const settle = () => fixture.whenStable();
  await settle();
  return {
    read,
    makeAdmin,
    confirm$,
    up,
    showToast,
    itemTitle,
    settle,
    store: fixture.debugElement.injector.get(RoomAdminsStore),
    choose: async (name: string) => {
      const row = rowOf(name);
      row!.focus();
      row!.click();
      await settle();
    },
    search: async (text: string) => {
      fireEvent.input(field()!, { target: { value: text } });
      await settle();
    },
    leave: async () => {
      fixture.componentInstance.isOpen.set(false);
      await settle();
    },
  };
}

const rows = () => screen.queryAllByTestId('server-admin-room-candidate');
const rowOf = (name: string) =>
  rows().find((row) => row.textContent.includes(name));
const rowTexts = () =>
  rows().map((row) => row.textContent.trim().replace(/\s+/g, ' '));
const field = () => screen.queryByRole('searchbox');
const status = () =>
  screen.getByTestId('server-admin-room-candidates-status').textContent.trim();
const errorText = () =>
  screen.queryByTestId('server-admin-room-choose-error')?.textContent.trim();

const UNCERTAIN =
  "It isn't certain whether they were made an admin, because your server didn't answer clearly.";
const SUSPENDED =
  "The admin in this room is suspended, so your server can't act for them. Lift the suspension, then try again.";
const FAILED = "Couldn't make them an admin.";

describe('ChooseAdminPage', () => {
  /** What was scrolled into view, and where focus was by then. */
  let scrolled: { text: string; focused: Element | null }[];

  beforeEach(() => {
    scrolled = [];
    // jsdom has none.
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push({
        text: this.textContent.trim(),
        focused: document.activeElement,
      });
    };
  });
  afterEach(() => {
    vi.restoreAllMocks();
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
  });

  describe('lists who can be made an admin', () => {
    it('with their name and ID, also when opened directly', async () => {
      const page = await openChooser();

      expect(page.read).toHaveBeenCalledExactlyOnceWith(ME, PROJECT);
      expect(page.itemTitle()).toBe('Choose an admin');
      expect(
        screen.getByText(
          "Members of Project X on one.example who aren't admins yet.",
        ),
      ).toBeVisible();
      expect(rowTexts()).toEqual([
        expect.stringMatching(/Anna ?@anna:one\.example$/),
        expect.stringMatching(/Ines ?@ines:one\.example$/),
        expect.stringMatching(/^\S+ ?@noname:one\.example$/),
      ]);
      expect(status()).toBe('3 people found');
    });

    it('narrowed by name or ID, without a request', async () => {
      const page = await openChooser();

      for (const text of ['aNNa', '@ANNA:']) {
        await page.search(text);
        expect(rows()).toHaveLength(1);
        expect(rowTexts()[0]).toContain(ANNA.userId);
        expect(status()).toBe('1 person found');
      }
      await page.search('nobody like this');

      expect(rows()).toHaveLength(0);
      expect(status()).toBe('Nobody found');
      expect(
        screen.getByTestId('server-admin-roomCandidates-empty'),
      ).toHaveTextContent('Nobody found');
      expect(page.read).toHaveBeenCalledOnce();
    });

    it('50 at a time', async () => {
      const page = await openChooser(
        of(choosable({ candidates: people(120, 'user') })),
      );
      expect(rows()).toHaveLength(50);
      expect(status()).toBe('Showing the first 50 people');

      screen.getByRole('button', { name: 'Load more' }).click();
      await page.settle();

      expect(rows()).toHaveLength(100);
      expect(page.read).toHaveBeenCalledOnce();
    });
  });

  it('says so when nobody is left to choose', async () => {
    await openChooser(of(choosable({ candidates: [] })));

    expect(
      screen.getByText(
        'Everyone from one.example who is in this room is already an admin.',
      ),
    ).toBeVisible();
    expect(field()).toBeNull();
    expect(rows()).toHaveLength(0);
    expect(screen.queryByText('Nobody found')).toBeNull();
  });

  it.each<[string, RoomAdmins['handover']]>([
    ['nobody can', { kind: 'nobody' }],
    ['only others elsewhere can', { kind: 'elsewhere', ask: VIK }],
  ])('shows only the note when %s make one', async (_case, handover) => {
    await openChooser(of(choosable({ handover })));

    expect(screen.getByTestId('server-admin-handover-note')).toBeVisible();
    expect(field()).toBeNull();
    expect(rows()).toHaveLength(0);
    expect(screen.queryByText(/^Members of/)).toBeNull();
  });

  it.each<[string, RoomAdmins['handover']]>([
    ['Nobody in the room can make someone an admin', { kind: 'nobody' }],
    [
      "Your server can't choose an admin for this room",
      { kind: 'elsewhere', ask: VIK },
    ],
  ])(
    "announces the note's title, %s, where it is all there is",
    async (title, handover) => {
      const answer$ = new Subject<RoomAdmins>();
      const page = await openChooser(answer$);
      const region = screen.getByTestId('server-admin-room-candidates-status');

      answer$.next(choosable({ handover }));
      await page.settle();

      // The same element as before the answer, or a screen reader says nothing.
      expect(screen.getByTestId('server-admin-room-candidates-status')).toBe(
        region,
      );
      expect(status()).toBe(title);
      expect(
        screen.getByTestId('server-admin-handover-note'),
      ).not.toHaveAttribute('role');
    },
  );

  it('shows no list while it loads', async () => {
    await openChooser(NEVER);

    expect(screen.getByText('Loading members…')).toBeVisible();
    expect(field()).toBeNull();
  });

  it('only says so when the server does not have the room', async () => {
    const page = await openChooser(failing(new ServerAdminError('not-found')));

    expect(screen.getByText("This room isn't on the server.")).toBeVisible();
    expect(field()).toBeNull();
    expect(page.itemTitle()).toBeNull();
  });

  it('says why nobody could be loaded, and tries again', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const page = await openChooser(failing(new Error('x')));
    expect(screen.getByRole('alert')).toHaveTextContent(
      "Couldn't load the room's admins.",
    );

    page.read.mockReturnValue(of(choosable()));
    screen.getByRole('button', { name: 'Try again' }).click();
    await page.settle();

    expect(rows()).toHaveLength(3);
  });

  describe('choosing somebody', () => {
    it('asks, makes them an admin and goes back once', async () => {
      const page = await openChooser();
      await page.search('anna');

      await page.choose('Anna');

      expect(page.confirm$.mock.calls[0][0]).toMatchObject({
        header: 'Make Anna an admin of Project X?',
        message: `They can then change the room, remove people and choose more admins. The room will show this as done by an admin who is already in it, such as Tom.\n\nYou can't undo this here. Admins can't remove each other.\n\nTheir user ID: ${ANNA.userId}`,
        confirmText: 'Make admin',
      });
      expect(page.makeAdmin).toHaveBeenCalledExactlyOnceWith(
        ME,
        PROJECT,
        ANNA.userId,
      );
      expect(page.up).toHaveBeenCalledOnce();
      expect(page.store.takeMade()).toBe('Anna');
      expect(idsOf(page.store.admins.items())).toEqual([
        ANNA.userId,
        TOM.userId,
      ]);
      expect(page.store.search()).toBe('');
      expect(errorText()).toBeUndefined();
    });

    it('gives the ID once for somebody without a name', async () => {
      const page = await openChooser();

      await page.choose(NAMELESS.userId);

      const { header, message } = page.confirm$.mock.calls[0][0];
      expect(header).toBe(`Make ${NAMELESS.userId} an admin of Project X?`);
      expect(message).toMatch(/Admins can't remove each other\.$/);
      expect(page.store.takeMade()).toBe(NAMELESS.userId);
    });

    it('sends nothing when declined', async () => {
      const page = await openChooser();
      page.confirm$.mockReturnValue(of(false));

      await page.choose('Anna');

      expect(page.makeAdmin).not.toHaveBeenCalled();
      expect(page.up).not.toHaveBeenCalled();
      expect(rows()[0]).not.toHaveAttribute('aria-disabled', 'true');
    });

    it('has to wait for the one before', async () => {
      const page = await openChooser();
      page.makeAdmin.mockReturnValue(NEVER);
      await page.choose('Anna');
      for (const row of rows()) {
        expect(row).toHaveAttribute('aria-disabled', 'true');
      }

      await page.choose('Ines');

      expect(page.confirm$).toHaveBeenCalledOnce();
      expect(page.makeAdmin).toHaveBeenCalledOnce();
    });

    it.each<
      [
        MadeAdmin['outcome'],
        Partial<RoomAdmins>,
        string,
        number,
        () => HTMLElement | undefined,
      ]
    >([
      [
        'not-in-room',
        { candidates: [INES] },
        "They aren't in this room any more. Nothing was changed.",
        1,
        () => rowOf('Ines'),
      ],
      [
        'nobody-left',
        { handover: { kind: 'nobody' } },
        'Nobody in this room can make someone an admin any more. Nothing was changed.',
        0,
        () => screen.getByTestId('server-admin-room-choose-page'),
      ],
      [
        'not-made',
        {},
        "Your server accepted this, but they still aren't an admin of the room.",
        3,
        () => rowOf('Anna'),
      ],
    ])(
      'stays and says why when the answer is %s',
      async (outcome, changes, text, left, focused) => {
        const page = await openChooser();
        page.makeAdmin.mockReturnValue(
          of({ outcome, admins: choosable(changes) }),
        );

        await page.choose('Anna');

        expect(errorText()).toBe(text);
        expect(screen.getByRole('alert')).toHaveTextContent(text);
        expect(rows()).toHaveLength(left);
        expect(focused()).toHaveFocus();
        expect(page.up).not.toHaveBeenCalled();
        expect(page.store.takeMade()).toBeNull();
        expect(page.read).toHaveBeenCalledOnce();
      },
    );

    it.each([
      ['a suspended admin', refusal('M_USER_SUSPENDED', 403), SUSPENDED],
      ['a refusal', refusal('M_UNKNOWN', 400), FAILED],
      ['a missing right', refusal('M_FORBIDDEN', 403), FAILED],
      [
        'a room it could not read first',
        new ChangeNotSentError(new Error(ANNA.userId)),
        FAILED,
      ],
    ])('stays and says why after %s', async (_case, error, text) => {
      const warn = vi
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      const page = await openChooser();
      page.makeAdmin.mockReturnValue(failing(error));

      await page.choose('Anna');

      expect(errorText()).toBe(text);
      expect(page.up).not.toHaveBeenCalled();
      expect(page.read).toHaveBeenCalledOnce();
      expect(warn).toHaveBeenCalledOnce();
      expect(inspect(warn.mock.calls, { depth: null })).not.toMatch(
        /anna|project/i,
      );
    });

    it.each([
      ['a lost connection', new ConnectionError(`lost ${ANNA.userId}`)],
      ['no answer in time', new TimeoutError()],
      ['a dropped request', new DOMException('aborted', 'AbortError')],
      ['a change it could not read back', new ChangeNotConfirmedError()],
    ])('is uncertain after %s, and reads again', async (_case, error) => {
      const warn = vi
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      const page = await openChooser();
      page.makeAdmin.mockReturnValue(failing(error));
      page.read.mockReturnValue(of(MADE.admins));

      await page.choose('Anna');

      expect(errorText()).toBe(UNCERTAIN);
      expect(page.read).toHaveBeenCalledTimes(2);
      expect(rows()).toHaveLength(2);
      expect(page.up).not.toHaveBeenCalled();
      expect(inspect(warn.mock.calls, { depth: null })).not.toMatch(
        /anna|project/i,
      );
    });

    describe('and failing, shows why even from far down the list', () => {
      const GONE = "They aren't in this room any more. Nothing was changed.";

      it('once focus has moved on from their row', async () => {
        const page = await openChooser();
        page.makeAdmin.mockReturnValue(
          of({
            outcome: 'not-in-room',
            admins: choosable({ candidates: [INES] }),
          }),
        );

        await page.choose('Anna');

        expect(scrolled).toEqual([{ text: GONE, focused: rowOf('Ines') }]);
      });

      it('again when the same happens a second time', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const page = await openChooser();
        page.makeAdmin.mockReturnValue(failing(refusal('M_UNKNOWN', 400)));
        await page.choose('Anna');
        const question$ = new Subject<boolean>();
        page.confirm$.mockReturnValue(question$);

        await page.choose('Anna');
        expect(errorText()).toBeUndefined();
        question$.next(true);
        question$.complete();
        await page.settle();

        expect(scrolled.map(({ text }) => text)).toEqual([FAILED, FAILED]);
      });

      it('again when reading the room again takes their row away', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const page = await openChooser();
        const reread$ = new Subject<RoomAdmins>();
        page.read.mockReturnValue(reread$);
        page.makeAdmin.mockReturnValue(failing(new TimeoutError()));
        await page.choose('Anna');
        expect(scrolled).toHaveLength(1);

        reread$.next(MADE.admins);
        await page.settle();

        expect(scrolled.at(-1)).toEqual({
          text: UNCERTAIN,
          focused: rowOf('Ines'),
        });
      });

      it('but not when more people are listed after it', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const page = await openChooser(
          of(choosable({ candidates: people(120, 'user') })),
        );
        page.makeAdmin.mockReturnValue(failing(refusal('M_UNKNOWN', 400)));
        await page.choose('Person 7');

        screen.getByRole('button', { name: 'Load more' }).click();
        await page.settle();

        expect(rows()).toHaveLength(100);
        expect(scrolled).toHaveLength(1);
      });
    });

    describe('and leaving before the answer', () => {
      async function leaveWhileRunning() {
        const page = await openChooser();
        await page.search('ann');
        const answer$ = new Subject<MadeAdmin>();
        page.makeAdmin.mockReturnValue(answer$);
        await page.choose('Anna');
        await page.leave();
        return { ...page, answer$ };
      }

      it('updates the list without a word and does not go back again', async () => {
        const page = await leaveWhileRunning();

        page.answer$.next(MADE);
        page.answer$.complete();
        await page.settle();

        expect(idsOf(page.store.admins.items())).toEqual([
          ANNA.userId,
          TOM.userId,
        ]);
        expect(page.up).not.toHaveBeenCalled();
        expect(page.showToast).not.toHaveBeenCalled();
        expect(page.store.takeMade()).toBeNull();
        expect(page.store.search()).toBe('');
      });

      it.each([
        ['typed since', (store: RoomAdminsStore) => store.search.set('ines')],
        [
          'typed for another room',
          (store: RoomAdminsStore) => {
            store.open({ accountId: ME, roomId: LOUNGE });
            store.search.set('ann');
          },
        ],
      ])('keeps a search %s', async (_case, typeSomething) => {
        const page = await leaveWhileRunning();
        typeSomething(page.store);
        const typed = page.store.search();

        page.answer$.next(MADE);
        page.answer$.complete();
        await page.settle();

        expect(page.store.search()).toBe(typed);
      });

      it('reads the room again when it is uncertain', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const page = await leaveWhileRunning();
        page.read.mockReturnValue(of(MADE.admins));

        page.answer$.error(new TimeoutError());
        await page.settle();

        expect(page.read).toHaveBeenCalledTimes(2);
        expect(page.read).toHaveBeenLastCalledWith(ME, PROJECT);
        expect(idsOf(page.store.admins.items())).toEqual([
          ANNA.userId,
          TOM.userId,
        ]);
        expect(page.showToast).toHaveBeenCalledExactlyOnceWith(
          `About Anna: ${UNCERTAIN}`,
          { variant: 'danger', duration: 0 },
        );
      });

      it('reads nothing when it is uncertain about a room that is not open any more', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const page = await leaveWhileRunning();
        page.store.open({ accountId: ME, roomId: LOUNGE });
        await page.settle();
        page.read.mockClear();

        page.answer$.error(new TimeoutError());
        await page.settle();

        expect(page.read).not.toHaveBeenCalled();
      });

      it('tells of a refusal in a toast that names them', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const page = await leaveWhileRunning();

        page.answer$.error(refusal('M_USER_SUSPENDED', 403));
        await page.settle();

        expect(page.showToast).toHaveBeenCalledExactlyOnceWith(
          `About Anna: ${FAILED} ${SUSPENDED}`,
          { variant: 'danger', duration: 0 },
        );
      });
    });
  });
});
