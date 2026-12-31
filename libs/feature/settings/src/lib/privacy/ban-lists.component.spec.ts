import { signal } from '@angular/core';
import { TrnAlertService, TrnToastService } from '@trinity/components/overlay';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import {
  PolicyListWriteError,
  PolicyListsService,
  type PolicyListTarget,
  type WatchedPolicyList,
} from '@trinity/data-access/room-administration';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { render, screen } from '@trinity/testing';
import { MockProvider } from 'ng-mocks';
import { Subject, of, throwError, type Observable } from 'rxjs';
import { describe, expect, it, vi, type Mock } from 'vitest';
import { BanListsComponent } from './ban-lists.component';

const LIST: WatchedPolicyList = {
  roomId: '!list:lists.example',
  name: 'Community bans',
  joined: true,
  ruleCount: 12,
  truncated: false,
};

const TARGET: PolicyListTarget = {
  roomId: '!new:lists.example',
  via: ['lists.example'],
  joined: true,
  watched: false,
};

function type(field: HTMLElement, value: string): void {
  (field as HTMLInputElement).value = value;
  field.dispatchEvent(new Event('input'));
}

async function setup(
  opts: {
    lists?: readonly WatchedPolicyList[];
    aliasReferences?: number;
    accounts?: readonly string[];
    target?: PolicyListTarget;
    lookUp?: Mock<(address: string) => Observable<PolicyListTarget>>;
    watch?: Mock<(target: PolicyListTarget) => Observable<void>>;
    unwatch?: Mock<(roomId: string) => Observable<void>>;
    confirm?: Mock<() => Observable<boolean>>;
  } = {},
) {
  const lists = signal<readonly WatchedPolicyList[]>(opts.lists ?? []);
  const projection = new Subject<void>();
  const lookUp = opts.lookUp ?? vi.fn(() => of(opts.target ?? TARGET));
  const watch = opts.watch ?? vi.fn((): Observable<void> => of(undefined));
  const unwatch = opts.unwatch ?? vi.fn((): Observable<void> => of(undefined));
  const confirm = opts.confirm ?? vi.fn(() => of(true));
  const show = vi.fn();
  const view = await render(BanListsComponent, {
    providers: [
      provideI18nTesting(['common', 'settings']),
      MockProvider(PolicyListsService, {
        lists: lists.asReadonly(),
        aliasReferences: signal(opts.aliasReferences ?? 0).asReadonly(),
        runProjection: () => projection,
        lookUp,
        watch,
        unwatch,
      }),
      MockProvider(MatrixClientService, {
        activeUserId: signal<string | null>('@me:hs').asReadonly(),
        accountIds: signal<readonly string[]>(
          opts.accounts ?? ['@me:hs'],
        ).asReadonly(),
      }),
      MockProvider(TrnAlertService, { confirm$: confirm }),
      MockProvider(TrnToastService, { show }),
    ],
  });
  const add = async (address: string) => {
    type(screen.getByLabelText('Watch a ban list by room address'), address);
    screen.getByRole('button', { name: 'Watch' }).click();
    await view.fixture.whenStable();
  };
  return {
    ...view,
    lists,
    projection,
    lookUp,
    watch,
    unwatch,
    confirm,
    show,
    add,
  };
}

describe('BanListsComponent', () => {
  it('holds the lists projection while shown', async () => {
    const { projection } = await setup();

    expect(projection.observed).toBe(true);
  });

  it('says that it only marks people, and when no list is watched', async () => {
    await setup();

    expect(
      screen.getByText(/It never bans, removes or hides anyone for you\./),
    ).toBeVisible();
    expect(
      screen.getByText("You aren't watching any ban lists."),
    ).toBeVisible();
  });

  it('says which account the lists belong to when several are signed in', async () => {
    await setup({ accounts: ['@me:hs', '@other:hs'] });

    expect(screen.getByText(/^Ban lists @me:hs watches\./)).toBeVisible();
  });

  it('lists each watched list with its rule count', async () => {
    const { container } = await setup({
      lists: [
        LIST,
        { ...LIST, roomId: '!one:b.c', name: null, ruleCount: 1 },
        {
          ...LIST,
          roomId: '!big:b.c',
          name: 'Big',
          ruleCount: 5000,
          truncated: true,
        },
        {
          ...LIST,
          roomId: '!gone:b.c',
          name: null,
          joined: false,
          ruleCount: 0,
        },
      ],
    });

    const rows = [
      ...container.querySelectorAll('[data-testid=ban-list-row]'),
    ].map((row) => row.textContent?.replace(/\s+/g, ' ').trim());
    expect(rows[0]).toContain('Community bans');
    expect(rows[0]).toContain('12 rules · !list:lists.example');
    expect(rows[1]).toContain('!one:b.c');
    expect(rows[1]).toContain('1 rule');
    expect(rows[2]).toContain(
      '5000 rules are used; this list has more than Trinity Chat reads',
    );
    expect(rows[3]).toContain(
      "You're not in this list's room, so its rules can't be read.",
    );
  });

  it('says when a watched room has no ban rules', async () => {
    await setup({ lists: [{ ...LIST, ruleCount: 0 }] });

    expect(screen.getByText(/This room has no ban rules\./)).toBeVisible();
  });

  it('says when saved lists are named by an alias and so are not watched', async () => {
    await setup({ aliasReferences: 2 });

    expect(screen.getByTestId('ban-lists-alias-note')).toHaveTextContent(
      '2 saved lists are named by an alias, so they are not watched here. Add them by address to watch them.',
    );
  });

  it('shows no alias note when every saved list is watched', async () => {
    await setup({ lists: [LIST] });

    expect(screen.queryByTestId('ban-lists-alias-note')).toBeNull();
  });

  it.each([
    [
      'too-many-lists',
      'You already watch 20 lists, the most Trinity Chat reads. Remove one first.',
    ],
    [
      'joined-not-saved',
      'You joined the room, but it could not be saved as a watched list. Try again.',
    ],
    [
      'unreadable-account-data',
      "Your saved ban lists can't be read, so nothing was changed.",
    ],
  ] as const)(
    'explains a %s refusal in its own words',
    async (reason, message) => {
      const { add } = await setup({
        watch: vi.fn(() =>
          throwError(
            () => new PolicyListWriteError(reason, 'watch-policy-list'),
          ),
        ),
      });

      await add('#bans:lists.example');

      expect(screen.getByRole('alert')).toHaveTextContent(message);
    },
  );

  it('asks nobody to join once the cap of lists is reached', async () => {
    const { add, confirm, watch } = await setup({
      lookUp: vi.fn(() =>
        throwError(
          () =>
            new PolicyListWriteError('too-many-lists', 'look-up-policy-list'),
        ),
      ),
    });

    await add('#bans:lists.example');

    expect(confirm).not.toHaveBeenCalled();
    expect(watch).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(
      'You already watch 20 lists, the most Trinity Chat reads. Remove one first.',
    );
  });

  it('removes a list and says the room was not left', async () => {
    const { unwatch, show } = await setup({ lists: [LIST] });

    screen.getByRole('button', { name: 'Remove Community bans' }).click();

    expect(unwatch).toHaveBeenCalledExactlyOnceWith('!list:lists.example');
    expect(show).toHaveBeenCalledWith(
      "Stopped watching Community bans. You're still in its room.",
      expect.anything(),
    );
  });

  it('explains a failed removal', async () => {
    const { show } = await setup({
      lists: [LIST],
      unwatch: vi.fn((): Observable<void> =>
        throwError(() => new Error('offline')),
      ),
    });

    screen.getByRole('button', { name: 'Remove Community bans' }).click();

    expect(show).toHaveBeenCalledWith(
      "Couldn't remove Community bans. Try again.",
      expect.objectContaining({ variant: 'danger' }),
    );
  });

  it('watches a joined room without asking, and clears the field', async () => {
    const { add, lookUp, watch, confirm } = await setup();

    await add('  #bans:lists.example ');

    expect(lookUp).toHaveBeenCalledExactlyOnceWith('#bans:lists.example');
    expect(confirm).not.toHaveBeenCalled();
    expect(watch).toHaveBeenCalledExactlyOnceWith(TARGET);
    expect(
      screen.getByLabelText('Watch a ban list by room address'),
    ).toHaveValue('');
  });

  it('asks before joining a room, saying what joining shows', async () => {
    const target = { ...TARGET, joined: false };
    const { add, watch, confirm } = await setup({ target });

    await add('#bans:lists.example');

    expect(confirm).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        header: "Join this list's room?",
        message:
          'To read #bans:lists.example, @me:hs joins the room !new:lists.example. Everyone in that room can see your user ID and that you watch the list. Nobody is banned for you.',
        confirmText: 'Join and watch',
      }),
    );
    expect(watch).toHaveBeenCalledExactlyOnceWith(target);
  });

  it('joins and watches nothing when the question is declined', async () => {
    const { add, watch } = await setup({
      target: { ...TARGET, joined: false },
      confirm: vi.fn(() => of(false)),
    });

    await add('#bans:lists.example');

    expect(watch).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('refuses text that is not a room address, next to the field', async () => {
    const { add, lookUp } = await setup();

    await add('@someone:example.org');

    expect(lookUp).not.toHaveBeenCalled();
    const field = screen.getByLabelText('Watch a ban list by room address');
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Enter a room address, such as #list:example.org.',
    );
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(field).toHaveAttribute(
      'aria-describedby',
      'privacy-ban-list-address-error',
    );
  });

  it('says when the list is already watched', async () => {
    const { add, watch } = await setup({
      target: { ...TARGET, watched: true },
    });

    await add('#bans:lists.example');

    expect(watch).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(
      'You already watch this list.',
    );
  });

  it.each([
    [
      'the address cannot be found',
      { lookUp: vi.fn(() => throwError(() => new Error('M_NOT_FOUND'))) },
    ],
    [
      'the room cannot be joined',
      { watch: vi.fn(() => throwError(() => new Error('M_FORBIDDEN'))) },
    ],
  ])(
    'explains a failure when %s and keeps what was typed',
    async (_, mocks) => {
      const { add } = await setup(mocks);

      await add('#bans:lists.example');

      expect(screen.getByRole('alert')).toHaveTextContent(
        "Couldn't watch this list. Check the address and try again.",
      );
      expect(
        screen.getByLabelText('Watch a ban list by room address'),
      ).toHaveValue('#bans:lists.example');
    },
  );
});
