import { ApplicationRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TrnDialogRef, TrnSurfaceService } from '@trinity/components/overlay';
import {
  GlobalSearchService,
  type SwitcherResult,
} from '@trinity/application/search';
import { render, screen, within } from '@trinity/testing';
import { MockProvider } from 'ng-mocks';
import { firstValueFrom, of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { IdentityService } from '@trinity/data-access/identity';
import { RoomLibrarySearchService } from '@trinity/data-access/room-library';
import {
  UserDirectoryDiscoveryService,
  type DiscoveredUser,
} from '@trinity/data-access/discovery';
import { signal } from '@angular/core';
import { QuickSwitcherComponent } from './quick-switcher.component';
import { QuickSwitcherService } from './quick-switcher.service';
import { AccountBadgesService } from '../shared/account-badges.service';

function result(over: Partial<SwitcherResult> = {}): SwitcherResult {
  return {
    kind: 'room',
    id: '!r:hs',
    title: 'room',
    avatarMxc: null,
    initial: 'R',
    score: 100,
    accountId: '@me:hs',
    ...over,
  } as SwitcherResult;
}

const LOCAL: SwitcherResult[] = [
  result({ kind: 'room', id: '!a:hs', title: 'alpha' }),
  result({ kind: 'space', id: '!b:hs', title: 'bravo' }),
  result({ kind: 'dm', id: '!c:hs', title: 'charlie' }),
];

describe('QuickSwitcherComponent', () => {
  it('names its shell with a hidden title and has no header or footer', async () => {
    const { container } = await renderSwitcher();

    const surface = within(screen.getByTestId('dialog-surface'));
    expect(
      surface.getByRole('heading', { level: 2, name: 'Jump to a room' })
        .classList,
    ).toContain('sr-only');
    expect(container.querySelector('header')).toBeNull();
    expect(screen.queryByTestId('dialog-close')).toBeNull();
    expect(screen.queryByTestId('dialog-footer')).toBeNull();
    expect(
      screen.getByTestId('switcher-input').closest('.dialog-shell__body'),
    ).not.toBeNull();
  });

  let dismiss: Mock;
  let localResults: Mock;
  let searchPeople: Mock;

  function setInput(value: string, instance: QuickSwitcherComponent): void {
    instance.onInput({ target: { value } } as unknown as Event);
  }

  function keyEvent(): {
    event: Event;
    preventDefault: Mock;
  } {
    const preventDefault = vi.fn();
    return { event: { preventDefault } as unknown as Event, preventDefault };
  }

  beforeEach(() => {
    dismiss = vi.fn().mockResolvedValue(true);
    localResults = vi.fn(() => LOCAL);
    searchPeople = vi.fn(() => of({ users: [], limited: false }));
  });

  /** Render the switcher with the dialog ref and search service stubbed. */
  function renderSwitcher(
    opts: { inputs?: Record<string, unknown>; activeUserId?: string } = {},
  ) {
    const activeUserId = signal<string | null>(
      opts.activeUserId ?? '@me:hs',
    ).asReadonly();
    return render(QuickSwitcherComponent, {
      ...(opts.inputs ? { inputs: opts.inputs } : {}),
      providers: [
        { provide: TrnDialogRef, useValue: { close: dismiss } },
        GlobalSearchService,
        MockProvider(RoomLibrarySearchService, { search: localResults }),
        MockProvider(UserDirectoryDiscoveryService, { search: searchPeople }),
        MockProvider(IdentityService, { activeUserId }),
        MockProvider(MatrixClientService, {
          activeUserId,
          // Declared even though nothing here reads it: UnreadAggregatorService sits in
          // this tree and its constructor effect iterates accountIds(). ng-mocks 14.16
          // stopped auto-stubbing it into something callable, so leaving it out makes
          // the effect throw "ids is not iterable" and fails all 14 rendering tests.
          accountIds: signal<readonly string[]>([
            opts.activeUserId ?? '@me:hs',
          ]).asReadonly(),
        }),
        MockProvider(AccountBadgesService, {
          forAccount: (id?: string) =>
            id
              ? { id, name: id, initial: id[1].toUpperCase(), avatarMxc: null }
              : null,
        }),
      ],
    });
  }

  it('marks the search field as the dialog’s autofocus target', async () => {
    // QuickSwitcherService opens with `autoFocus: '[data-autofocus]'`; CDK focuses
    // nothing at all if that selector matches nothing, so the two must stay paired.
    const { container } = await renderSwitcher();
    const focusTarget = container.querySelector('[data-autofocus]');
    expect(focusTarget?.tagName).toBe('INPUT');
    expect(focusTarget?.getAttribute('placeholder')).toBe(
      'Search rooms, spaces, people',
    );
  });

  it('lands focus in the search field when opened through the service', async () => {
    // The full production path in one test — real QuickSwitcherService, real
    // TrnSurfaceService, real CDK dialog — because that is where the bug lived: the
    // component's own focus() ran first and CDK's focus pass then overrode it with the
    // header's Close button. Only the search backend is stubbed.
    TestBed.configureTestingModule({
      providers: [
        GlobalSearchService,
        MockProvider(RoomLibrarySearchService, { search: localResults }),
        MockProvider(UserDirectoryDiscoveryService, { search: searchPeople }),
        MockProvider(IdentityService, {
          activeUserId: signal<string | null>('@me:hs').asReadonly(),
        }),
      ],
    });
    const picked = firstValueFrom(TestBed.inject(QuickSwitcherService).pick$());
    const appRef = TestBed.inject(ApplicationRef);
    appRef.tick();
    await appRef.whenStable();

    const search = document.querySelector('[data-autofocus]');
    expect(search).not.toBeNull();
    expect(document.activeElement).toBe(search);

    TestBed.inject(TrnSurfaceService).closeAll();
    expect(await picked).toBeNull();
  });

  it('renders the ranked local results as rows', async () => {
    const { fixture, container } = await renderSwitcher();

    expect(fixture.componentInstance.results()).toEqual(LOCAL);
    expect(container.querySelectorAll('.qs-row').length).toBe(LOCAL.length);
  });

  it('keeps people circular and room-like destinations squircle-shaped', async () => {
    const { fixture } = await renderSwitcher();
    const component = fixture.componentInstance;

    expect(component.avatarShape(result({ kind: 'user' }))).toBe('person');
    expect(component.avatarShape(result({ kind: 'dm' }))).toBe('person');
    expect(
      component.avatarShape(
        result({ kind: 'invite', isDirect: true, isSpace: false }),
      ),
    ).toBe('person');
    expect(component.avatarShape(result({ kind: 'room' }))).toBe('place');
    expect(component.avatarShape(result({ kind: 'space' }))).toBe('place');
    expect(
      component.avatarShape(
        result({ kind: 'invite', isDirect: false, isSpace: false }),
      ),
    ).toBe('place');
  });

  it('recomputes results when the query changes', async () => {
    const { fixture } = await renderSwitcher();
    const c = fixture.componentInstance;
    localResults.mockImplementation((q: string) =>
      q === 'alp' ? [LOCAL[0]] : LOCAL,
    );

    setInput('alp', c);

    // Read first so the lazy `results` computed re-evaluates against the new query.
    expect(c.results()).toEqual([LOCAL[0]]);
    expect(localResults).toHaveBeenLastCalledWith('alp', undefined, undefined);
  });

  it('moves the highlight with arrow keys, wrapping and preventing the caret move', async () => {
    const { fixture } = await renderSwitcher();
    const c = fixture.componentInstance;

    const down = keyEvent();
    c.move(1, down.event);
    expect(c.highlight()).toBe(1);
    expect(down.preventDefault).toHaveBeenCalled();

    c.move(1, keyEvent().event);
    c.move(1, keyEvent().event); // 2 -> wraps to 0
    expect(c.highlight()).toBe(0);

    c.move(-1, keyEvent().event); // 0 -> wraps to last
    expect(c.highlight()).toBe(LOCAL.length - 1);
  });

  // Focus never leaves the input while arrowing, so a screen reader learns which row is
  // active ONLY from aria-activedescendant pointing at that row's id. A purely visual
  // highlight leaves the list unusable without sight.
  it('announces the active row to assistive tech as the highlight moves', async () => {
    const { fixture, container } = await renderSwitcher();
    const c = fixture.componentInstance;
    const input = container.querySelector('input')!;

    expect(input.getAttribute('role')).toBe('combobox');
    expect(input.getAttribute('aria-controls')).toBe('qs-results');
    expect(input.getAttribute('aria-activedescendant')).toBe('qs-result-0');

    const rows = container.querySelectorAll('[role="option"]');
    expect(rows).toHaveLength(LOCAL.length);
    expect(rows[0].getAttribute('aria-selected')).toBe('true');
    expect(rows[1].getAttribute('aria-selected')).toBe('false');

    // Arrow down: the pointer must follow the highlight, or the announcement is stale.
    c.move(1, keyEvent().event);
    fixture.detectChanges();

    expect(input.getAttribute('aria-activedescendant')).toBe('qs-result-1');
    expect(
      container.querySelector('#qs-result-1')?.getAttribute('aria-selected'),
    ).toBe('true');
  });

  it('Enter selects the highlighted row and dismisses with its {kind,id}', async () => {
    const { fixture } = await renderSwitcher();
    const c = fixture.componentInstance;
    c.highlight.set(1); // bravo (space)

    c.choose(keyEvent().event);

    expect(dismiss).toHaveBeenCalledWith({
      kind: 'space',
      accountId: '@me:hs',
      spaceId: '!b:hs',
    });
  });

  it.each([{ isComposing: true }, { isComposing: false, keyCode: 229 }])(
    'does not open a result on the Enter that confirms an IME candidate (%o)',
    async (ime) => {
      const { fixture } = await renderSwitcher();
      const key = keyEvent();

      fixture.componentInstance.choose({ ...key.event, ...ime } as Event);

      expect(dismiss).not.toHaveBeenCalled();
      expect(key.preventDefault).not.toHaveBeenCalled();
    },
  );

  it('clicking a row dismisses with its selection', async () => {
    const { fixture } = await renderSwitcher();
    const c = fixture.componentInstance;

    c.select(LOCAL[2]);

    expect(dismiss).toHaveBeenCalledWith({
      kind: 'conversation',
      accountId: '@me:hs',
      roomId: '!c:hs',
    });
  });

  it('appends debounced directory people after the local results', async () => {
    const people: DiscoveredUser[] = [
      {
        userId: '@bob:hs',
        displayName: 'Bob',
        avatarMxc: null,
      },
    ];
    searchPeople.mockReturnValue(of({ users: people, limited: false }));
    const { fixture } = await renderSwitcher();
    const c = fixture.componentInstance;

    setInput('bob', c);
    fixture.detectChanges(); // flush the toObservable effect
    await new Promise((resolve) => setTimeout(resolve, 320)); // debounce window
    fixture.detectChanges();

    expect(searchPeople).toHaveBeenCalledWith('bob');
    expect(c.results()).toEqual([
      ...LOCAL,
      result({
        kind: 'user',
        id: '@bob:hs',
        title: 'Bob',
        subtitle: '@bob:hs',
        initial: 'B',
        score: 0,
      }),
    ]);
  });

  describe('when people cannot be searched', () => {
    async function searchAndFail() {
      searchPeople.mockReturnValueOnce(throwError(() => new Error('offline')));
      const view = await renderSwitcher();
      setInput('bob', view.fixture.componentInstance);
      view.fixture.detectChanges();
      await new Promise((resolve) => setTimeout(resolve, 320));
      view.fixture.detectChanges();
      return view;
    }

    it('says so instead of claiming there are no matches', async () => {
      localResults = vi.fn(() => []);
      await searchAndFail();

      expect(screen.getByText("Couldn't search for people.")).toBeTruthy();
      expect(screen.queryByText('No matches.')).toBeNull();
    });

    it('says so beside the rooms that match, outside their list', async () => {
      await searchAndFail();

      expect(screen.getAllByTestId('switcher-result')).toHaveLength(3);
      expect(
        screen
          .getByText("Couldn't search for people.")
          .closest('[role="listbox"]'),
      ).toBeNull();
    });

    it('tries again on request and returns focus to the field', async () => {
      const { fixture } = await searchAndFail();

      screen.getByRole('button', { name: 'Try again' }).click();
      fixture.detectChanges();

      expect(searchPeople).toHaveBeenCalledTimes(2);
      expect(document.activeElement).toBe(screen.getByTestId('switcher-input'));
      expect(screen.queryByText("Couldn't search for people.")).toBeNull();
    });
  });

  it('does not query the directory for a term shorter than two characters', async () => {
    const { fixture } = await renderSwitcher();

    setInput('b', fixture.componentInstance);
    fixture.detectChanges();
    await new Promise((resolve) => setTimeout(resolve, 320));

    expect(searchPeople).not.toHaveBeenCalled();
  });

  // The mixed corpus is only useful if each row says which account it belongs to — the
  // same name can exist on two accounts, and picking one silently changes who you act as.
  it('badges a result that belongs to another account', async () => {
    localResults = vi.fn(() => [
      result({
        id: '!mine:hs',
        title: 'alpha',
        accountId: '@me:hs',
        accountBadgeId: '@me:hs',
      }),
      result({
        id: '!theirs:hs',
        title: 'alpha team',
        accountId: '@alt:hs',
        accountBadgeId: '@alt:hs',
      }),
    ]);
    const { container } = await renderSwitcher();

    expect(
      container.querySelectorAll('[data-testid="account-badge"]').length,
    ).toBe(2);
  });

  it('renders no badges when the rows carry no account', async () => {
    const { container } = await renderSwitcher();
    expect(container.querySelector('[data-testid="account-badge"]')).toBeNull();
  });

  // Forwarding sends through the active client without switching, so its picker must hide
  // rooms the active account isn't in. The scope goes INTO the query rather than filtering
  // the answer: post-filtering would let a busier account fill the result cap and starve
  // the active account's rooms out entirely.
  it('asks the search service to scope the corpus to the active account', async () => {
    await renderSwitcher({
      inputs: { activeAccountOnly: true },
      activeUserId: '@me:hs',
    });

    expect(localResults).toHaveBeenLastCalledWith('', undefined, '@me:hs');
  });

  it('leaves the corpus unscoped for an ordinary jump', async () => {
    await renderSwitcher({ activeUserId: '@me:hs' });

    expect(localResults).toHaveBeenLastCalledWith('', undefined, undefined);
  });

  it('does not label the kind icon, because the text beside it already says the same thing', async () => {
    // The kind icon used to carry `[attr.aria-label]` with no static `aria-hidden`.
    // NgIcon reads that attribute in its constructor and, finding none, force-hides the
    // element — so the label was announced to nobody while looking correct in review.
    // The adjacent <span> already shows the kind visibly, so the icon is decorative and
    // must carry no ARIA at all. Dead ARIA is worse than none: it reads as handled.
    const { container } = await renderSwitcher();

    const kindIcon = container.querySelector('.qs-kind');
    expect(kindIcon).toBeTruthy();
    expect(kindIcon?.getAttribute('aria-label')).toBeNull();
  });
});
