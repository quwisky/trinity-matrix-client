import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TranslocoService } from '@jsverse/transloco';
import {
  TrnDialogRef,
  TrnSurfaceService,
  TrnToastService,
} from '@trinity/components/overlay';
import {
  ServerAdminAccessService,
  ServerAdminError,
  ServerAdminOfferService,
  ServerAdminSignUpCodesService,
  type ServerAdminAccess,
  type ServerAdminOffer,
  type SignUpCode,
  type SignUpMode,
} from '@trinity/data-access/server-admin';
import { DateTimeFormatService } from '@trinity/platform-native';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { fireEvent, render, screen, waitFor, within } from '@trinity/testing';
import { ConnectionError, MatrixError } from '@trinity/util/matrix';
import { MockProvider } from 'ng-mocks';
import { NEVER, Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ServerAdminNavigation,
  type HeadingAction,
} from '../server-admin-navigation';
import { LeftChanges } from '../shared/left-changes';
import { SignUpCodeDialogComponent } from './sign-up-code-dialog.component';
import { SignUpCodesComponent } from './sign-up-codes.component';

const ALICE = '@alice:one.example';
const BOB = '@bob:two.example';
const PAST = 1_000;
const FUTURE = Date.now() + 86_400_000;

const code = (name: string, part: Partial<SignUpCode> = {}): SignUpCode => ({
  id: name,
  code: name,
  accountsAllowed: 1,
  accountsCreated: 0,
  endsAt: null,
  revoked: false,
  ...part,
});
const A = code('code-a');
const B = code('code-b');
const USED_UP = code('code-used-up', { accountsCreated: 1 });
const EXPIRED = code('code-expired', { endsAt: PAST });

const LEAD =
  'Anyone who has a code can create an account on one.example with it.';
const OFF =
  'Sign-up is turned off on this server, so nobody can use a code. You can still create accounts yourself under Users.';
const OPEN =
  'Anyone can sign up on this server without a code, so codes make no difference here.';
const CREATE_UNCERTAIN =
  "It isn't certain whether the code was created, because your server didn't answer clearly. Look for it under Sign-up codes.";
const DELETE_REFUSED =
  "Your server doesn't allow deleting this code. It may be set in the server's configuration file.";
const DELETE_UNCERTAIN =
  "It isn't certain whether the code was deleted, because your server didn't answer clearly.";

const CREATED_ELSEWHERE =
  'A sign-up code was created on one.example. Open Sign-up codes again to see it.';
const STAYING_SUCCESS = { variant: 'success', duration: 0 };

const refusal = (errcode: string, status: number) =>
  new MatrixError(
    { errcode, error: 'no' },
    status,
    'https://one.example/_synapse/admin/v1/registration_tokens/code-a',
  );

/** The section with its real dialogs; the test answers each request. */
async function openCodes(
  options: {
    readonly mode?: SignUpMode | null;
    readonly listed?: readonly SignUpCode[];
    readonly accounts?: ServerAdminOffer['accounts'];
    readonly by?: ServerAdminOffer['by'];
  } = {},
) {
  const lists: Subject<readonly SignUpCode[]>[] = [];
  const modes: Subject<SignUpMode | null>[] = [];
  const creations: Subject<SignUpCode>[] = [];
  const deletions: Subject<void>[] = [];
  const sentTo = <T>(sent: Subject<T>[]) => {
    const answer$ = new Subject<T>();
    sent.push(answer$);
    return answer$;
  };
  const codes = vi.fn((_accountId: string) => sentTo(lists));
  const signUpMode = vi.fn((_accountId: string) => sentTo(modes));
  const create = vi.fn(
    (
      _accountId: string,
      _limits: { accounts: number | null; days: number | null },
    ) => sentTo(creations),
  );
  const deleteCode = vi.fn((_accountId: string, _code: string) =>
    sentTo(deletions),
  );
  const accountId = signal<string | null>(ALICE);
  const access = signal(
    new Map<string, ServerAdminAccess>([
      [ALICE, 'admin'],
      [BOB, 'admin'],
    ]),
  );
  // Without `equal`, setting it again stands for an offer that is read again.
  const accounts = signal(options.accounts ?? 'available', {
    equal: () => false,
  });
  const retry = vi.fn(() => new Subject<void>());
  const path = signal('codes');
  const headingAction = signal<HeadingAction | null>(null);
  const openItem = vi.fn();
  const showToast = vi.fn();
  const view = await render(SignUpCodesComponent, {
    providers: [
      provideI18nTesting(['common', 'serverAdmin']),
      MockProvider(ServerAdminNavigation, {
        accountId,
        path,
        headingAction,
        openItem,
      }),
      MockProvider(ServerAdminAccessService, { access }),
      MockProvider(ServerAdminOfferService, {
        // Bob's server is an ordinary one.
        offerOf: (accountId) => ({
          accounts: accountId === BOB ? 'available' : accounts(),
          passwords: true,
          by: accountId === BOB ? 'homeserver' : (options.by ?? 'homeserver'),
        }),
        retry,
      }),
      MockProvider(ServerAdminSignUpCodesService, {
        codes,
        signUpMode,
        create,
        retire: deleteCode,
      }),
      MockProvider(TrnToastService, { show: showToast }),
    ],
  });
  const settle = () => view.fixture.whenStable();
  const answer = async <T>(request: Subject<T>, value: T) => {
    request.next(value);
    request.complete();
    await settle();
  };
  const fail = async <T>(request: Subject<T>, error: unknown) => {
    request.error(error);
    await settle();
  };
  const press = async (testId: string) => {
    (await screen.findByTestId(testId)).click();
    await settle();
  };
  const openCode = async (name: string) => {
    const row = rowOf(name);
    row.focus();
    row.click();
    await screen.findByRole('dialog', { name: 'Sign-up code' });
  };
  const askForCode = async () => {
    headingAction()!.run();
    await screen.findByRole('dialog', { name: 'New sign-up code' });
  };
  const askToDelete = async (name: string) => {
    await openCode(name);
    await press('server-admin-code-delete');
    await screen.findByRole('dialog', { name: 'Delete this sign-up code?' });
  };
  if (options.mode !== undefined) await answer(modes[0], options.mode);
  if (options.listed) await answer(lists[0], options.listed);
  return {
    lists,
    modes,
    creations,
    deletions,
    codes,
    signUpMode,
    create,
    deleteCode,
    accountId,
    access,
    accounts,
    retry,
    path,
    headingAction,
    openItem,
    showToast,
    settle,
    answer,
    fail,
    press,
    openCode,
    askForCode,
    askToDelete,
    sendNewCode: async () => {
      await askForCode();
      await press('server-admin-new-code-submit');
    },
    sendDeletion: async (name: string) => {
      await askToDelete(name);
      await press('alert-confirm');
    },
    element: view.fixture.nativeElement as HTMLElement,
    destroy: () => view.fixture.destroy(),
  };
}

const rows = () => screen.queryAllByTestId('server-admin-code');
const rowOf = (name: string) =>
  rows().find((row) => within(row).queryByText(name) !== null)!;
const listed = () =>
  rows().map((row) => /code-(?:used-up|expired|\w)/.exec(row.textContent!)![0]);
const note = () => screen.queryByTestId('server-admin-codes-note');
const failure = () => screen.queryByTestId('server-admin-codes-error');
const dialog = () => screen.queryByRole('dialog');
const select = (name: string) => screen.getByRole('combobox', { name });
const choose = async (name: string, option: string) => {
  fireEvent.click(select(name));
  fireEvent.click(await screen.findByRole('option', { name: option }));
};
const optionsOf = async (name: string) => {
  fireEvent.click(select(name));
  const options = await screen.findAllByRole('option');
  const labels = options.map((option) => option.textContent!.trim());
  fireEvent.click(options[0]);
  await waitFor(() => expect(screen.queryByRole('option')).toBeNull());
  return labels;
};

describe('SignUpCodesComponent', () => {
  const logged = vi.fn((..._data: unknown[]) => undefined);

  beforeEach(() => {
    logged.mockClear();
    for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, level).mockImplementation(logged);
    }
    // jsdom has none, and an open select asks for it.
    Element.prototype.scrollIntoView = vi.fn();
    const format = DateTimeFormatService.prototype;
    vi.spyOn(format, 'dateOnly').mockImplementation((ts) => `day ${ts}`);
    vi.spyOn(format, 'dateTime').mockImplementation((ts) => `time ${ts}`);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
  });

  describe('the list', () => {
    it('puts usable codes first, and otherwise keeps the order', async () => {
      const { codes } = await openCodes({ listed: [EXPIRED, USED_UP, A, B] });

      expect(codes).toHaveBeenCalledExactlyOnceWith(ALICE);
      expect(listed()).toEqual([
        'code-a',
        'code-b',
        'code-expired',
        'code-used-up',
      ]);
    });

    it.each([
      [
        'unused',
        { endsAt: FUTURE },
        `Not used yet, for 1 account · until day ${FUTURE}`,
      ],
      [
        'partly used',
        { accountsAllowed: 25, accountsCreated: 3 },
        '3 of 25 accounts created · no end',
      ],
      [
        'without a limit',
        { accountsAllowed: null, accountsCreated: 12, endsAt: FUTURE },
        `12 accounts created, no limit · until day ${FUTURE}`,
      ],
      [
        'unused without a limit',
        { accountsAllowed: null },
        'Not used yet, no limit · no end',
      ],
      [
        'used up',
        { accountsCreated: 1, endsAt: FUTURE },
        'Used up 1 of 1 account created',
      ],
      [
        'expired',
        { accountsAllowed: 10, accountsCreated: 4, endsAt: PAST },
        `Expired 4 of 10 accounts created · ended day ${PAST}`,
      ],
      [
        'expired unused',
        { endsAt: PAST },
        `Expired 0 of 1 account created · ended day ${PAST}`,
      ],
      [
        'expired unused without a limit',
        { accountsAllowed: null, endsAt: PAST },
        `Expired No limit · ended day ${PAST}`,
      ],
      [
        'both used up and expired',
        { accountsCreated: 1, endsAt: PAST },
        'Used up 1 of 1 account created',
      ],
      [
        'for no accounts at all',
        { accountsAllowed: 0 },
        'Used up 0 of 0 accounts created',
      ],
    ])('says how far a code is used that is %s', async (_state, part, text) => {
      await openCodes({ listed: [code('code-a', part)] });

      const words = [...rows()[0].querySelectorAll('span')]
        .filter((element) => element.childElementCount === 0)
        .map((element) => element.textContent!.trim());
      expect(words.join(' ')).toBe(`code-a ${text}`);
    });

    it('has no button but its rows', async () => {
      await openCodes({ listed: [A, USED_UP] });

      expect(screen.getAllByRole('button')).toEqual(rows());
    });

    it('says that there are none, and why it could not load', async () => {
      const { answer, fail, lists, press } = await openCodes();
      expect(screen.getByRole('status')).toHaveTextContent(
        'Loading sign-up codes…',
      );
      await fail(lists[0], new Error('https://one.example/secret'));
      expect(screen.getByRole('alert')).toHaveTextContent(
        "Couldn't load the sign-up codes.",
      );
      expect(logged).toHaveBeenCalledExactlyOnceWith(
        '[trinity] Matrix request failed',
        expect.objectContaining({ operation: 'load sign-up codes' }),
      );

      await press('server-admin-codes-retry');
      await answer(lists[1], []);
      expect(screen.getByTestId('server-admin-codes-empty')).toHaveTextContent(
        'No sign-up codes',
      );
    });
  });

  describe('the note', () => {
    it.each([
      ['a code is asked for', 'code', LEAD],
      ['sign-up is off', 'off', OFF],
      ['sign-up is open', 'open', OPEN],
    ] as const)('says what codes do when %s', async (_case, mode, text) => {
      const { signUpMode } = await openCodes({ mode, listed: [A] });

      expect(note()).toHaveTextContent(text);
      expect(screen.getAllByTestId('server-admin-codes-note')).toHaveLength(1);
      expect(signUpMode).toHaveBeenCalledExactlyOnceWith(ALICE);
    });

    it('is not there while the server has not said, nor when it does not say', async () => {
      const { answer, modes } = await openCodes({ listed: [A] });
      expect(note()).toBeNull();

      await answer(modes[0], null);

      expect(note()).toBeNull();
    });

    it('is not there, and neither is an error, when the server could not be asked', async () => {
      const { fail, modes } = await openCodes({ listed: [A] });

      await fail(modes[0], new ServerAdminError('not-signed-in'));

      expect(note()).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('is gone with New code while the server has no codes', async () => {
      const { fail, lists, headingAction } = await openCodes({ mode: 'off' });
      expect(note()).toBeVisible();

      await fail(lists[0], new ServerAdminError('unsupported'));

      expect(
        screen.getByTestId('server-admin-codes-unsupported'),
      ).toHaveTextContent("This server doesn't offer sign-up codes.");
      expect(note()).toBeNull();
      expect(headingAction()).toBeNull();
    });
  });

  describe('New code', () => {
    it('is the button of the section, again after its address changed', async () => {
      const { headingAction, path, settle } = await openCodes();
      const newCode = {
        text: 'New code',
        icon: 'plus',
        testId: 'server-admin-codes-new',
      };
      expect(headingAction()).toMatchObject(newCode);

      // As the navigation does.
      headingAction.set(null);
      path.set('codes/');
      await settle();
      expect(headingAction()).toMatchObject(newCode);

      TestBed.inject(TranslocoService).setTranslationKey(
        'codes.new.button',
        'Új kód',
        { lang: 'serverAdmin/en' },
      );
      await settle();
      expect(headingAction()?.text).toBe('Új kód');
    });

    it('offers how many accounts and how long, starting at 1 and 7 days', async () => {
      const { askForCode } = await openCodes({ listed: [] });
      await askForCode();

      expect(screen.getByText('Your server makes up the code.')).toBeVisible();
      expect(select('How many accounts')).toHaveTextContent(/^1$/);
      expect(select('Works for')).toHaveTextContent(/^7 days$/);
      expect(await optionsOf('How many accounts')).toEqual([
        '1',
        '5',
        '10',
        '25',
        '100',
        'No limit',
      ]);
      expect(await optionsOf('Works for')).toEqual([
        '1 day',
        '7 days',
        '30 days',
        'No end',
      ]);
    });

    it.each([
      ['what it starts with', null, null, { accounts: 1, days: 7 }],
      ['other numbers', '25', '30 days', { accounts: 25, days: 30 }],
      [
        'no limit and no end',
        'No limit',
        'No end',
        { accounts: null, days: null },
      ],
    ])('sends %s', async (_case, accounts, days, limits) => {
      const { askForCode, press, create } = await openCodes({ listed: [] });
      await askForCode();
      if (accounts !== null) await choose('How many accounts', accounts);
      if (days !== null) await choose('Works for', days);
      expect(create).not.toHaveBeenCalled();

      await press('server-admin-new-code-submit');

      expect(create).toHaveBeenCalledExactlyOnceWith(ALICE, limits);
    });

    it('reads the list again and opens the new code', async () => {
      const section = await openCodes({ listed: [A] });
      await section.sendNewCode();
      expect(dialog()).toBeNull();

      await section.answer(section.creations[0], B);

      expect(section.lists).toHaveLength(2);
      expect(rows()).toHaveLength(1);
      expect(
        await screen.findByRole('dialog', { name: 'Sign-up code' }),
      ).toHaveTextContent('code-b');
      await section.answer(section.lists[1], [A, B]);
      expect(listed()).toEqual(['code-a', 'code-b']);
      expect(section.signUpMode).toHaveBeenCalledOnce();
      expect(section.openItem).not.toHaveBeenCalled();
    });

    it('sends nothing when it is cancelled', async () => {
      const { askForCode, press, create } = await openCodes({ listed: [] });
      await askForCode();

      await press('server-admin-new-code-cancel');

      await waitFor(() => expect(dialog()).toBeNull());
      expect(create).not.toHaveBeenCalled();
      expect(failure()).toBeNull();
    });

    it.each([
      ['a refusal', refusal('M_UNKNOWN', 400), "Couldn't create the code."],
      [
        'too many requests',
        refusal('M_LIMIT_EXCEEDED', 429),
        'Too many requests. Try again shortly.',
      ],
    ])('says why it failed after %s', async (_case, error, text) => {
      const section = await openCodes({ listed: [A] });
      await section.sendNewCode();

      await section.fail(section.creations[0], error);

      expect(failure()).toHaveTextContent(text);
      expect(failure()).toHaveAttribute('role', 'alert');
      expect(section.lists).toHaveLength(1);
    });

    it('reads the list again after a lost answer, and never sends twice', async () => {
      const section = await openCodes({ listed: [A] });
      await section.sendNewCode();

      await section.fail(section.creations[0], new ConnectionError('lost'));

      expect(failure()).toHaveTextContent(CREATE_UNCERTAIN);
      expect(section.lists).toHaveLength(2);
      await section.answer(section.lists[1], [A, B]);
      expect(rows()).toHaveLength(2);
      expect(dialog()).toBeNull();
      expect(section.create).toHaveBeenCalledOnce();
    });

    it('shows that a code is being made, also without a list', async () => {
      const section = await openCodes({ listed: [] });
      expect(section.headingAction()?.busy).toBe(false);

      await section.sendNewCode();
      expect(section.headingAction()?.busy).toBe(true);

      await section.fail(section.creations[0], refusal('M_UNKNOWN', 400));
      expect(section.headingAction()?.busy).toBe(false);
    });

    it('waits while another change is on its way', async () => {
      const section = await openCodes({ listed: [A, B] });
      await section.sendDeletion('code-a');

      section.headingAction()!.run();
      rowOf('code-b').click();
      await section.settle();

      expect(dialog()).toBeNull();
      expect(rowOf('code-b')).toHaveAttribute('aria-disabled', 'true');
      await section.answer(section.deletions[0], undefined);
      await section.askForCode();
    });
  });

  describe('a code', () => {
    it.each([
      [A, ['Not used yet, for 1 account · no end']],
      [
        code('code-a', { endsAt: FUTURE }),
        [`Not used yet, for 1 account · until time ${FUTURE}`],
      ],
      [USED_UP, ['Used up', '1 of 1 account created']],
      [EXPIRED, ['Expired', `0 of 1 account created · ended time ${PAST}`]],
    ])('opens in a dialog, not at an address: %o', async (shown, state) => {
      const { openCode, openItem } = await openCodes({ listed: [shown] });
      const address = location.href;

      await openCode(shown.code);

      expect(screen.getByTestId('server-admin-code-value')).toHaveTextContent(
        shown.code,
      );
      const opened = screen.getByTestId('server-admin-code-dialog');
      const paragraphs = within(opened)
        .getAllByRole('paragraph')
        .map((paragraph) => paragraph.textContent!.trim());
      expect(paragraphs).toEqual([
        shown.code,
        ...state,
        'To sign up, the person chooses one.example as their server and enters the code when asked for a registration token.',
      ]);
      expect(openItem).not.toHaveBeenCalled();
      expect(location.href).toBe(address);
    });

    it('is no longer usable once its time has passed since the list loaded', async () => {
      const { openCode } = await openCodes({
        listed: [code('code-a', { endsAt: FUTURE })],
      });
      vi.spyOn(Date, 'now').mockReturnValue(FUTURE + 1);

      await openCode('code-a');

      const opened = screen.getByTestId('server-admin-code-dialog');
      expect(within(opened).getByText('Expired')).toBeVisible();
      expect(opened).toHaveTextContent(`ended time ${FUTURE}`);
    });

    it.each([
      ['Code copied', () => Promise.resolve()],
      ["Couldn't copy the code.", () => Promise.reject(new Error('no'))],
    ])('says "%s" after copying, and stays open', async (text, write) => {
      const writeText = vi.fn(write);
      vi.stubGlobal('navigator', { clipboard: { writeText } });
      const { openCode, press, showToast } = await openCodes({ listed: [A] });
      await openCode('code-a');
      expect(screen.getByTestId('server-admin-code-copy')).toHaveFocus();

      await press('server-admin-code-copy');

      expect(writeText).toHaveBeenCalledExactlyOnceWith('code-a');
      await waitFor(() =>
        expect(showToast).toHaveBeenCalledExactlyOnceWith(
          text,
          expect.anything(),
        ),
      );
      expect(dialog()).toBeVisible();
    });

    it.each([
      ['dialog', ['Delete code', 'Copy code']],
      ['sheet', ['Copy code', 'Delete code', 'Close']],
    ] as const)('orders its actions for a %s', async (presentation, names) => {
      await render(SignUpCodeDialogComponent, {
        inputs: { code: { ...A, state: 'usable' }, server: 'one.example' },
        providers: [
          provideI18nTesting(['common', 'serverAdmin']),
          {
            provide: TrnDialogRef,
            useValue: new TrnDialogRef(
              { closed: NEVER, close: () => undefined },
              presentation,
            ),
          },
        ],
      });

      const actions = within(screen.getByTestId('dialog-footer')).getAllByRole(
        'button',
      );

      expect(actions.map((action) => action.textContent!.trim())).toEqual(
        names,
      );
    });

    it('is deleted once, after a question, and its neighbour takes focus', async () => {
      const section = await openCodes({ listed: [A, B, USED_UP] });
      await section.askToDelete('code-a');

      expect(screen.getAllByRole('dialog')).toHaveLength(1);
      expect(dialog()).toHaveTextContent(
        'Nobody can sign up with it any more. Accounts already created with it stay.',
      );
      expect(screen.getByTestId('alert-confirm')).toHaveTextContent('Delete');
      expect(section.deleteCode).not.toHaveBeenCalled();
      await section.press('alert-confirm');
      expect(section.deleteCode).toHaveBeenCalledExactlyOnceWith(
        ALICE,
        'code-a',
      );
      await waitFor(() => expect(rowOf('code-a')).toHaveFocus());

      await section.answer(section.deletions[0], undefined);

      expect(listed()).toEqual(['code-b', 'code-used-up']);
      expect(rowOf('code-b')).toHaveFocus();
      expect(section.showToast).toHaveBeenCalledExactlyOnceWith(
        'The code was deleted.',
        { variant: 'success' },
      );
      expect(section.lists).toHaveLength(1);
    });

    it('leaves focus on the empty list after the last one', async () => {
      const section = await openCodes({ listed: [A] });
      await section.sendDeletion('code-a');
      await waitFor(() => expect(rowOf('code-a')).toHaveFocus());

      await section.answer(section.deletions[0], undefined);

      expect(
        screen.getByRole('group', { name: 'Sign-up codes' }),
      ).toHaveFocus();
    });

    it('stays when its dialog or the question is closed', async () => {
      const section = await openCodes({ listed: [A] });
      await section.openCode('code-a');
      await section.press('server-admin-code-close');
      await waitFor(() => expect(dialog()).toBeNull());

      await section.askToDelete('code-a');
      await section.press('alert-cancel');
      await waitFor(() => expect(dialog()).toBeNull());

      expect(section.deleteCode).not.toHaveBeenCalled();
      expect(rows()).toHaveLength(1);
    });

    it('stays, with the reason, when the server refuses to delete it', async () => {
      const section = await openCodes({ listed: [A] });
      await section.sendDeletion('code-a');

      await section.fail(section.deletions[0], refusal('M_FORBIDDEN', 403));

      expect(failure()).toHaveTextContent(DELETE_REFUSED);
      expect(listed()).toEqual(['code-a']);
      expect(section.lists).toHaveLength(1);
    });

    it('says that the admin rights are gone when they are', async () => {
      const section = await openCodes({ listed: [A] });
      await section.sendDeletion('code-a');

      // The page goes with the rights.
      section.access.set(new Map([[ALICE, 'not-admin']]));
      section.destroy();
      section.deletions[0].error(refusal('M_FORBIDDEN', 403));

      expect(section.showToast).toHaveBeenCalledOnce();
      expect(section.showToast.mock.lastCall![0]).toMatch(
        /^About one\.example: Couldn't delete the code\. /,
      );
      expect(section.showToast.mock.lastCall![0]).not.toContain(DELETE_REFUSED);
    });

    it('is looked for again after a lost answer', async () => {
      const section = await openCodes({ listed: [A, B] });
      await section.sendDeletion('code-a');

      await section.fail(section.deletions[0], new ConnectionError('code-a'));

      expect(failure()).toHaveTextContent(DELETE_UNCERTAIN);
      expect(section.lists).toHaveLength(2);
      await section.answer(section.lists[1], [B]);
      expect(listed()).toEqual(['code-b']);
      expect(section.deleteCode).toHaveBeenCalledOnce();
    });

    it('takes the message about the last change away once another starts', async () => {
      const section = await openCodes({ listed: [A] });
      await section.sendNewCode();
      await section.fail(section.creations[0], refusal('M_UNKNOWN', 400));
      expect(failure()).toBeVisible();

      await section.openCode('code-a');

      expect(failure()).toBeNull();
    });
  });

  describe('another acting account', () => {
    it.each([
      ['New code', 'askForCode'],
      ['a code', 'openCode'],
      ['the question', 'askToDelete'],
    ] as const)('closes %s, and nothing is sent', async (_case, open) => {
      const section = await openCodes({ listed: [A] });
      await section[open]('code-a');

      section.accountId.set(BOB);
      await section.settle();

      await waitFor(() => expect(dialog()).toBeNull());
      expect(section.create).not.toHaveBeenCalled();
      expect(section.deleteCode).not.toHaveBeenCalled();
      expect(rows()).toEqual([]);
    });

    it("gets its own list and note, whatever the first one's server still answers", async () => {
      const section = await openCodes();
      section.accountId.set(BOB);
      await section.settle();
      expect(section.codes).toHaveBeenLastCalledWith(BOB);
      expect(section.signUpMode).toHaveBeenLastCalledWith(BOB);

      await section.answer(section.lists[1], [B]);
      await section.answer(section.lists[0], [A]);
      await section.answer(section.modes[0], 'off');

      expect(listed()).toEqual(['code-b']);
      expect(note()).toBeNull();

      await section.answer(section.modes[1], 'code');
      expect(note()).toHaveTextContent(
        LEAD.replace('one.example', 'two.example'),
      );
    });

    it.each([
      ['a new code', 'creations', B, [[CREATED_ELSEWHERE, STAYING_SUCCESS]]],
      ['a deletion', 'deletions', undefined, []],
    ] as const)(
      'keeps its page as it is after a late answer about %s',
      async (_case, kind, value, toasts) => {
        const section = await openCodes({ listed: [A] });
        if (kind === 'creations') await section.sendNewCode();
        else await section.sendDeletion('code-a');
        section.accountId.set(BOB);
        await section.settle();
        await section.answer(section.lists[1], [A]);

        await section.answer(section[kind][0] as Subject<unknown>, value);

        expect(listed()).toEqual(['code-a']);
        expect(section.lists).toHaveLength(2);
        expect(dialog()).toBeNull();
        expect(failure()).toBeNull();
        expect(section.showToast.mock.calls).toEqual(toasts);
      },
    );
  });

  describe('a code created after leaving', () => {
    it('is mentioned with its server, but not shown', async () => {
      const section = await openCodes({ listed: [A] });
      await section.sendNewCode();
      section.destroy();

      section.creations[0].next(B);
      section.creations[0].complete();

      expect(section.showToast.mock.calls).toEqual([
        [CREATED_ELSEWHERE, STAYING_SUCCESS],
      ]);
      expect(dialog()).toBeNull();
    });

    it('is mentioned too when the first account acts again by then', async () => {
      const section = await openCodes({ listed: [A] });
      await section.sendNewCode();
      for (const accountId of [BOB, ALICE]) {
        section.accountId.set(accountId);
        await section.settle();
      }

      await section.answer(section.creations[0], B);

      expect(section.showToast.mock.calls).toEqual([
        [CREATED_ELSEWHERE, STAYING_SUCCESS],
      ]);
    });

    it('needs no such message while its section is open', async () => {
      const section = await openCodes({ listed: [A] });
      await section.sendNewCode();

      await section.answer(section.creations[0], B);

      expect(section.showToast).not.toHaveBeenCalled();
    });
  });

  describe.each([
    [
      'a refused new code',
      'creations',
      refusal('M_UNKNOWN', 400),
      "Couldn't create the code.",
    ],
    [
      'an uncertain new code',
      'creations',
      new ConnectionError('code-a'),
      CREATE_UNCERTAIN,
    ],
    [
      'a refused deletion',
      'deletions',
      refusal('M_FORBIDDEN', 403),
      `Couldn't delete the code. ${DELETE_REFUSED}`,
    ],
    [
      'an uncertain deletion',
      'deletions',
      new ConnectionError('code-a'),
      DELETE_UNCERTAIN,
    ],
  ] as const)('after %s', (_case, kind, error, text) => {
    it.each([
      ['the section is left', 'destroy'],
      ['another account acts', 'switch'],
    ] as const)(
      'names the server, but no code, once %s',
      async (_reason, way) => {
        const section = await openCodes({ listed: [A] });
        const leftChange = vi.fn();
        TestBed.inject(LeftChanges).made$.subscribe(leftChange);
        if (kind === 'creations') await section.sendNewCode();
        else await section.sendDeletion('code-a');
        if (way === 'destroy') section.destroy();
        else {
          section.accountId.set(BOB);
          await section.settle();
        }

        section[kind][0].error(error);

        expect(section.showToast).toHaveBeenCalledExactlyOnceWith(
          `About one.example: ${text}`,
          { variant: 'danger', duration: 0 },
        );
        expect(leftChange).not.toHaveBeenCalled();
        expect(logged).toHaveBeenCalledOnce();
        expect(JSON.stringify(logged.mock.calls)).not.toMatch(
          /code-a|one\.example/,
        );
      },
    );
  });

  describe('when codes cannot be managed', () => {
    const unmanagedNote = () => screen.queryByTestId('server-admin-unmanaged');

    it('says so in place of the list, and asks for no codes', async () => {
      const section = await openCodes({ accounts: 'unreachable' });

      expect(unmanagedNote()).toHaveTextContent(
        /can't be managed here\s*Trinity Chat can't reach the admin interface/,
      );
      expect(screen.queryByRole('group', { name: 'Sign-up codes' })).toBeNull();
      expect(note()).toBeNull();
      expect(section.headingAction()).toBeNull();
      expect(section.codes).not.toHaveBeenCalled();
      expect(section.signUpMode).not.toHaveBeenCalled();
    });

    it('waits while that is being checked, then asks for the codes', async () => {
      const section = await openCodes({ accounts: 'checking' });
      expect(unmanagedNote()).toBeNull();
      expect(section.headingAction()).toBeNull();
      expect(section.codes).not.toHaveBeenCalled();
      expect(section.signUpMode).not.toHaveBeenCalled();

      section.accounts.set('available');
      await section.settle();

      expect(section.codes).toHaveBeenCalledExactlyOnceWith(ALICE);
      expect(section.signUpMode).toHaveBeenCalledExactlyOnceWith(ALICE);
      expect(section.headingAction()?.testId).toBe('server-admin-codes-new');
    });

    const REACHED = 'Accounts and sign-up codes can be managed now.';

    it('announces nothing for another account, which could always manage them', async () => {
      const section = await openCodes({ accounts: 'unreachable' });

      section.accountId.set(BOB);
      await section.settle();

      expect(unmanagedNote()).toBeNull();
      expect(section.codes).toHaveBeenCalledExactlyOnceWith(BOB);
      expect(screen.queryByText(REACHED)).toBeNull();
    });

    it('keeps the announcement when the offer is read again', async () => {
      const section = await openCodes({ accounts: 'unreachable' });
      for (let reading = 0; reading < 2; reading++) {
        section.accounts.set('available');
        await section.settle();
      }

      expect(screen.getByText(REACHED)).toBeInTheDocument();
    });

    const tryAgain = () => screen.queryByRole('button', { name: 'Try again' });
    const pressTryAgain = async (
      section: Awaited<ReturnType<typeof openCodes>>,
    ) => {
      document.body.append(section.element);
      const answer$ = new Subject<void>();
      section.retry.mockReturnValue(answer$);
      const button = tryAgain()!;
      button.focus();
      button.click();
      await section.settle();
      return { answer$, button };
    };

    it('asks again on Try again, once, and keeps focus while it waits', async () => {
      const section = await openCodes({ accounts: 'unreachable' });
      const { answer$, button } = await pressTryAgain(section);
      button.click();

      expect(section.retry).toHaveBeenCalledExactlyOnceWith(ALICE);
      expect(button).toHaveFocus();
      expect(button).toHaveAttribute('aria-disabled', 'true');
      const region = unmanagedNote()!.closest('[role="status"]');
      expect(region).toHaveTextContent('Working…');

      answer$.next();
      answer$.complete();
      await section.settle();

      expect(region).toHaveTextContent("Trinity Chat can't reach");
      expect(button).toHaveFocus();
      expect(button).not.toHaveAttribute('aria-disabled');
    });

    it('shows the codes once that helped, with focus on the section', async () => {
      const section = await openCodes({ accounts: 'unreachable' });
      const { answer$ } = await pressTryAgain(section);
      const region = unmanagedNote()!.closest('[role="status"]')!;

      section.accounts.set('available');
      answer$.next();
      answer$.complete();
      await section.settle();

      expect(unmanagedNote()).toBeNull();
      expect(region.isConnected).toBe(true);
      expect(region).toHaveTextContent(REACHED);
      expect(section.codes).toHaveBeenCalledExactlyOnceWith(ALICE);
      expect(section.headingAction()?.testId).toBe('server-admin-codes-new');
      expect(screen.getByTestId('server-admin-codes')).toHaveFocus();
    });
  });

  describe('on a server whose sign-in service keeps the codes', () => {
    const FAILED = "Couldn't revoke the code.";
    const UNCERTAIN =
      "It isn't certain whether the code was revoked, because your server didn't answer clearly.";
    const REFUSED = new ServerAdminError('refused', 400);
    const ofService = (id: string, part: Partial<SignUpCode> = {}) =>
      code(`code-${id}`, { id: `id-${id}`, ...part });
    const [C, E, G] = ['c', 'e', 'g'].map((id) => ofService(id));
    const GONE = ofService('x', { revoked: true });
    const open = (listed: readonly SignUpCode[], mode?: SignUpMode) =>
      openCodes({ by: 'sign-in-service', listed, mode });
    const askToRevoke = async (
      section: Awaited<ReturnType<typeof openCodes>>,
      name: string,
    ) => {
      await section.openCode(name);
      await section.press('server-admin-code-revoke');
      await screen.findByRole('dialog', { name: 'Revoke this sign-up code?' });
    };
    const sendRevocation = async (
      section: Awaited<ReturnType<typeof openCodes>>,
      name: string,
    ) => {
      await askToRevoke(section, name);
      await section.press('alert-confirm');
      await waitFor(() => expect(rowOf(name)).toHaveFocus());
    };

    it('lists the codes and offers new ones', async () => {
      const section = await open([GONE, C], 'code');

      expect(note()).toHaveTextContent(LEAD);
      expect(listed()).toEqual(['code-c', 'code-x']);
      expect(section.headingAction()?.testId).toBe('server-admin-codes-new');
    });

    it.each([
      [
        'no-passwords',
        'Nobody can sign up with a password on this server. Codes only matter if it asks for one when people sign up another way.',
      ],
      [
        'not-reported',
        "Your server doesn't report that people need a code to sign up. If it asks for one, they can use a code from here.",
      ],
    ] as const)(
      'says in place of the lead only what is known: %s',
      async (mode, text) => {
        await open([C], mode);

        expect(note()?.textContent?.trim()).toBe(text);
      },
    );

    it.each([
      [{}, 'Revoked 0 of 1 account created'],
      [{ accountsCreated: 1 }, 'Revoked 1 of 1 account created'],
      [
        { accountsAllowed: 3, accountsCreated: 1, endsAt: PAST },
        'Revoked 1 of 3 accounts created',
      ],
      [{ accountsAllowed: null }, 'Revoked No limit'],
      [
        { accountsAllowed: null, accountsCreated: 2 },
        'Revoked 2 accounts created, no limit',
      ],
    ])('calls a revoked code only that: %o', async (part, text) => {
      await open([ofService('x', { ...part, revoked: true })]);

      const words = [...rows()[0].querySelectorAll('span')]
        .filter((element) => element.childElementCount === 0)
        .map((element) => element.textContent!.trim());
      expect(words.join(' ')).toBe(`code-x ${text}`);
    });

    it('opens a revoked code with nothing to do but close it', async () => {
      const { openCode } = await open([GONE]);
      await openCode('code-x');

      const opened = screen.getByTestId('server-admin-code-dialog');
      expect(within(opened).getByText('Revoked')).toBeVisible();
      expect(within(opened).queryByText(/To sign up/)).toBeNull();
      expect(
        within(opened)
          .getAllByRole('button')
          .map((button) => button.textContent!.trim() || button.ariaLabel),
      ).toEqual(['Close']);
      await waitFor(() =>
        expect(dialog()!.contains(document.activeElement)).toBe(true),
      );
    });

    it('revokes a code after a question, and keeps it and its focus', async () => {
      const section = await open([C, E, G, GONE]);
      await askToRevoke(section, 'code-c');

      expect(dialog()).toHaveTextContent(
        'Nobody can sign up with it any more. Accounts already created with it stay, and so does its entry in the list.',
      );
      expect(screen.getByTestId('alert-confirm')).toHaveTextContent('Revoke');
      expect(section.deleteCode).not.toHaveBeenCalled();
      await section.press('alert-confirm');
      expect(section.deleteCode).toHaveBeenCalledExactlyOnceWith(ALICE, 'id-c');
      await waitFor(() => expect(rowOf('code-c')).toHaveFocus());

      await section.answer(section.deletions[0], undefined);

      expect(listed()).toEqual(['code-e', 'code-g', 'code-c', 'code-x']);
      expect(rowOf('code-c')).toHaveTextContent('Revoked');
      expect(rowOf('code-c')).toHaveFocus();
      expect(section.lists).toHaveLength(1);
      expect(section.showToast).toHaveBeenCalledExactlyOnceWith(
        'The code was revoked.',
        { variant: 'success' },
      );
    });

    it('keeps focus on the row of the last usable code too', async () => {
      const section = await open([C]);
      await sendRevocation(section, 'code-c');

      await section.answer(section.deletions[0], undefined);

      expect(rowOf('code-c')).toHaveFocus();
    });

    it('sends nothing when the question is declined', async () => {
      const section = await open([C]);
      await askToRevoke(section, 'code-c');

      await section.press('alert-cancel');

      expect(section.deleteCode).not.toHaveBeenCalled();
    });

    it('leaves the code as it was when the service refuses', async () => {
      const section = await open([C, E]);
      await sendRevocation(section, 'code-c');

      await section.fail(section.deletions[0], REFUSED);

      expect(failure()).toHaveTextContent(FAILED);
      expect(rowOf('code-c')).not.toHaveTextContent('Revoked');
      expect(section.lists).toHaveLength(1);
      expect(section.deleteCode).toHaveBeenCalledOnce();
    });

    it('reads the list again after a lost answer, with focus on the same code', async () => {
      const section = await open([C, E]);
      await sendRevocation(section, 'code-c');

      await section.fail(section.deletions[0], new ConnectionError('id-c'));
      expect(failure()).toHaveTextContent(UNCERTAIN);
      await section.answer(section.lists[1], [
        ofService('c', { revoked: true }),
        E,
      ]);

      expect(listed()).toEqual(['code-e', 'code-c']);
      expect(rowOf('code-c')).toHaveFocus();
      expect(section.deleteCode).toHaveBeenCalledOnce();
    });

    it.each([
      ['refused', REFUSED, FAILED],
      ['uncertain', new ConnectionError('id-c code-c'), UNCERTAIN],
    ])(
      'tells of a revocation that is %s once the page was left, without the code',
      async (_case, error, text) => {
        const section = await open([C]);
        const address = location.href;
        await sendRevocation(section, 'code-c');
        section.destroy();

        section.deletions[0].error(error);

        expect(section.showToast).toHaveBeenCalledExactlyOnceWith(
          `About one.example: ${text}`,
          { variant: 'danger', duration: 0 },
        );
        expect(logged).toHaveBeenCalledOnce();
        expect(JSON.stringify(logged.mock.calls)).not.toMatch(
          /code-c|id-c|one\.example/,
        );
        expect(section.openItem).not.toHaveBeenCalled();
        expect(location.href).toBe(address);
      },
    );

    it('has no ID in the page', async () => {
      const { openCode } = await open([C, GONE]);
      await openCode('code-c');

      expect(document.body.innerHTML).toContain('code-c');
      expect(document.body.innerHTML).not.toMatch(/id-[cx]/);
    });

    it('opens a new code, to copy or revoke', async () => {
      const section = await open([C]);
      await section.sendNewCode();

      await section.answer(section.creations[0], E);

      const opened = await screen.findByTestId('server-admin-code-dialog');
      expect(opened).toHaveTextContent('code-e');
      expect(screen.getByTestId('server-admin-code-revoke')).toHaveTextContent(
        'Revoke code',
      );
      expect(screen.queryByText('Delete code')).toBeNull();
    });
  });

  it('closes its dialogs when it is left', async () => {
    const section = await openCodes({ listed: [A] });
    await section.openCode('code-a');

    section.destroy();

    await waitFor(() => expect(dialog()).toBeNull());
    expect(TestBed.inject(TrnSurfaceService).hasOpen()).toBe(false);
  });
});
