import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TrnDialogRef, TrnToastService } from '@trinity/components/overlay';
import {
  ChangeNotSentError,
  ServerAdminAccessService,
  ServerAdminUsersService,
  type NewAccount,
  type NewAccountAnswer,
  type ServerAdminAccess,
} from '@trinity/data-access/server-admin';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { fireEvent, render, screen } from '@trinity/testing';
import { ConnectionError, MatrixError } from '@trinity/util/matrix';
import { MockProvider } from 'ng-mocks';
import { Subject } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NewAccountDialogComponent } from './new-account-dialog.component';

const ME = '@me:one.example';
const LENA = '@lena:one.example';

async function openDialog(inputs: { readonly hasPasswords?: boolean } = {}) {
  const answers: Subject<NewAccountAnswer>[] = [];
  const create = vi.fn((_accountId: string, _account: NewAccount) => {
    const answer$ = new Subject<NewAccountAnswer>();
    answers.push(answer$);
    return answer$;
  });
  const closed$ = new Subject<string | undefined>();
  const close = vi.fn((userId?: string) => closed$.next(userId));
  const mayHaveCreated = vi.fn();
  const showToast = vi.fn();
  const view = await render(NewAccountDialogComponent, {
    inputs: { accountId: ME, mayHaveCreated, ...inputs },
    providers: [
      provideI18nTesting(['common', 'serverAdmin']),
      { provide: TrnDialogRef, useValue: { close, closed: closed$ } },
      MockProvider(ServerAdminUsersService, { create }),
      MockProvider(ServerAdminAccessService, {
        access: signal(new Map<string, ServerAdminAccess>([[ME, 'admin']])),
      }),
      MockProvider(TrnToastService, { show: showToast }),
    ],
  });
  let fixture = view.fixture;
  const settle = () => fixture.whenStable();
  return {
    create,
    close,
    mayHaveCreated,
    showToast,
    settle,
    /** Closed by the admin or because the page was left. */
    leave: () => {
      closed$.next(undefined);
      fixture.destroy();
    },
    reopen: async () => {
      fixture = TestBed.createComponent(NewAccountDialogComponent);
      fixture.componentRef.setInput('accountId', ME);
      fixture.componentRef.setInput('mayHaveCreated', mayHaveCreated);
      await settle();
    },
    fill: async (account: Partial<NewAccount>) => {
      const fields = { username, displayName, password };
      for (const [name, value] of Object.entries(account)) {
        fireEvent.input(fields[name as keyof NewAccount](), {
          target: { value },
        });
      }
      await settle();
    },
    submit: async () => {
      submit().click();
      await settle();
    },
    answer: async (answer: NewAccountAnswer) => {
      answers.at(-1)!.next(answer);
      answers.at(-1)!.complete();
      await settle();
    },
    fail: async (error: unknown) => {
      answers.at(-1)!.error(error);
      await settle();
    },
  };
}

const username = () => screen.getByLabelText<HTMLInputElement>('Username');
const displayName = () =>
  screen.getByLabelText<HTMLInputElement>('Display name (optional)');
const password = () => screen.getByLabelText<HTMLInputElement>('Password');
const submit = () => screen.getByRole('button', { name: 'Create account' });
const userIdHint = () => screen.queryByTestId('server-admin-new-user-id');

const TAKEN = 'This username is taken. A deactivated account keeps its name.';
const REFUSED = "Your server doesn't accept this username.";
const UNDER_WAY =
  "Trinity Chat is still waiting for your server's answer about this account. Try again once it has come.";
const UNCERTAIN =
  "It isn't certain whether the account was created, because your server didn't answer clearly. Look for it in Users before you try again.";
const weakPassword = () =>
  new MatrixError({ errcode: 'M_WEAK_PASSWORD', error: 'no' }, 400);

const muteConsole = () =>
  (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
    vi.spyOn(console, level).mockImplementation(() => undefined),
  );

describe('NewAccountDialogComponent', () => {
  afterEach(() => vi.restoreAllMocks());

  it('asks for the account, with fields that leave what is typed alone', async () => {
    await openDialog();

    expect(screen.getByRole('heading', { name: 'New account' })).toBeVisible();
    expect(
      screen.getByText(
        'Pass the user ID and the password on to the person yourself.',
      ),
    ).toBeVisible();
    expect(username()).toHaveAttribute('autocapitalize', 'none');
    expect(username()).toHaveAttribute('spellcheck', 'false');
    expect(username()).toHaveAttribute('autocomplete', 'off');
    expect(password()).toHaveAttribute('autocomplete', 'new-password');
    expect(password().type).toBe('password');
  });

  it('shows the user ID of a username that can be used', async () => {
    const dialog = await openDialog();
    expect(userIdHint()).toBeNull();

    await dialog.fill({ username: 'lena' });
    const hint = `Their user ID will be ${LENA}. It can never be changed.`;
    expect(userIdHint()).toHaveTextContent(hint);
    expect(username()).toHaveAccessibleDescription(hint);

    for (const wrong of ['Lena', '']) {
      await dialog.fill({ username: wrong });
      expect(userIdHint()).toBeNull();
    }
  });

  it.each([
    ['', 'Enter a username.'],
    ['  ', 'Enter a username.'],
    ['Lena', 'Use only a–z, 0–9 and . _ = - / +'],
    [LENA, 'Use only a–z, 0–9 and . _ = - / +'],
    ['le na', 'Use only a–z, 0–9 and . _ = - / +'],
    ['léna', 'Use only a–z, 0–9 and . _ = - / +'],
    ['_lena', "A username can't begin with _."],
    ['123', "A username can't be only digits."],
  ])('sends nothing for the username "%s"', async (typed, text) => {
    const dialog = await openDialog();
    await dialog.fill({ username: typed, password: 'hunter2' });

    await dialog.submit();

    expect(dialog.create).not.toHaveBeenCalled();
    expect(username()).toHaveAccessibleDescription(text);
    expect(username()).toHaveFocus();
  });

  it('sends nothing without a password', async () => {
    const dialog = await openDialog();
    await dialog.fill({ username: 'lena' });

    await dialog.submit();

    expect(dialog.create).not.toHaveBeenCalled();
    expect(password()).toHaveAccessibleDescription('Enter a password.');
    expect(password()).toHaveFocus();
  });

  it('ignores spaces around the names, but not those of the password', async () => {
    const dialog = await openDialog();
    await dialog.fill({
      username: 'lena ',
      displayName: ' Lena Brandt ',
      password: ' hunter 2 ',
    });

    await dialog.submit();

    expect(dialog.create).toHaveBeenCalledExactlyOnceWith(ME, {
      username: 'lena',
      displayName: 'Lena Brandt',
      password: ' hunter 2 ',
    });
  });

  it('closes with the new user ID, and forgets the password', async () => {
    const dialog = await openDialog();
    await dialog.fill({ username: 'lena', password: 'hunter2' });
    await dialog.submit();
    expect(dialog.mayHaveCreated).not.toHaveBeenCalled();

    await dialog.answer({ kind: 'created', userId: LENA });

    expect(dialog.close).toHaveBeenCalledExactlyOnceWith(LENA);
    expect(dialog.mayHaveCreated).toHaveBeenCalledOnce();
    expect(dialog.showToast).toHaveBeenCalledExactlyOnceWith(
      'The account was created. Pass the user ID and the password on to the person.',
      { variant: 'success' },
    );
    expect(password().value === '').toBe(true);
  });

  it('forgets the password when it is cancelled, also while creating', async () => {
    const dialog = await openDialog();
    await dialog.fill({ username: 'lena', password: 'hunter2' });
    await dialog.submit();

    screen.getByRole('button', { name: 'Cancel' }).click();
    await dialog.settle();

    expect(dialog.close).toHaveBeenCalledExactlyOnceWith();
    expect(password().value === '').toBe(true);
  });

  it.each([
    ['taken', TAKEN],
    ['refused', REFUSED],
  ] as const)('says at the field that a name is %s', async (kind, text) => {
    const dialog = await openDialog();
    await dialog.fill({
      username: 'lena',
      displayName: 'Lena',
      password: 'hunter2',
    });
    await dialog.submit();

    await dialog.answer({ kind });

    expect(username()).toHaveAccessibleDescription(text);
    expect(username()).toHaveFocus();
    expect(dialog.close).not.toHaveBeenCalled();
    expect(dialog.mayHaveCreated).not.toHaveBeenCalled();
    expect(dialog.showToast).not.toHaveBeenCalled();
    expect(username()).toHaveValue('lena');
    expect(displayName()).toHaveValue('Lena');
    expect(password()).toHaveValue('hunter2');

    await dialog.fill({ username: 'lena2' });
    expect(screen.queryByText(text)).toBeNull();
    await dialog.fill({ username: 'lena ' });
    expect(username()).toHaveAccessibleDescription(text);
    await dialog.submit();
    expect(dialog.create).toHaveBeenCalledOnce();
  });

  it.each([
    [
      'a refused password',
      weakPassword(),
      'Your server refused that password. Try a longer one.',
      0,
    ],
    ['a lost answer', new ConnectionError('offline'), UNCERTAIN, 1],
    [
      'an account that was never asked for',
      new ChangeNotSentError(new ConnectionError('offline')),
      'Check your connection and try again.',
      0,
    ],
  ])('stays open after %s', async (_case, error, text, mayHaveCreated) => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const dialog = await openDialog();
    await dialog.fill({ username: 'lena', password: 'hunter2' });
    await dialog.submit();

    await dialog.fail(error);

    expect(screen.getByRole('alert')).toHaveTextContent(text);
    expect(dialog.close).not.toHaveBeenCalled();
    expect(dialog.showToast).not.toHaveBeenCalled();
    expect(dialog.mayHaveCreated).toHaveBeenCalledTimes(mayHaveCreated);
    expect(password()).toHaveValue('hunter2');
  });

  const WITHOUT_PASSWORD = [
    [
      'refused',
      'The account was created, but your server refused the password as too weak. It has no password yet. Choose Reset password.',
    ],
    [
      'failed',
      'The account was created but has no password yet, so nobody can sign in to it. Choose Reset password.',
    ],
    [
      'uncertain',
      "The account was created. It isn't certain whether the password was set, because your server didn't answer clearly. To be sure, choose Reset password.",
    ],
  ] as const;

  it.each(WITHOUT_PASSWORD)(
    'closes with the new user ID when setting the password was %s, and says so until it is read',
    async (problem, text) => {
      const dialog = await openDialog();
      await dialog.fill({ username: 'lena', password: 'hunter2' });
      await dialog.submit();

      await dialog.answer({
        kind: 'created-without-password',
        userId: LENA,
        password: problem,
      });

      expect(dialog.close).toHaveBeenCalledExactlyOnceWith(LENA);
      expect(dialog.mayHaveCreated).toHaveBeenCalledOnce();
      expect(dialog.showToast).toHaveBeenCalledExactlyOnceWith(text, {
        variant: 'warning',
        duration: 0,
      });
    },
  );

  describe('on a server without passwords', () => {
    it('asks for none, and says how the person signs in', async () => {
      const dialog = await openDialog({ hasPasswords: false });

      expect(screen.queryByLabelText('Password')).toBeNull();
      expect(
        screen.getByText("They sign in through the server's sign-in page."),
      ).toBeVisible();
      expect(screen.queryByText(/password/)).toBeNull();

      await dialog.fill({ username: 'lena', displayName: 'Lena' });
      await dialog.submit();
      expect(dialog.create).toHaveBeenCalledExactlyOnceWith(ME, {
        username: 'lena',
        displayName: 'Lena',
        password: null,
      });
    });

    it.each([
      ['open', false, '', {}],
      ['closed', true, `About ${LENA}: `, { duration: 0 }],
    ])(
      'speaks of no password once created, while it is %s',
      async (_case, isLeft, about, options) => {
        const dialog = await openDialog({ hasPasswords: false });
        await dialog.fill({ username: 'lena' });
        await dialog.submit();
        if (isLeft) dialog.leave();

        await dialog.answer({ kind: 'created', userId: LENA });

        expect(dialog.showToast).toHaveBeenCalledExactlyOnceWith(
          `${about}The account was created. Pass the user ID on to the person.`,
          { variant: 'success', ...options },
        );
      },
    );
  });

  it('creates one account however often it is submitted', async () => {
    const dialog = await openDialog();
    await dialog.fill({ username: 'lena', password: 'hunter2' });
    expect(submit()).not.toHaveAttribute('aria-disabled');
    const form = screen.getByTestId('server-admin-new-account');

    fireEvent.submit(form);
    fireEvent.submit(form);
    await dialog.settle();
    fireEvent.submit(form);
    await dialog.submit();

    expect(dialog.create).toHaveBeenCalledOnce();
    expect(submit()).toHaveAttribute('aria-disabled', 'true');
    expect(submit()).toHaveAttribute('aria-description', 'Working…');

    await dialog.answer({ kind: 'taken' });
    expect(submit()).not.toHaveAttribute('aria-disabled');
  });

  it('keeps what was sent in its fields until the answer', async () => {
    const dialog = await openDialog();
    const fields = [username(), displayName(), password()];
    await dialog.fill({ username: 'lena', password: 'hunter2' });
    for (const field of fields) expect(field).not.toHaveAttribute('readonly');
    password().focus();

    fireEvent.submit(screen.getByTestId('server-admin-new-account'));
    await dialog.settle();
    for (const field of fields) expect(field).toHaveAttribute('readonly');
    expect(password()).toHaveFocus();
    expect(userIdHint()).toHaveTextContent(LENA);

    await dialog.answer({ kind: 'taken' });
    for (const field of fields) expect(field).not.toHaveAttribute('readonly');
    expect(username()).toHaveAccessibleDescription(TAKEN);
    expect(username()).toHaveFocus();
  });

  describe('closed before the answer', () => {
    async function leaveWhileCreating() {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const dialog = await openDialog();
      await dialog.fill({ username: 'lena', password: 'hunter2' });
      await dialog.submit();
      dialog.leave();
      return dialog;
    }

    it('says which account was created', async () => {
      const dialog = await leaveWhileCreating();

      await dialog.answer({ kind: 'created', userId: LENA });

      expect(dialog.showToast).toHaveBeenCalledExactlyOnceWith(
        `About ${LENA}: The account was created. Pass the user ID and the password on to the person.`,
        { variant: 'success', duration: 0 },
      );
      expect(dialog.mayHaveCreated).toHaveBeenCalledOnce();
      expect(dialog.close).not.toHaveBeenCalled();
    });

    it.each(WITHOUT_PASSWORD)(
      'says which account has no password: %s',
      async (problem, text) => {
        const dialog = await leaveWhileCreating();

        await dialog.answer({
          kind: 'created-without-password',
          userId: LENA,
          password: problem,
        });

        expect(dialog.showToast).toHaveBeenCalledExactlyOnceWith(
          `About ${LENA}: ${text}`,
          { variant: 'warning', duration: 0 },
        );
        expect(dialog.mayHaveCreated).toHaveBeenCalledOnce();
      },
    );

    it('says when it is opened again that the same account is still being created', async () => {
      const dialog = await leaveWhileCreating();
      const logs = muteConsole();
      await dialog.reopen();
      await dialog.fill({ username: 'lena', password: 'other' });
      await dialog.submit();

      await dialog.answer({ kind: 'under-way' });

      expect(screen.getByRole('alert')).toHaveTextContent(UNDER_WAY);
      expect(username()).toHaveValue('lena');
      expect(password()).toHaveValue('other');
      expect(submit()).not.toHaveAttribute('aria-disabled');
      expect(dialog.close).not.toHaveBeenCalled();
      expect(dialog.mayHaveCreated).not.toHaveBeenCalled();
      expect(dialog.showToast).not.toHaveBeenCalled();
      expect(logs.flatMap((log) => log.mock.calls)).toEqual([]);
    });

    it.each([
      ['taken', TAKEN],
      ['refused', REFUSED],
      ['under-way', UNDER_WAY],
    ] as const)('says why nothing was created: %s', async (kind, text) => {
      const dialog = await leaveWhileCreating();

      await dialog.answer({ kind });

      expect(dialog.showToast).toHaveBeenCalledExactlyOnceWith(
        `About ${LENA}: ${text}`,
        { variant: 'danger', duration: 0 },
      );
      expect(dialog.mayHaveCreated).not.toHaveBeenCalled();
    });

    it.each([
      [
        'that it failed',
        weakPassword(),
        "Couldn't create the account. Your server refused that password. Try a longer one.",
        0,
      ],
      ['that it is uncertain', new ConnectionError('offline'), UNCERTAIN, 1],
    ])('says %s', async (_case, error, text, mayHaveCreated) => {
      const dialog = await leaveWhileCreating();

      await dialog.fail(error);

      expect(dialog.showToast).toHaveBeenCalledExactlyOnceWith(
        `About ${LENA}: ${text}`,
        { variant: 'danger', duration: 0 },
      );
      expect(dialog.mayHaveCreated).toHaveBeenCalledTimes(mayHaveCreated);
    });
  });

  it('logs a failure without the username or the password', async () => {
    const logs = muteConsole();
    const dialog = await openDialog();
    await dialog.fill({ username: 'lena', password: 'hunter2' });
    await dialog.submit();

    await dialog.fail(weakPassword());

    const logged = JSON.stringify(logs.map((log) => log.mock.calls));
    expect(logged).toContain('M_WEAK_PASSWORD');
    expect(logged).not.toContain('lena');
    expect(logged).not.toContain('hunter2');
  });

  it('logs nothing about a name that is taken', async () => {
    const logs = muteConsole();
    const dialog = await openDialog();
    await dialog.fill({ username: 'lena', password: 'hunter2' });
    await dialog.submit();

    await dialog.answer({ kind: 'taken' });

    expect(logs.flatMap((log) => log.mock.calls)).toEqual([]);
  });
});
