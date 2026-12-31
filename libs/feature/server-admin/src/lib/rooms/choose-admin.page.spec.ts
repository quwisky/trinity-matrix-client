import { inspect } from 'node:util';
import { Component, signal } from '@angular/core';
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
  type RoomPerson,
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
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ServerAdminNavigation } from '../server-admin-navigation';
import { ChooseAdminPage } from './choose-admin.page';
import { RoomAdminsStore } from './room-admins-store';

const ME = '@me:one.example';
const ROOM = '!project:one.example';
const ANNA = '@anna:one.example';

const person = (
  userId: string,
  displayName: string | null = null,
): RoomPerson => ({
  userId,
  displayName,
  avatarMxc: null,
  isInRoom: true,
  isLocal: userId.endsWith(':one.example'),
});
const TOM = person('@tom:one.example', 'Tom');
const INES = person('@ines:one.example', 'Ines');
const NAMELESS = person('@noname:one.example');
const VIK = person('@vik:other.example', 'Vik');

const reading = (changes: Partial<RoomAdmins> = {}): RoomAdmins => ({
  roomId: ROOM,
  name: 'Project X',
  alias: null,
  admins: [TOM],
  candidates: [person(ANNA, 'Anna'), INES, NAMELESS],
  handover: { kind: 'possible', by: TOM },
  ...changes,
});
const MADE: MadeAdmin = {
  outcome: 'made',
  admins: reading({
    admins: [person(ANNA, 'Anna'), TOM],
    candidates: [INES, NAMELESS],
  }),
};

const failing = (error: unknown): Observable<never> => throwError(() => error);
const refusal = (errcode: string, status: number) =>
  new MatrixError({ errcode, error: `no to ${ANNA} (Anna)` }, status);

/** The store outlives the page, as in the area. */
@Component({
  template: `@if (isOpen()) {
    <trn-server-admin-choose-admin />
  }`,
  imports: [ChooseAdminPage],
})
class HostComponent {
  readonly isOpen = signal(true);
}

async function openChooser(answer: Observable<RoomAdmins> = of(reading())) {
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
  const { fixture } = await render(HostComponent, {
    providers: [
      provideI18nTesting(['common', 'serverAdmin']),
      RoomAdminsStore,
      MockProvider(ActivatedRoute, {
        paramMap: of(convertToParamMap({ room: encodeRoomSegment(ROOM) })),
      }),
      MockProvider(ServerAdminNavigation, {
        accountId: signal(ME),
        path: signal(`rooms/${encodeRoomSegment(ROOM)}/admins/add`),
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
      const row = rows().find((button) => button.textContent.includes(name));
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
const rowTexts = () =>
  rows().map((row) => row.textContent.trim().replace(/\s+/g, ' '));
const field = () => screen.queryByRole('searchbox');
const status = () =>
  screen.getByTestId('server-admin-room-candidates-status').textContent.trim();
const errorText = () =>
  screen.queryByTestId('server-admin-room-choose-error')?.textContent.trim();
const idsOf = (items: readonly RoomPerson[]) =>
  items.map(({ userId }) => userId);

const UNCERTAIN =
  "It isn't certain whether they were made an admin, because your server didn't answer clearly.";
const SUSPENDED =
  "The admin in this room is suspended, so your server can't act for them. Lift the suspension, then try again.";
const FAILED = "Couldn't make them an admin.";

describe('ChooseAdminPage', () => {
  afterEach(() => vi.restoreAllMocks());

  describe('lists who can be made an admin', () => {
    it('with their name and ID, also when opened directly', async () => {
      const page = await openChooser();

      expect(page.read).toHaveBeenCalledExactlyOnceWith(ME, ROOM);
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
        expect(rowTexts()[0]).toContain(ANNA);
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
      const candidates = Array.from({ length: 120 }, (_, i) =>
        person(`@user${i}:one.example`, `Person ${i}`),
      );
      const page = await openChooser(of(reading({ candidates })));
      expect(rows()).toHaveLength(50);
      expect(status()).toBe('Showing the first 50 people');

      screen.getByRole('button', { name: 'Load more' }).click();
      await page.settle();

      expect(rows()).toHaveLength(100);
      expect(page.read).toHaveBeenCalledOnce();
    });
  });

  it('says so when nobody is left to choose', async () => {
    await openChooser(of(reading({ candidates: [] })));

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
    await openChooser(of(reading({ handover })));

    expect(screen.getByTestId('server-admin-handover-note')).toBeVisible();
    expect(field()).toBeNull();
    expect(rows()).toHaveLength(0);
    expect(status()).toBe('');
    expect(screen.queryByText(/^Members of/)).toBeNull();
  });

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

    page.read.mockReturnValue(of(reading()));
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
        message: `They can then change the room, remove people and choose more admins. The room will show this as done by an admin who is already in it, such as Tom.\n\nYou can't undo this here. Admins can't remove each other.\n\nTheir user ID: ${ANNA}`,
        confirmText: 'Make admin',
      });
      expect(page.makeAdmin).toHaveBeenCalledExactlyOnceWith(ME, ROOM, ANNA);
      expect(page.up).toHaveBeenCalledOnce();
      expect(page.store.takeMade()).toBe('Anna');
      expect(idsOf(page.store.admins.items())).toEqual([ANNA, TOM.userId]);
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

    it.each<[MadeAdmin['outcome'], Partial<RoomAdmins>, string, number]>([
      [
        'not-in-room',
        { candidates: [INES] },
        "They aren't in this room any more. Nothing was changed.",
        1,
      ],
      [
        'nobody-left',
        { handover: { kind: 'nobody' } },
        'Nobody in this room can make someone an admin any more. Nothing was changed.',
        0,
      ],
      [
        'not-made',
        {},
        "Your server accepted this, but they still aren't an admin of the room.",
        3,
      ],
    ])(
      'stays and says why when the answer is %s',
      async (outcome, changes, text, left) => {
        const page = await openChooser();
        page.makeAdmin.mockReturnValue(
          of({ outcome, admins: reading(changes) }),
        );

        await page.choose('Anna');

        expect(errorText()).toBe(text);
        expect(screen.getByRole('alert')).toHaveTextContent(text);
        expect(rows()).toHaveLength(left);
        expect(document.body).not.toHaveFocus();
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
        new ChangeNotSentError(new Error(ANNA)),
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
      ['a lost connection', new ConnectionError(`lost ${ANNA}`)],
      ['no answer in time', new TimeoutError()],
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

    describe('and leaving before the answer', () => {
      async function leaveWhileRunning() {
        const page = await openChooser();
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

        expect(idsOf(page.store.admins.items())).toEqual([ANNA, TOM.userId]);
        expect(page.up).not.toHaveBeenCalled();
        expect(page.showToast).not.toHaveBeenCalled();
        expect(page.store.takeMade()).toBeNull();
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
