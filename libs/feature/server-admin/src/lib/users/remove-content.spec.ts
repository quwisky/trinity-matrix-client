import { signal } from '@angular/core';
import { ActivatedRoute, convertToParamMap } from '@angular/router';
import {
  TrnAlertService,
  TrnSurfaceService,
  TrnToastService,
} from '@trinity/components/overlay';
import {
  ChangeNotSentError,
  ServerAdminAccessService,
  ServerAdminError,
  ServerAdminOfferService,
  ServerAdminRoomAdminsService,
  ServerAdminRoomsService,
  ServerAdminUserContentService,
  ServerAdminUsersService,
  type AdminUser,
  type KnownRemoval,
  type MessageRemoval,
  type ServerAdminAccess,
} from '@trinity/data-access/server-admin';
import { DateTimeFormatService } from '@trinity/platform-native';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { render, screen } from '@trinity/testing';
import {
  ConnectionError,
  MatrixError,
  encodeRoomSegment,
} from '@trinity/util/matrix';
import { MockProvider } from 'ng-mocks';
import {
  BehaviorSubject,
  NEVER,
  Subject,
  concat,
  of,
  throwError,
  type Observable,
} from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ServerAdminNavigation,
  type ItemIdentity,
} from '../server-admin-navigation';
import { RoomAdminsStore } from '../rooms/room-admins-store';
import { RoomMembersStore } from '../rooms/room-members-store';
import {
  RemoveContentDialogComponent,
  type RemoveContentChoice,
} from './remove-content-dialog.component';
import { UserRoomsStore } from './user-rooms-store';
import { UserPage } from './user.page';
import { UsersStore } from './users-store';

const ME = '@me:one.example';
const OTHER_ME = '@other:one.example';
const DEALS = '@deals:one.example';
const BOB = '@bob:one.example';
const BOTH: RemoveContentChoice = { messages: true, files: true };
const MESSAGES: RemoveContentChoice = { messages: true, files: false };
const FILES: RemoveContentChoice = { messages: false, files: true };

const USER: AdminUser = {
  userId: DEALS,
  displayName: 'Crypto Deals',
  avatarMxc: null,
  admin: false,
  locked: false,
  deactivated: false,
  suspended: false,
  createdAt: 1_000,
  bridgeId: null,
  manageable: 'yes',
};

const running = (id: string): Observable<KnownRemoval> =>
  of({ kind: 'running', id });
const ended = (
  endedAt: number,
  result: MessageRemoval,
): Observable<KnownRemoval> => of({ kind: 'ended', endedAt, result });
const failing = (error: unknown): Observable<never> => throwError(() => error);
const refusal = (errcode: string, status: number) =>
  new MatrixError({ errcode, error: `${DEALS} no` }, status);
const ALREADY_RUNNING = refusal('M_UNKNOWN', 400);
const UNSUPPORTED = new ServerAdminError('unsupported');

async function openUser(
  options: {
    readonly userId?: string;
    readonly user?: Partial<AdminUser>;
    /** What the server says about the latest removal. */
    readonly known?: Observable<KnownRemoval | null>;
  } = {},
) {
  const shown = { ...USER, userId: options.userId ?? DEALS, ...options.user };
  const loadUser = vi.fn(
    (_accountId: string, userId: string): Observable<AdminUser> =>
      of(userId === BOB ? { ...USER, userId, displayName: 'Bob' } : shown),
  );
  const setSuspended = vi.fn((): Observable<void> => of(undefined));

  const removal$ = new Subject<MessageRemoval>();
  const content = {
    startMessageRemoval: vi.fn((): Observable<string | null> => of('r1')),
    latestMessageRemoval: vi.fn(
      (_accountId: string, userId: string): Observable<KnownRemoval | null> =>
        userId === BOB ? of(null) : (options.known ?? of(null)),
    ),
    followMessageRemoval: vi.fn((): Observable<MessageRemoval> =>
      concat(of<MessageRemoval>({ kind: 'running' }), removal$),
    ),
    fileCount: vi.fn((): Observable<number> => of(12)),
    deleteFiles: vi.fn((): Observable<number> => of(0)),
  };

  let answer$ = new Subject<RemoveContentChoice | undefined>();
  const closeDialog = vi.fn();
  const openDialog = vi.fn((..._dialog: unknown[]) => {
    answer$ = new Subject();
    return { closed: answer$, close: closeDialog };
  });
  const showToast = vi.fn();
  const accountId = signal(ME);
  const itemTitle = signal<string | null>(null);
  const address = (userId: string) =>
    convertToParamMap({ user: encodeRoomSegment(userId) });
  const params$ = new BehaviorSubject(address(shown.userId));
  const view = await render(UserPage, {
    providers: [
      provideI18nTesting(['common', 'serverAdmin']),
      UsersStore,
      RoomMembersStore,
      RoomAdminsStore,
      UserRoomsStore,
      MockProvider(ActivatedRoute, { paramMap: params$ }),
      MockProvider(ServerAdminNavigation, {
        accountId,
        path: signal('users'),
        returnedFrom: signal(null),
        itemTitle,
        itemIdentity: signal<ItemIdentity | null>(null),
      }),
      MockProvider(ServerAdminAccessService, {
        access: signal(
          new Map<string, ServerAdminAccess>([
            [ME, 'admin'],
            [OTHER_ME, 'admin'],
          ]),
        ),
      }),
      MockProvider(ServerAdminOfferService, {
        offerOf: () => ({
          accounts: 'available',
          passwords: true,
          by: 'homeserver',
        }),
      }),
      MockProvider(ServerAdminUsersService, {
        users: () => of({ items: [], next: null }),
        user: loadUser,
        devices: () => of([]),
        joinedRooms: () => of([]),
        setSuspended,
      }),
      MockProvider(ServerAdminUserContentService, content),
      MockProvider(ServerAdminRoomAdminsService),
      MockProvider(ServerAdminRoomsService, { room: () => NEVER }),
      MockProvider(TrnAlertService, { confirm$: () => of(true) }),
      MockProvider(TrnSurfaceService, { open: openDialog as never }),
      MockProvider(TrnToastService, { show: showToast }),
    ],
  });
  const settle = () => view.fixture.whenStable();
  await settle();
  const choose = async (control: HTMLElement) => {
    control.click();
    await settle();
  };
  const answerDialog = async (choice?: RemoveContentChoice) => {
    answer$.next(choice);
    answer$.complete();
    await settle();
  };
  return {
    ...view,
    ...content,
    removal$,
    loadUser,
    setSuspended,
    openDialog,
    closeDialog,
    showToast,
    itemTitle,
    accountId,
    settle,
    choose,
    answerDialog,
    remove: async (choice: RemoveContentChoice) => {
      await choose(removeRow()!);
      await answerDialog(choice);
    },
    report: async (removal: MessageRemoval) => {
      removal$.next(removal);
      await settle();
    },
    /** The router keeps the page when only the user in its address changes. */
    moveTo: async (userId: string) => {
      params$.next(address(userId));
      await settle();
    },
  };
}

const removeRow = () =>
  screen.queryByRole('button', { name: 'Remove messages and files' });
const suspended = () => screen.getByRole('switch', { name: 'Suspended' });
const textOf = (element: Element) =>
  element.textContent?.trim().replace(/\s+/g, ' ');
const statusText = () =>
  [...screen.getByTestId('server-admin-removal-status').children]
    .map((line) => textOf(line))
    .join(' ');
const alertTexts = () => screen.queryAllByRole('alert').map(textOf);

const MESSAGES_RUNNING =
  'Removing their messages. This can take a while and carries on if you leave this page. When you come back, the page says how it went if your server still knows.';
const MESSAGES_DONE =
  'Their messages were removed from the rooms your server lists for them.';
const MESSAGES_UNCERTAIN =
  "It isn't certain whether the removal of their messages started, because your server didn't answer clearly. Open this page again in a few minutes. If it shows no new removal, remove them again to be sure.";
const MESSAGES_LEFT =
  "3 messages or room joins couldn't be removed. Some servers can't remove them from rooms the person has left, or while the person is suspended.";
const MESSAGES_FAILED =
  "Couldn't remove their messages. Some may be gone already.";
const NO_ROOMS =
  'Your server knows no rooms of theirs, so no messages were removed.';
const FAILED = "Couldn't remove their messages. Nothing was removed.";
const FILES_RUNNING =
  'Deleting their files. Keep Trinity Chat open until this is done.';
const FILES_DONE = 'Their files were deleted.';
const FILES_FAILED =
  'Some of their files may not have been deleted. Choose “Remove messages and files” again to see how many are left.';
const FILES_UNSUPPORTED = "This server can't delete a person's files.";

describe('Remove messages and files', () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const prototype = DateTimeFormatService.prototype;
    vi.spyOn(prototype, 'dateOnly').mockImplementation((ts) => `day ${ts}`);
    vi.spyOn(prototype, 'dateTime').mockImplementation((ts) => `time ${ts}`);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const logged = () => JSON.stringify(warn.mock.calls);

  describe('the row', () => {
    it('is red, between Reset password and Deactivate account', async () => {
      await openUser();

      expect(screen.getAllByRole('button').map(textOf)).toEqual([
        'Reset password',
        'Remove messages and files',
        'Deactivate account',
      ]);
      expect(removeRow()).toHaveAttribute('data-trn-variant', 'danger');
    });

    it('is red and last for a deactivated user too, under Account', async () => {
      const page = await openUser({ user: { deactivated: true } });

      expect(screen.getByRole('region', { name: 'Account' })).toContainElement(
        removeRow(),
      );
      expect(screen.getAllByRole('button').map(textOf)).toEqual([
        'Reactivate account',
        'Remove messages and files',
      ]);
      expect(removeRow()).toHaveAttribute('data-trn-variant', 'danger');

      await page.remove(BOTH);
      expect(page.startMessageRemoval).toHaveBeenCalledOnce();
    });

    it("is not on the admin's own page, which looks for no removal either", async () => {
      const page = await openUser({ userId: ME, known: running('r1') });

      expect(removeRow()).toBeNull();
      expect(page.latestMessageRemoval).not.toHaveBeenCalled();
      expect(statusText()).toBe('');
    });

    it('waits while another action runs', async () => {
      const page = await openUser();
      page.setSuspended.mockReturnValue(NEVER);

      await page.choose(suspended());

      expect(removeRow()).toHaveAttribute('aria-disabled', 'true');
    });

    it('waits while files are deleted, like the other actions', async () => {
      const page = await openUser();
      page.deleteFiles.mockReturnValue(NEVER);

      await page.remove(FILES);

      expect(removeRow()).toHaveAttribute('aria-disabled', 'true');
      expect(suspended()).toHaveAttribute('aria-disabled', 'true');
    });

    it('waits while messages are removed, unlike the other actions', async () => {
      const page = await openUser();

      await page.remove(MESSAGES);
      expect(removeRow()).toHaveAttribute('aria-disabled', 'true');
      expect(suspended()).not.toHaveAttribute('aria-disabled');

      await page.report({ kind: 'done', notRemoved: 0 });
      expect(removeRow()).not.toHaveAttribute('aria-disabled');
    });
  });

  describe('the question', () => {
    const dialogInputs = (page: Awaited<ReturnType<typeof openUser>>) =>
      (page.openDialog.mock.calls[0][1] as { inputs: object }).inputs;

    it('is about this user, with how many files they have', async () => {
      const page = await openUser();

      await page.choose(removeRow()!);

      expect(page.fileCount).toHaveBeenCalledExactlyOnceWith(ME, DEALS);
      expect(page.openDialog.mock.calls[0][0]).toBe(
        RemoveContentDialogComponent,
      );
      expect(dialogInputs(page)).toMatchObject({
        user: { userId: DEALS },
        fileCount: 12,
        question: { header: 'Remove what Crypto Deals posted?' },
      });
    });

    it('sends nothing when it is cancelled, and keeps the last results', async () => {
      const page = await openUser();
      await page.remove(FILES);
      page.deleteFiles.mockClear();

      await page.choose(removeRow()!);
      await page.answerDialog(undefined);

      expect(page.startMessageRemoval).not.toHaveBeenCalled();
      expect(page.deleteFiles).not.toHaveBeenCalled();
      expect(statusText()).toBe(FILES_DONE);
    });

    it.each([
      ['a failure, which it reports', new ConnectionError('x'), 1],
      ['a server that has no such list', UNSUPPORTED, 0],
    ])('has no number of files after %s', async (_case, error, reports) => {
      const page = await openUser();
      page.fileCount.mockReturnValue(failing(error));

      await page.choose(removeRow()!);

      expect(dialogInputs(page)).toMatchObject({ fileCount: null });
      expect(warn).toHaveBeenCalledTimes(reports);
    });

    it('comes without the number of files when that takes 5 seconds', async () => {
      const page = await openUser();
      const count$ = new Subject<number>();
      page.fileCount.mockReturnValue(count$);
      vi.useFakeTimers();

      removeRow()!.click();
      vi.advanceTimersByTime(4_999);
      expect(page.openDialog).not.toHaveBeenCalled();

      vi.advanceTimersByTime(1);
      expect(dialogInputs(page)).toMatchObject({ fileCount: null });
      expect(count$.observed).toBe(false);
    });

    it('does not come once the page has moved on while the files are counted', async () => {
      const page = await openUser();
      const count$ = new Subject<number>();
      page.fileCount.mockReturnValueOnce(count$);
      await page.choose(removeRow()!);

      await page.moveTo(BOB);
      count$.next(12);
      count$.complete();
      await page.settle();
      expect(page.openDialog).not.toHaveBeenCalled();

      await page.remove(MESSAGES);
      expect(page.startMessageRemoval).toHaveBeenCalledExactlyOnceWith(ME, BOB);
    });

    it('is withdrawn when the page moves on', async () => {
      const page = await openUser();
      await page.choose(removeRow()!);

      await page.moveTo(BOB);
      expect(page.closeDialog).toHaveBeenCalledOnce();
      await page.answerDialog(BOTH);

      expect(page.startMessageRemoval).not.toHaveBeenCalled();
      expect(page.deleteFiles).not.toHaveBeenCalled();
    });
  });

  describe('the order', () => {
    it('is to start on the messages, delete the files, then follow the messages', async () => {
      const page = await openUser();
      const start$ = new Subject<string>();
      const files$ = new Subject<number>();
      page.startMessageRemoval.mockReturnValue(start$);
      page.deleteFiles.mockReturnValue(files$);

      await page.remove(BOTH);
      expect(page.startMessageRemoval).toHaveBeenCalledExactlyOnceWith(
        ME,
        DEALS,
      );
      expect(page.deleteFiles).not.toHaveBeenCalled();

      start$.next('r1');
      start$.complete();
      await page.settle();
      expect(page.deleteFiles).toHaveBeenCalledExactlyOnceWith(ME, DEALS);
      expect(page.followMessageRemoval).not.toHaveBeenCalled();
      expect(statusText()).toBe(`${MESSAGES_RUNNING} ${FILES_RUNNING}`);

      files$.next(0);
      files$.complete();
      await page.settle();
      expect(page.followMessageRemoval).toHaveBeenCalledExactlyOnceWith(
        ME,
        'r1',
      );
      expect(statusText()).toBe(`${MESSAGES_RUNNING} ${FILES_DONE}`);
    });

    it.each([
      [
        'refused',
        refusal('M_FORBIDDEN', 403),
        'You do not have permission to do that.',
      ],
      ['refused as invalid', refusal('M_INVALID_PARAM', 400), FAILED],
      [
        'not known to the server',
        UNSUPPORTED,
        "This server can't remove a person's messages. Nothing was removed.",
      ],
      [
        'not sent, because the rooms are not known to the server',
        new ChangeNotSentError(UNSUPPORTED),
        "This server can't remove a person's messages. Nothing was removed.",
      ],
      [
        'not sent, because the rooms could not be read',
        new ChangeNotSentError(new Error('x')),
        FAILED,
      ],
      [
        'not sent, because reading the rooms was a bad request',
        new ChangeNotSentError(ALREADY_RUNNING),
        FAILED,
      ],
    ])(
      'ends with a start that is %s, and no file is deleted',
      async (_case, error, reason) => {
        const page = await openUser();
        page.latestMessageRemoval.mockClear();
        page.startMessageRemoval.mockReturnValue(failing(error));

        await page.remove(BOTH);

        expect(alertTexts()).toEqual([reason]);
        expect(statusText()).toBe('');
        expect(page.deleteFiles).not.toHaveBeenCalled();
        expect(page.followMessageRemoval).not.toHaveBeenCalled();
        expect(page.latestMessageRemoval).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledOnce();
        expect(logged()).not.toContain('deals');
      },
    );

    it('goes on to the files after a start whose answer got lost', async () => {
      const page = await openUser();
      page.startMessageRemoval.mockReturnValue(
        failing(new ConnectionError('x')),
      );

      await page.remove(BOTH);

      expect(alertTexts()).toEqual([MESSAGES_UNCERTAIN]);
      expect(statusText()).toBe(FILES_DONE);
      expect(page.deleteFiles).toHaveBeenCalledOnce();
      expect(page.startMessageRemoval).toHaveBeenCalledOnce();
      expect(page.followMessageRemoval).not.toHaveBeenCalled();
      expect(logged()).not.toContain('deals');
    });

    it('goes on to the files when the server knows no rooms', async () => {
      const page = await openUser();
      page.startMessageRemoval.mockReturnValue(of(null));

      await page.remove(BOTH);

      expect(statusText()).toBe(`${NO_ROOMS} ${FILES_DONE}`);
      expect(page.deleteFiles).toHaveBeenCalledOnce();
      expect(page.followMessageRemoval).not.toHaveBeenCalled();
    });

    it('leaves out the messages when only files are chosen', async () => {
      const page = await openUser();

      await page.remove(FILES);

      expect(page.startMessageRemoval).not.toHaveBeenCalled();
      expect(statusText()).toBe(FILES_DONE);
    });

    it('leaves out the files when only messages are chosen', async () => {
      const page = await openUser();

      await page.remove(MESSAGES);

      expect(page.deleteFiles).not.toHaveBeenCalled();
      expect(statusText()).toBe(MESSAGES_RUNNING);
    });
  });

  describe('the results', () => {
    it.each<[MessageRemoval, string, string[]]>([
      [{ kind: 'done', notRemoved: 0 }, MESSAGES_DONE, []],
      [
        { kind: 'done', notRemoved: 2 },
        '',
        [
          "2 messages or room joins couldn't be removed. Some servers can't remove them from rooms the person has left, or while the person is suspended.",
        ],
      ],
      [
        { kind: 'done', notRemoved: 1 },
        '',
        [
          "1 message or room join couldn't be removed. Some servers can't remove them from rooms the person has left, or while the person is suspended.",
        ],
      ],
      [
        { kind: 'failed' },
        '',
        ["Couldn't remove their messages. Some may be gone already."],
      ],
      [
        { kind: 'unknown' },
        '',
        [
          "The server is no longer reporting on the removal of their messages, so it isn't certain whether all are gone.",
        ],
      ],
    ])('of the messages: %o', async (removal, status, alerts) => {
      const page = await openUser();
      await page.remove(MESSAGES);

      await page.report(removal);

      expect(statusText()).toBe(status);
      expect(alertTexts()).toEqual(alerts);
    });

    it.each<[string, Observable<number>, string, string[]]>([
      ['all deleted', of(0), FILES_DONE, []],
      ['one left', of(1), '', ["1 file couldn't be deleted."]],
      ['some left', of(3), '', ["3 files couldn't be deleted."]],
      ['a failure', failing(new ConnectionError('x')), '', [FILES_FAILED]],
      ['no such function', failing(UNSUPPORTED), '', [FILES_UNSUPPORTED]],
    ])('of the files: %s', async (_case, answer, status, alerts) => {
      const page = await openUser();
      page.deleteFiles.mockReturnValue(answer);

      await page.remove(FILES);

      expect(statusText()).toBe(status);
      expect(alertTexts()).toEqual(alerts);
      expect(page.deleteFiles).toHaveBeenCalledOnce();
      expect(logged()).not.toContain('deals');
    });

    it('can be good for the messages and bad for the files', async () => {
      const page = await openUser();
      page.deleteFiles.mockReturnValue(failing(new ConnectionError('x')));

      await page.remove(BOTH);
      await page.report({ kind: 'done', notRemoved: 0 });

      expect(statusText()).toBe(MESSAGES_DONE);
      expect(alertTexts()).toEqual([FILES_FAILED]);
    });

    it('are uncertain when asking about the messages fails, which it reports', async () => {
      const page = await openUser();
      await page.remove(MESSAGES);

      page.removal$.error(refusal('M_FORBIDDEN', 403));
      await page.settle();

      expect(alertTexts()).toEqual([
        "The server is no longer reporting on the removal of their messages, so it isn't certain whether all are gone.",
      ]);
      expect(warn).toHaveBeenCalledOnce();
      expect(logged()).not.toContain('deals');
    });

    it('go away for a new run', async () => {
      const page = await openUser();
      page.deleteFiles.mockReturnValue(of(3));
      await page.remove(BOTH);
      await page.report({ kind: 'failed' });
      expect(alertTexts()).toHaveLength(2);

      page.startMessageRemoval.mockReturnValue(NEVER);
      await page.remove(BOTH);

      expect(alertTexts()).toEqual([]);
      expect(statusText()).toBe('');
    });

    it('are announced from an element that is there from the start', async () => {
      const page = await openUser();
      const status = screen.getByTestId('server-admin-removal-status');
      expect(status).toHaveAttribute('role', 'status');
      expect(status).toBeEmptyDOMElement();

      await page.remove(BOTH);

      expect(screen.getByTestId('server-admin-removal-status')).toBe(status);
    });
  });

  describe('refused because another removal may be running', () => {
    const refuse = async () => {
      const page = await openUser();
      page.startMessageRemoval.mockReturnValue(failing(ALREADY_RUNNING));
      page.latestMessageRemoval.mockClear();
      return page;
    };

    it('follows that one, after deleting the files', async () => {
      const page = await refuse();
      page.latestMessageRemoval.mockReturnValue(running('r0'));

      await page.remove(BOTH);

      expect(page.latestMessageRemoval).toHaveBeenCalledExactlyOnceWith(
        ME,
        DEALS,
      );
      expect(page.deleteFiles).toHaveBeenCalledOnce();
      expect(page.followMessageRemoval).toHaveBeenCalledExactlyOnceWith(
        ME,
        'r0',
      );
      expect(alertTexts()).toEqual([]);
      expect(statusText()).toBe(`${MESSAGES_RUNNING} ${FILES_DONE}`);
      expect(warn).not.toHaveBeenCalled();
    });

    it('has failed when there is none, and no file is deleted', async () => {
      const page = await refuse();

      await page.remove(BOTH);

      expect(alertTexts()).toEqual([FAILED]);
      expect(page.deleteFiles).not.toHaveBeenCalled();
      expect(page.followMessageRemoval).not.toHaveBeenCalled();
    });

    it('is uncertain when the server does not say, and goes on to the files', async () => {
      const page = await refuse();
      page.latestMessageRemoval.mockReturnValue(
        failing(refusal('M_FORBIDDEN', 403)),
      );

      await page.remove(BOTH);

      expect(alertTexts()).toEqual([MESSAGES_UNCERTAIN]);
      expect(page.deleteFiles).toHaveBeenCalledOnce();
      expect(warn).toHaveBeenCalledOnce();
      expect(logged()).toContain('M_FORBIDDEN');
      expect(logged()).not.toContain('deals');
    });
  });

  describe('a removal of messages under way', () => {
    it('is found when the page opens, and followed to its end', async () => {
      const page = await openUser({ known: running('r1') });

      expect(page.latestMessageRemoval).toHaveBeenCalledExactlyOnceWith(
        ME,
        DEALS,
      );
      expect(page.followMessageRemoval).toHaveBeenCalledExactlyOnceWith(
        ME,
        'r1',
      );
      expect(statusText()).toBe(MESSAGES_RUNNING);
      expect(removeRow()).toHaveAttribute('aria-disabled', 'true');

      await page.report({ kind: 'done', notRemoved: 0 });
      expect(statusText()).toBe(MESSAGES_DONE);
    });

    it.each([
      ['reports a failure', new ConnectionError('x'), 1],
      ['is quiet on a server that cannot tell', UNSUPPORTED, 0],
    ])('shows the user all the same and %s', async (_case, error, reports) => {
      const page = await openUser({ known: failing(error) });

      expect(page.itemTitle()).toBe('Crypto Deals');
      expect(removeRow()).not.toHaveAttribute('aria-disabled');
      expect(warn).toHaveBeenCalledTimes(reports);
      expect(logged()).not.toContain('deals');
    });

    it('is still followed after a suspension', async () => {
      const page = await openUser({ known: running('r1') });

      await page.choose(suspended());
      expect(page.setSuspended).toHaveBeenCalledOnce();
      expect(page.loadUser).toHaveBeenCalledTimes(2);
      expect(statusText()).toBe(MESSAGES_RUNNING);

      await page.report({ kind: 'done', notRemoved: 0 });
      expect(statusText()).toBe(MESSAGES_DONE);
    });

    it('is still followed when a suspension reads nothing of it any more', async () => {
      const page = await openUser({ known: running('r1') });
      page.latestMessageRemoval.mockReturnValue(of(null));

      await page.choose(suspended());
      expect(statusText()).toBe(MESSAGES_RUNNING);

      await page.report({ kind: 'failed' });
      expect(alertTexts()).toHaveLength(1);
    });

    it('is followed only once when a suspension finds the one started here', async () => {
      const page = await openUser();
      await page.remove(BOTH);
      page.latestMessageRemoval.mockReturnValue(running('r1'));

      await page.choose(suspended());

      expect(statusText()).toBe(`${MESSAGES_RUNNING} ${FILES_DONE}`);
      expect(page.removal$.observers).toHaveLength(1);
      await page.report({ kind: 'done', notRemoved: 0 });
      expect(statusText()).toBe(`${MESSAGES_DONE} ${FILES_DONE}`);
    });

    it('is not followed again once it has ended, though a new start is refused', async () => {
      const page = await openUser({ known: running('r1') });
      await page.report({ kind: 'done', notRemoved: 0 });
      page.startMessageRemoval.mockReturnValue(
        failing(refusal('M_FORBIDDEN', 403)),
      );

      await page.remove(MESSAGES);

      expect(page.followMessageRemoval).toHaveBeenCalledOnce();
      expect(statusText()).toBe('');
    });
  });

  describe('a removal of messages that ended before the page opened', () => {
    const DONE: MessageRemoval = { kind: 'done', notRemoved: 0 };

    it.each<[string, MessageRemoval, string]>([
      ['removed all', DONE, MESSAGES_DONE],
      ['left some', { kind: 'done', notRemoved: 3 }, MESSAGES_LEFT],
      ['failed', { kind: 'failed' }, MESSAGES_FAILED],
    ])(
      'and %s is told with its time, without an alarm',
      async (_case, result, text) => {
        const page = await openUser({ known: ended(5_000, result) });

        expect(statusText()).toBe(`Last removal: time 5000. ${text}`);
        expect(alertTexts()).toEqual([]);
        expect(page.followMessageRemoval).not.toHaveBeenCalled();
        expect(removeRow()).not.toHaveAttribute('aria-disabled');
      },
    );

    it('stays while a new run is only a question, and gives way to it', async () => {
      const page = await openUser({ known: ended(5_000, DONE) });

      await page.choose(removeRow()!);
      await page.answerDialog();
      expect(statusText()).toBe(`Last removal: time 5000. ${MESSAGES_DONE}`);

      await page.remove(MESSAGES);
      expect(statusText()).toBe(MESSAGES_RUNNING);
    });

    it('gives way to a later one', async () => {
      const page = await openUser({ known: ended(5_000, { kind: 'failed' }) });
      page.latestMessageRemoval.mockReturnValue(ended(9_000, DONE));

      await page.choose(suspended());

      expect(statusText()).toBe(`Last removal: time 9000. ${MESSAGES_DONE}`);
    });

    it('does not replace what the page followed itself', async () => {
      const page = await openUser();
      await page.remove(BOTH);
      page.latestMessageRemoval.mockReturnValue(ended(5_000, DONE));

      await page.choose(suspended());
      expect(statusText()).toBe(`${MESSAGES_RUNNING} ${FILES_DONE}`);

      await page.report({ kind: 'done', notRemoved: 0 });
      page.latestMessageRemoval.mockReturnValue(ended(5_000, DONE));
      await page.choose(suspended());
      expect(statusText()).toBe(`${MESSAGES_DONE} ${FILES_DONE}`);
    });

    it('is told on return to a page that was left during the removal', async () => {
      const page = await openUser();
      await page.remove(MESSAGES);
      await page.moveTo(BOB);
      page.latestMessageRemoval.mockImplementation((_accountId, userId) =>
        userId === DEALS
          ? ended(5_000, { kind: 'done', notRemoved: 3 })
          : of(null),
      );

      await page.moveTo(DEALS);
      expect(statusText()).toBe(`Last removal: time 5000. ${MESSAGES_LEFT}`);

      await page.moveTo(BOB);
      expect(statusText()).toBe('');
    });

    it('does not pass for the end of a start that got lost', async () => {
      const page = await openUser();
      page.startMessageRemoval.mockReturnValue(
        failing(new ConnectionError('x')),
      );
      page.latestMessageRemoval.mockReturnValue(ended(5_000, DONE));

      await page.remove(MESSAGES);
      await page.choose(suspended());
      expect(alertTexts()).toEqual([MESSAGES_UNCERTAIN]);
      expect(statusText()).toBe('');

      await page.remove(FILES);
      page.latestMessageRemoval.mockReturnValue(ended(5_000, DONE));
      await page.choose(suspended());
      expect(alertTexts()).toEqual([MESSAGES_UNCERTAIN]);
      expect(statusText()).toBe(FILES_DONE);
    });

    it('does not explain a refusal', async () => {
      const page = await openUser({ known: ended(5_000, DONE) });
      page.startMessageRemoval.mockReturnValue(failing(ALREADY_RUNNING));

      await page.remove(MESSAGES);

      expect(alertTexts()).toEqual([FAILED]);
      expect(statusText()).toBe('');
      expect(page.followMessageRemoval).not.toHaveBeenCalled();
    });
  });

  describe('left', () => {
    it('while messages are removed, shows nothing of it elsewhere and follows it on return', async () => {
      const page = await openUser();
      await page.remove(MESSAGES);
      page.latestMessageRemoval.mockImplementation((_accountId, userId) =>
        userId === DEALS ? running('r1') : of(null),
      );

      await page.moveTo(BOB);
      expect(page.itemTitle()).toBe('Bob');
      expect(statusText()).toBe('');
      expect(removeRow()).not.toHaveAttribute('aria-disabled');
      expect(page.removal$.observed).toBe(false);

      await page.moveTo(DEALS);
      expect(page.followMessageRemoval).toHaveBeenCalledTimes(2);
      expect(statusText()).toBe(MESSAGES_RUNNING);
      expect(page.startMessageRemoval).toHaveBeenCalledOnce();
      expect(page.showToast).not.toHaveBeenCalled();
    });

    it('takes the results along to nobody', async () => {
      const page = await openUser();
      page.deleteFiles.mockReturnValue(of(3));
      await page.remove(BOTH);
      await page.report({ kind: 'done', notRemoved: 0 });

      await page.moveTo(BOB);
      expect(statusText()).toBe('');
      expect(alertTexts()).toEqual([]);

      await page.moveTo(DEALS);
      expect(statusText()).toBe('');
      expect(alertTexts()).toEqual([]);
    });

    it('stops asking about the messages when the page closes', async () => {
      const page = await openUser();
      await page.remove(MESSAGES);

      page.fixture.destroy();

      expect(page.removal$.observed).toBe(false);
    });

    it('before the messages have started, still goes on to the files, and changes nothing elsewhere', async () => {
      const page = await openUser();
      const start$ = new Subject<string>();
      page.startMessageRemoval.mockReturnValueOnce(start$);
      await page.remove(BOTH);
      await page.moveTo(BOB);
      page.deleteFiles.mockReturnValueOnce(of(3));
      await page.remove(FILES);
      expect(alertTexts()).toEqual(["3 files couldn't be deleted."]);

      start$.next('r1');
      start$.complete();
      await page.settle();

      expect(page.deleteFiles).toHaveBeenLastCalledWith(ME, DEALS);
      expect(page.followMessageRemoval).not.toHaveBeenCalled();
      expect(alertTexts()).toEqual(["3 files couldn't be deleted."]);
      expect(statusText()).toBe('');
      expect(page.showToast).not.toHaveBeenCalled();
    });

    it.each<
      [
        string,
        () => Observable<string | null>,
        () => Observable<number>,
        string,
      ]
    >([
      ['that no rooms are known', () => of(null), () => of(0), NO_ROOMS],
      [
        'that no rooms are known, and files that are left',
        () => of(null),
        () => of(2),
        `${NO_ROOMS} 2 files couldn't be deleted.`,
      ],
      [
        'a lost start',
        () => failing(new ConnectionError('x')),
        () => of(0),
        MESSAGES_UNCERTAIN,
      ],
      [
        'files that may be left',
        () => of('r1'),
        () => failing(new ConnectionError('x')),
        FILES_FAILED,
      ],
      [
        'files that are left',
        () => of('r1'),
        () => of(2),
        "2 files couldn't be deleted.",
      ],
      [
        'a server that cannot delete files',
        () => of('r1'),
        () => failing(UNSUPPORTED),
        FILES_UNSUPPORTED,
      ],
      [
        'both',
        () => failing(new ConnectionError('x')),
        () => of(2),
        `${MESSAGES_UNCERTAIN} 2 files couldn't be deleted.`,
      ],
    ])(
      'before the answer, says so in a toast: %s',
      async (_case, start, files, text) => {
        const page = await openUser();
        const files$ = new Subject<number>();
        page.startMessageRemoval.mockReturnValue(start());
        page.deleteFiles.mockReturnValue(files$);
        await page.remove(BOTH);

        page.fixture.destroy();
        expect(files$.observed).toBe(true);
        files().subscribe(files$);

        expect(page.showToast).toHaveBeenCalledExactlyOnceWith(
          `About ${DEALS}: ${text}`,
          { variant: 'danger', duration: 0 },
        );
        expect(page.followMessageRemoval).not.toHaveBeenCalled();
        expect(logged()).not.toContain('deals');
      },
    );

    it('before the answer, says nothing after a success', async () => {
      const page = await openUser();
      const files$ = new Subject<number>();
      page.deleteFiles.mockReturnValue(files$);
      await page.remove(BOTH);

      page.fixture.destroy();
      files$.next(0);
      files$.complete();

      expect(page.showToast).not.toHaveBeenCalled();
    });

    it('and returned to while files are deleted, follows the messages', async () => {
      const page = await openUser();
      page.deleteFiles.mockReturnValue(NEVER);
      await page.remove(BOTH);
      await page.moveTo(BOB);
      page.latestMessageRemoval.mockReturnValue(running('r1'));

      await page.moveTo(DEALS);

      expect(statusText()).toBe(MESSAGES_RUNNING);
    });

    it('and returned to before the start was accepted, finds the messages then', async () => {
      const page = await openUser();
      const start$ = new Subject<string>();
      page.startMessageRemoval.mockReturnValue(start$);
      await page.remove(MESSAGES);
      await page.moveTo(BOB);
      await page.moveTo(DEALS);
      expect(statusText()).toBe('');
      page.latestMessageRemoval.mockReturnValue(running('r1'));

      start$.next('r1');
      start$.complete();
      await page.settle();

      expect(page.followMessageRemoval).toHaveBeenCalledOnce();
      expect(statusText()).toBe(MESSAGES_RUNNING);
    });

    describe('and returned to, with a new question open when the messages are found', () => {
      const findDuringQuestion = async () => {
        const page = await openUser();
        const files$ = new Subject<number>();
        page.deleteFiles.mockReturnValueOnce(files$);
        await page.remove(BOTH);
        await page.moveTo(BOB);
        await page.moveTo(DEALS);
        await page.choose(removeRow()!);
        page.latestMessageRemoval.mockReturnValue(running('r1'));
        files$.next(0);
        files$.complete();
        await page.settle();
        expect(statusText()).toBe(MESSAGES_RUNNING);
        return page;
      };

      it('keeps following them when only files are chosen', async () => {
        const page = await findDuringQuestion();

        await page.answerDialog(FILES);
        expect(statusText()).toBe(`${MESSAGES_RUNNING} ${FILES_DONE}`);

        await page.report({ kind: 'done', notRemoved: 0 });
        expect(statusText()).toBe(`${MESSAGES_DONE} ${FILES_DONE}`);
      });

      it('does not take their end for that of a new start that got lost', async () => {
        const page = await findDuringQuestion();
        page.startMessageRemoval.mockReturnValue(
          failing(new ConnectionError('x')),
        );

        await page.answerDialog(MESSAGES);
        await page.report({ kind: 'done', notRemoved: 0 });

        expect(alertTexts()).toEqual([MESSAGES_UNCERTAIN]);
        expect(statusText()).toBe('');
      });

      it.each([
        [
          'is refused',
          refusal('M_FORBIDDEN', 403),
          'You do not have permission to do that.',
        ],
        [
          'is not sent',
          new ChangeNotSentError(new ConnectionError('x')),
          expect.any(String),
        ],
      ])(
        'keeps following them when a new start %s',
        async (_case, error, reason) => {
          const page = await findDuringQuestion();
          page.startMessageRemoval.mockReturnValue(failing(error));

          await page.answerDialog(MESSAGES);
          expect(alertTexts()).toEqual([reason]);
          expect(statusText()).toBe(MESSAGES_RUNNING);
          expect(removeRow()).toHaveAttribute('aria-disabled', 'true');

          await page.report({ kind: 'done', notRemoved: 0 });
          expect(statusText()).toBe(MESSAGES_DONE);
        },
      );
    });

    it('before the messages have started, leaves the removal shown elsewhere followed', async () => {
      const page = await openUser();
      const start$ = new Subject<string>();
      page.startMessageRemoval.mockReturnValueOnce(start$);
      await page.remove(MESSAGES);
      page.latestMessageRemoval.mockReturnValue(running('r9'));
      await page.moveTo(BOB);
      expect(statusText()).toBe(MESSAGES_RUNNING);

      start$.next('r1');
      start$.complete();
      await page.report({ kind: 'done', notRemoved: 0 });

      expect(page.followMessageRemoval).toHaveBeenCalledExactlyOnceWith(
        ME,
        'r9',
      );
      expect(statusText()).toBe(MESSAGES_DONE);
    });

    it('for another acting account while files are deleted, takes what it showed away', async () => {
      const page = await openUser();
      page.deleteFiles.mockReturnValue(NEVER);
      await page.remove(BOTH);
      expect(statusText()).toBe(`${MESSAGES_RUNNING} ${FILES_RUNNING}`);

      page.accountId.set(OTHER_ME);
      await page.settle();

      expect(statusText()).toBe('');
      expect(removeRow()).not.toHaveAttribute('aria-disabled');
    });

    it('for another acting account before the start, shows it nothing and goes on as the first', async () => {
      const page = await openUser();
      const start$ = new Subject<string>();
      const files$ = new Subject<number>();
      page.startMessageRemoval.mockReturnValue(start$);
      page.deleteFiles.mockReturnValue(files$);
      await page.remove(BOTH);

      page.accountId.set(OTHER_ME);
      await page.settle();
      start$.next('r1');
      start$.complete();
      await page.settle();
      expect(statusText()).toBe('');
      expect(removeRow()).not.toHaveAttribute('aria-disabled');

      files$.next(3);
      files$.complete();
      await page.settle();

      expect(page.startMessageRemoval).toHaveBeenCalledExactlyOnceWith(
        ME,
        DEALS,
      );
      expect(page.deleteFiles).toHaveBeenCalledExactlyOnceWith(ME, DEALS);
      expect(page.followMessageRemoval).not.toHaveBeenCalled();
      expect(statusText()).toBe('');
      expect(alertTexts()).toEqual([]);
      expect(page.showToast).toHaveBeenCalledExactlyOnceWith(
        `About ${DEALS}: 3 files couldn't be deleted.`,
        { variant: 'danger', duration: 0 },
      );
    });
  });
});
