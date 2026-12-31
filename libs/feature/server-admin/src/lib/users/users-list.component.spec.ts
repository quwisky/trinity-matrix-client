import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TranslocoService } from '@jsverse/transloco';
import { AVATAR_RESOLVER } from '@trinity/components/generic-content';
import { TrnSurfaceService } from '@trinity/components/overlay';
import {
  ServerAdminAccessService,
  ServerAdminOfferService,
  ServerAdminUsersService,
  type AdminPage,
  type AdminUserSummary,
  type ServerAdminAccess,
  type ServerAdminOffer,
} from '@trinity/data-access/server-admin';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { fireEvent, render, screen, within } from '@trinity/testing';
import { encodeRoomSegment } from '@trinity/util/matrix';
import { MockProvider } from 'ng-mocks';
import { NEVER, Observable, Subject } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ServerAdminNavigation,
  type HeadingAction,
} from '../server-admin-navigation';
import { NewAccountDialogComponent } from './new-account-dialog.component';
import { UsersListComponent } from './users-list.component';
import { UsersStore } from './users-store';

const ALICE = '@alice:one.example';
const BOB = '@bob:two.example';

const user = (
  name: string,
  part: Partial<AdminUserSummary> = {},
): AdminUserSummary => ({
  userId: `@${name.toLowerCase()}:one.example`,
  displayName: name,
  avatarMxc: null,
  admin: false,
  locked: false,
  deactivated: false,
  ...part,
});

type UserQuery = Parameters<ServerAdminUsersService['users']>[1];

async function renderList(
  answers: Readonly<Record<string, ServerAdminAccess>> = {
    [ALICE]: 'admin',
    [BOB]: 'admin',
  },
) {
  const requests: Subject<AdminPage<AdminUserSummary>>[] = [];
  const users = vi.fn(
    (
      _accountId: string,
      _query: UserQuery,
    ): Observable<AdminPage<AdminUserSummary>> => {
      const request = new Subject<AdminPage<AdminUserSummary>>();
      requests.push(request);
      return request;
    },
  );
  const accountId = signal<string | null>(ALICE);
  const access = signal(new Map(Object.entries(answers)));
  const accounts = signal<ServerAdminOffer['accounts']>('available');
  const passwords = signal(true);
  const openItem = vi.fn();
  const path = signal('users');
  const headingAction = signal<HeadingAction | null>(null);
  const dialogClosed$ = new Subject<string | undefined>();
  const openDialog = vi.fn(
    (
      _dialog: unknown,
      _options: {
        readonly inputs: {
          readonly accountId: string;
          readonly mayHaveCreated: () => void;
          readonly hasPasswords: boolean;
        };
      },
    ) => ({
      closed: dialogClosed$,
      close: (userId?: string) => dialogClosed$.next(userId),
    }),
  );
  const loadAvatar = vi.fn((..._request: unknown[]) => NEVER);
  const view = await render(UsersListComponent, {
    providers: [
      provideI18nTesting(['common', 'serverAdmin']),
      UsersStore,
      MockProvider(ServerAdminNavigation, {
        accountId,
        path,
        headingAction,
        returnedFrom: signal(null),
        openItem,
      }),
      MockProvider(TrnSurfaceService, {
        open: openDialog as unknown as TrnSurfaceService['open'],
      }),
      MockProvider(ServerAdminAccessService, { access }),
      MockProvider(ServerAdminOfferService, {
        offerOf: () => ({
          accounts: accounts(),
          passwords: passwords(),
          by: 'homeserver',
        }),
      }),
      MockProvider(ServerAdminUsersService, { users }),
      MockProvider(MatrixClientService),
      { provide: AVATAR_RESOLVER, useValue: loadAvatar },
    ],
  });
  const settle = () => view.fixture.whenStable();
  return {
    users,
    requests,
    accountId,
    access,
    accounts,
    passwords,
    openItem,
    path,
    headingAction,
    openDialog,
    dialogClosed$,
    loadAvatar,
    settle,
    destroy: () => view.fixture.destroy(),
    /** Press New account; answers with what the dialog was given. */
    askForAccount: () => {
      headingAction()!.run();
      return openDialog.mock.lastCall![1].inputs;
    },
    answer: async (
      request: Subject<AdminPage<AdminUserSummary>>,
      items: readonly AdminUserSummary[],
      next: string | null = null,
    ) => {
      request.next({ items, next });
      await settle();
    },
    fail: async <T>(request: Subject<T>, error: unknown) => {
      request.error(error);
      await settle();
    },
    /** Type, and wait until the list asks for it. */
    search: async (text: string) => {
      const asked = requests.length;
      fireEvent.input(field(), { target: { value: text } });
      await vi.waitFor(() => expect(requests).toHaveLength(asked + 1));
      await settle();
    },
    type: async (text: string) => {
      fireEvent.input(field(), { target: { value: text } });
      await settle();
    },
  };
}

const field = () =>
  screen.getByRole<HTMLInputElement>('searchbox', {
    name: 'Search by name or ID',
  });
const filter = () =>
  screen.getByRole('button', { name: 'Show deactivated users' });
const rows = () => screen.queryAllByTestId('server-admin-user');
const announced = () => screen.getByTestId('server-admin-users-status');

/** Longer than the wait after the last key, to see that nothing is asked. */
const typingPause = () => new Promise((resolve) => setTimeout(resolve, 350));

describe('UsersListComponent', () => {
  afterEach(() => vi.restoreAllMocks());

  it('shows the name, ID and state of each user', async () => {
    const { users, requests, answer } = await renderList();
    expect(users).toHaveBeenCalledExactlyOnceWith(ALICE, {
      search: '',
      deactivated: false,
      from: null,
    });
    expect(screen.getByTestId('server-admin-users-loading')).toBeVisible();

    await answer(requests[0], [
      user('Noor', { admin: true, locked: true }),
      user('Gone', { deactivated: true }),
      user('Ines'),
      user('x', { displayName: null }),
    ]);

    const [noor, gone, ines, nameless] = rows();
    expect(noor).toHaveTextContent(/Noor.*Admin.*Locked.*@noor:one\.example/);
    expect(noor).not.toHaveTextContent('Deactivated');
    expect(gone).toHaveTextContent('Deactivated');
    expect(ines).not.toHaveTextContent(/Admin|Locked|Deactivated/);
    // Without a name the ID takes its place, and is not said twice.
    expect(within(nameless).getAllByText('@x:one.example')).toHaveLength(1);
  });

  it('loads pictures as the acting account', async () => {
    const { requests, answer, loadAvatar } = await renderList();

    await answer(requests[0], [
      user('Ines', { avatarMxc: 'mxc://one.example/ines' }),
      user('Sam'),
    ]);

    expect(loadAvatar).toHaveBeenCalledExactlyOnceWith(
      'mxc://one.example/ines',
      expect.any(Number),
      ALICE,
    );
  });

  it('opens a user from anywhere in the row', async () => {
    const { requests, answer, openItem } = await renderList();
    await answer(requests[0], [user('Ines')]);

    expect(within(screen.getByRole('list')).getAllByRole('button')).toEqual(
      rows(),
    );
    screen.getByText('@ines:one.example').click();

    expect(openItem).toHaveBeenCalledExactlyOnceWith(
      'users',
      encodeRoomSegment('@ines:one.example'),
    );
  });

  describe('the search', () => {
    it('waits for a pause in typing and asks once, for the final text', async () => {
      const { users, type, search } = await renderList();
      users.mockClear();

      await type('i');
      await type('in');
      expect(users).not.toHaveBeenCalled();
      await search(' ines ');

      expect(users).toHaveBeenCalledExactlyOnceWith(ALICE, {
        search: 'ines',
        deactivated: false,
        from: null,
      });
    });

    it('drops an answer to older text', async () => {
      const { requests, search, answer, settle } = await renderList();
      await search('in');
      await search('sam');

      expect(requests[1].observed).toBe(false);
      await answer(requests[2], [user('Sam')]);
      requests[1].next({ items: [user('Ines')], next: null });
      await settle();

      expect(rows()).toHaveLength(1);
      expect(rows()[0]).toHaveTextContent('Sam');
    });

    it('loads more of what is listed, not of text still being typed', async () => {
      const { users, requests, type, answer } = await renderList();
      await answer(requests[0], [user('Ines')], '50');

      await type('sam');
      screen.getByRole('button', { name: 'Load more' }).click();

      expect(users).toHaveBeenLastCalledWith(ALICE, {
        search: '',
        deactivated: false,
        from: '50',
      });
    });

    it('keeps focus while the results change', async () => {
      const { requests, search, answer } = await renderList();
      await answer(requests[0], [user('Ines')]);
      field().focus();

      await search('sam');
      await answer(requests[1], [user('Sam')]);

      expect(field()).toHaveFocus();
    });

    it('keeps the rows, marked as busy, until the answer', async () => {
      const { requests, search, answer } = await renderList();
      await answer(requests[0], [user('Ines'), user('Sam')]);
      const list = screen.getByRole('list');
      expect(list).toHaveAttribute('aria-busy', 'false');

      await search('sam');
      expect(rows()).toHaveLength(2);
      expect(list).toHaveAttribute('aria-busy', 'true');

      await answer(requests[1], [user('Sam')]);
      expect(rows()).toHaveLength(1);
      expect(screen.getByRole('list')).toHaveAttribute('aria-busy', 'false');
    });

    it.each(['nothing', 'a failure'])(
      'keeps focus in the results when %s takes the place of a focused row',
      async (outcome) => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const { requests, search, answer, fail } = await renderList();
        await answer(requests[0], [user('Ines')]);
        await search('sam');
        rows()[0].focus();

        if (outcome === 'nothing') await answer(requests[1], []);
        else await fail(requests[1], new Error('x'));

        expect(rows()).toHaveLength(0);
        expect(screen.getByRole('group', { name: 'Users' })).toHaveFocus();
      },
    );

    it('says that it found nothing so far when there may be more', async () => {
      const { requests, answer } = await renderList();

      await answer(requests[0], [], '50');

      expect(announced()).toHaveTextContent(/^Nothing found so far$/);
    });

    it('says how many it found, or that it found none', async () => {
      const { requests, search, answer } = await renderList();
      const region = announced();
      expect(region).toHaveAttribute('role', 'status');
      expect(region).toHaveTextContent(/^$/);
      await answer(requests[0], [user('Ines'), user('Sam')], '50');
      expect(region).toHaveTextContent('Showing the first 2 users');

      await search('ines');
      expect(region).toHaveTextContent(/^$/);
      await answer(requests[1], [user('Ines')]);
      expect(region).toHaveTextContent('1 user found');

      await search('nobody');
      await answer(requests[2], []);
      expect(announced()).toBe(region);
      expect(region).toHaveTextContent('No users found');
      expect(screen.getByTestId('server-admin-users-empty')).toHaveTextContent(
        'No users found',
      );
    });
  });

  it('leaves deactivated users out until asked for them', async () => {
    const { users, requests, answer, settle } = await renderList();
    await answer(requests[0], [user('Ines')]);
    expect(filter()).toHaveAttribute('aria-pressed', 'false');

    filter().click();
    await settle();

    expect(filter()).toHaveAttribute('aria-pressed', 'true');
    expect(users).toHaveBeenLastCalledWith(ALICE, {
      search: '',
      deactivated: true,
      from: null,
    });

    filter().click();
    await settle();
    expect(users).toHaveBeenLastCalledWith(
      ALICE,
      expect.objectContaining({ deactivated: false }),
    );
  });

  it('moves focus to the first new row when the last page takes Load more away', async () => {
    const { requests, answer } = await renderList();
    await answer(requests[0], [user('Ines')], '50');

    const more = screen.getByRole('button', { name: 'Load more' });
    more.focus();
    more.click();
    await answer(requests[1], [user('Marek'), user('Sam')]);

    expect(rows()[1]).toHaveFocus();
  });

  it('says why the list could not load, and tries again', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { requests, fail, answer } = await renderList();

    await fail(requests[0], new Error('https://one.example'));
    expect(screen.getByRole('alert')).toHaveTextContent(
      "Couldn't load the users.",
    );
    expect(announced()).toHaveTextContent(/^$/);
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      '[trinity] Matrix request failed',
      expect.objectContaining({ operation: 'load server users' }),
    );

    const retry = screen.getByRole('button', { name: 'Try again' });
    retry.focus();
    retry.click();
    await answer(requests[1], [user('Ines')]);
    expect(rows()[0]).toHaveFocus();
  });

  it('starts over for another account, which is never sent the search text', async () => {
    const { users, requests, accountId, type, search, answer, settle } =
      await renderList();
    await search('ines');
    filter().click();
    await settle();
    await answer(requests[2], [user('Ines')]);
    await type('ines:one.example');
    users.mockClear();

    accountId.set(BOB);
    await settle();

    expect(rows()).toEqual([]);
    expect(field()).toHaveValue('');
    expect(filter()).toHaveAttribute('aria-pressed', 'false');
    await typingPause();
    expect(users).toHaveBeenCalledExactlyOnceWith(BOB, {
      search: '',
      deactivated: false,
      from: null,
    });
  });

  it('asks nothing for an account that is not known to be an admin', async () => {
    const { users, access, type, settle } = await renderList({
      [ALICE]: 'not-admin',
    });
    await type('ines');
    await typingPause();
    expect(users).not.toHaveBeenCalled();

    access.set(new Map([[ALICE, 'admin']]));
    await settle();
    expect(users).toHaveBeenCalledExactlyOnceWith(
      ALICE,
      expect.objectContaining({ search: 'ines' }),
    );
  });

  describe('New account', () => {
    const LENA = '@lena:one.example';

    it('is the button of the section, again after its address changed', async () => {
      const { headingAction, path, settle } = await renderList();
      const newAccount = {
        text: 'New account',
        icon: 'user-plus',
        testId: 'server-admin-users-new',
      };
      expect(headingAction()).toMatchObject(newAccount);

      // As the navigation does.
      headingAction.set(null);
      path.set('');
      path.set('users/');
      await settle();

      expect(headingAction()).toMatchObject(newAccount);
    });

    it.each(['unreachable', 'checking'] as const)(
      'is not offered while managing accounts is %s, though the list is',
      async (state) => {
        const { accounts, headingAction, requests, answer, settle } =
          await renderList();
        accounts.set(state);
        await settle();
        expect(headingAction()).toBeNull();
        await answer(requests[0], [user('Sam', { locked: true })]);
        expect(rows()[0]).toHaveTextContent('Locked');

        accounts.set('available');
        await settle();
        expect(headingAction()?.testId).toBe('server-admin-users-new');
      },
    );

    it('is named in the language the app changes to', async () => {
      const { headingAction, settle } = await renderList();

      TestBed.inject(TranslocoService).setTranslationKey(
        'newAccount.title',
        'Új fiók',
        { lang: 'serverAdmin/en' },
      );
      await settle();

      expect(headingAction()?.text).toBe('Új fiók');
    });

    it('asks as the acting account, and opens the page of the new user', async () => {
      const { askForAccount, openDialog, dialogClosed$, openItem } =
        await renderList();

      expect(askForAccount().accountId).toBe(ALICE);
      expect(openDialog).toHaveBeenCalledOnce();
      expect(openDialog.mock.lastCall![0]).toBe(NewAccountDialogComponent);

      dialogClosed$.next(LENA);
      expect(openItem).toHaveBeenCalledExactlyOnceWith(
        'users',
        encodeRoomSegment(LENA),
      );
    });

    it.each([true, false])(
      'asks for a password only where people have one: %s',
      async (hasPasswords) => {
        const { askForAccount, passwords } = await renderList();
        passwords.set(hasPasswords);

        expect(askForAccount().hasPasswords).toBe(hasPasswords);
      },
    );

    it('opens nothing when it is cancelled', async () => {
      const { askForAccount, dialogClosed$, openItem } = await renderList();
      askForAccount();

      dialogClosed$.next(undefined);

      expect(openItem).not.toHaveBeenCalled();
    });

    it.each(['the acting account changes', 'the section is left'])(
      'closes when %s',
      async (reason) => {
        const list = await renderList();
        list.askForAccount();
        const closed = vi.fn();
        list.dialogClosed$.subscribe(closed);

        if (reason === 'the section is left') list.destroy();
        else list.accountId.set(BOB);
        await list.settle();

        expect(closed).toHaveBeenCalledExactlyOnceWith(undefined);
        expect(list.openItem).not.toHaveBeenCalled();
      },
    );

    it('reads the list again once there may be an account, keeping its rows', async () => {
      const { askForAccount, requests, answer, settle } = await renderList();
      await answer(requests[0], [user('Ines')]);

      askForAccount().mayHaveCreated();
      await settle();
      expect(requests).toHaveLength(2);
      expect(rows()).toHaveLength(1);

      await answer(requests[1], [user('Ines'), user('Lena')]);
      expect(rows()).toHaveLength(2);
    });

    it("leaves another account's list alone", async () => {
      const { askForAccount, requests, accountId, answer, settle } =
        await renderList();
      const { mayHaveCreated } = askForAccount();
      accountId.set(BOB);
      await settle();
      await answer(requests[1], [user('Sam')]);

      mayHaveCreated();
      await settle();

      expect(requests).toHaveLength(2);
      expect(rows()).toHaveLength(1);
    });
  });
});
