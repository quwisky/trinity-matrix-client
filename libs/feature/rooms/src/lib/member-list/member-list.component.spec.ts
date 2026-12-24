import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { lastInputTarget } from '@trinity/components/overlay';
import { render } from '@trinity/testing';
import { AvatarComponent } from '@trinity/components/generic-content';
import { TrnTooltip } from '@trinity/components/generic-content';
import { IdentityPresenceService } from '@trinity/data-access/identity';
import {
  PolicyListsService,
  type MemberSummary,
} from '@trinity/data-access/room-administration';
import { type PresenceState } from '@trinity/util/matrix';
import { MockComponent, ngMocks } from 'ng-mocks';
import { NEVER } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemberListComponent } from './member-list.component';
import { provideTrnIcons } from '@trinity/components/foundations';
import { setScrollGeometry } from '../testing/scroll-geometry.stub';

// Presence the server has actually reported, per user id. Like the SDK, `presenceFor`
// answers 'offline' for everyone else: it seeds every loaded member that way, so only the
// reported details say whether presence is known.
const presenceMap: Record<string, PresenceState> = {
  '@z:hs': 'online',
  '@a:hs': 'offline',
};
// Status messages per user id, as presence details carry them.
const statusMap: Record<string, string> = {};
const presenceRevision = signal(0);
const detailsOf = (userId: string) =>
  presenceMap[userId]
    ? {
        state: presenceMap[userId],
        statusMessage: statusMap[userId] ?? '',
        lastActiveAt: null,
        currentlyActive: false,
      }
    : null;
const presenceStub = {
  presenceFor: (userId: string) =>
    signal<PresenceState>(presenceMap[userId] ?? 'offline'),
  presenceDetailsFor: (userId: string) => signal(detailsOf(userId)),
  revision: presenceRevision.asReadonly(),
  peekDetails: (userId: string) => detailsOf(userId),
};
/** Who the watched ban lists name, and the account they were last asked for. */
const banListed = signal<ReadonlySet<string>>(new Set());
const matchUser = vi.fn((userId: string) =>
  banListed().has(userId) ? { listId: '!list:hs' } : null,
);
const providers = [
  { provide: IdentityPresenceService, useValue: presenceStub },
  {
    provide: PolicyListsService,
    useValue: { runProjection: () => NEVER, matchUser },
  },
  // Icons register once at the app root now (provideTrnIcons in main.ts) instead of per
  // component, so a spec asserting a real <svg> renders has to mirror that root here.
  provideTrnIcons(),
];

// A member view-model, defaulting to a regular member (power level 0).
function member(
  over: Partial<MemberSummary> & { userId: string },
): MemberSummary {
  return {
    roomDisplayName: over.userId,
    roomInitial: over.userId[1]?.toUpperCase() ?? '?',
    roomAvatarMxc: null,
    powerLevel: 0,
    isCreator: false,
    ...over,
  };
}
const opts = { imports: [MockComponent(AvatarComponent)], providers };

function renderMembers(
  members: MemberSummary[],
  inputs: Record<string, unknown> = {},
) {
  return render(MemberListComponent, {
    inputs: { members, ...inputs },
    ...opts,
  });
}

/** Visible section headers, in render order (e.g. ['Admins — 1', 'Members — 2']). */
function sectionLabels(container: HTMLElement): (string | undefined)[] {
  return [...container.querySelectorAll('.members__section-label')].map((n) =>
    n.textContent?.trim(),
  );
}

/** Each section's visible label mapped to the member names rendered under it. */
function sectionMap(container: HTMLElement): Record<string, string[]> {
  const map: Record<string, string[]> = {};
  for (const section of container.querySelectorAll('.members__section')) {
    const label =
      section.querySelector('.members__section-label')?.textContent?.trim() ??
      '';
    map[label] = [...section.querySelectorAll('.member__name')].map(
      (n) => n.textContent?.trim() ?? '',
    );
  }
  return map;
}

// Input arrives name-sorted (Anna, Zoe) — but Anna is offline and Zoe is online.
// Both are regular members (power level 0), so they share one "Member" section.
const MEMBERS = [
  member({ userId: '@a:hs', roomDisplayName: 'Anna' }),
  member({ userId: '@z:hs', roomDisplayName: 'Zoe' }),
];

describe('MemberListComponent', () => {
  afterEach(() => banListed.set(new Set()));

  it('marks only the members a watched ban list names, and says so in the row name', async () => {
    banListed.set(new Set(['@z:hs']));
    const { container } = await renderMembers(MEMBERS);

    const rows = [...container.querySelectorAll('[data-testid=member-row]')];
    const zoe = rows.find((row) => row.textContent?.includes('Zoe'));
    const anna = rows.find((row) => row.textContent?.includes('Anna'));
    expect(
      zoe?.querySelector('[data-testid=member-ban-list-mark]'),
    ).not.toBeNull();
    expect(zoe?.getAttribute('aria-label')).toBe(
      'View Zoe, on a ban list you watch',
    );
    expect(
      anna?.querySelector('[data-testid=member-ban-list-mark]'),
    ).toBeNull();
    expect(anna?.getAttribute('aria-label')).toBe('View Anna');
  });

  it('marks a member as soon as a list names them', async () => {
    const { container, fixture } = await renderMembers(MEMBERS);
    expect(
      container.querySelector('[data-testid=member-ban-list-mark]'),
    ).toBeNull();

    banListed.set(new Set(['@a:hs']));
    fixture.detectChanges();

    expect(
      container.querySelectorAll('[data-testid=member-ban-list-mark]'),
    ).toHaveLength(1);
  });

  it("asks for the lists of the room's account in room settings", async () => {
    await renderMembers(MEMBERS, { accountId: '@other:hs' });

    expect(matchUser).toHaveBeenCalledWith('@a:hs', '@other:hs');
  });

  it('titles the panel and emits dismissed from its close button', async () => {
    const { fixture, container } = await renderMembers(MEMBERS);
    const dismissed = vi.fn();
    fixture.componentInstance.dismissed.subscribe(dismissed);

    expect(container.querySelector('h2')?.textContent).toContain('Members');
    container
      .querySelector<HTMLElement>('[data-testid="close-members"]')!
      .click();

    expect(dismissed).toHaveBeenCalledOnce();
  });

  // Closing the panel or replacing it with another destroys it; the CDK's input-modality
  // detector kept the pressed row, and through it the whole detached roster.
  it('lets go of the last pressed element inside it when it goes', async () => {
    const { fixture, container } = await renderMembers(MEMBERS);
    const row = container.querySelector<HTMLElement>(
      '[data-testid="member-row"]',
    )!;
    const last = () => TestBed.runInInjectionContext(lastInputTarget);
    row.dispatchEvent(
      new MouseEvent('mousedown', { bubbles: true, buttons: 1, detail: 1 }),
    );
    expect(last()).toBe(row);

    fixture.destroy();

    expect(last()).toBeNull();
  });

  it('omits the header in the settings reuse', async () => {
    const { container } = await renderMembers(MEMBERS, { showHeader: false });

    expect(container.querySelector('h2')).toBeNull();
  });

  it('marks its labelled filter as the panel focus target', async () => {
    const { container } = await renderMembers(MEMBERS);

    const targets = container.querySelectorAll('[data-right-panel-focus]');
    expect(targets).toHaveLength(1);
    expect(targets[0].tagName).toBe('INPUT');
    expect(targets[0].closest('label')?.textContent).toContain(
      'Filter members',
    );
  });

  it('emits selectMember with the clicked member', async () => {
    const clicked = member({ userId: '@z:hs' });
    const { fixture, container } = await renderMembers([
      clicked,
      member({ userId: '@a:hs' }),
    ]);
    let selected: { userId: string } | undefined;
    fixture.componentInstance.selectMember.subscribe((m) => (selected = m));

    container
      .querySelectorAll<HTMLElement>('[data-testid="member-row"]')[0]
      .click();

    expect(selected?.userId).toBe('@z:hs');
  });

  it('orders online members above offline ones, keeping names within a group', async () => {
    const { container } = await renderMembers(MEMBERS);

    const names = [...container.querySelectorAll('.member__name')].map((n) =>
      n.textContent?.trim(),
    );
    // Zoe (online) rises above Anna (offline) despite Anna sorting first by name.
    expect(names).toEqual(['Zoe', 'Anna']);
  });

  it('dims offline members', async () => {
    const { container } = await renderMembers(MEMBERS);

    const rows = container.querySelectorAll('.member');
    expect(rows.length).toBe(2);
    // The offline member (Anna, second row after sorting) carries the dim class.
    const offline = container.querySelector('.member--offline');
    expect(offline?.textContent).toContain('Anna');
  });

  it('regroups a name-sorted, role-interleaved list under the right headers', async () => {
    // Realistic input: membersOf returns members name-sorted, so roles interleave —
    // Bo (moderator) sits alphabetically between the two regular members.
    const members = [
      member({ userId: '@ada:hs', roomDisplayName: 'Ada', powerLevel: 100 }),
      member({ userId: '@alice:hs', roomDisplayName: 'Alice', powerLevel: 0 }),
      member({ userId: '@bo:hs', roomDisplayName: 'Bo', powerLevel: 50 }),
      member({ userId: '@cy:hs', roomDisplayName: 'Cy', powerLevel: 0 }),
    ];
    const { container } = await renderMembers(members);

    // Sections appear highest-role first, and each header holds exactly its members —
    // proving the partition regroups rather than relying on input order.
    expect(sectionLabels(container)).toEqual([
      'Admins — 1',
      'Moderators — 1',
      'Members — 2',
    ]);
    expect(sectionMap(container)).toEqual({
      'Admins — 1': ['Ada'],
      'Moderators — 1': ['Bo'],
      'Members — 2': ['Alice', 'Cy'],
    });
  });

  it('gives the room creator their own section above the admins', async () => {
    // The gap this section exists for: both of these sit at 100, and before the creator
    // flag there was no way to tell whose room it is.
    const members = [
      member({
        userId: '@founder:hs',
        roomDisplayName: 'Founder',
        powerLevel: 100,
        isCreator: true,
      }),
      member({
        userId: '@promoted:hs',
        roomDisplayName: 'Promoted',
        powerLevel: 100,
      }),
      member({ userId: '@reg:hs', roomDisplayName: 'Reg', powerLevel: 0 }),
    ];
    const { container } = await renderMembers(members);

    expect(sectionLabels(container)).toEqual([
      'Owners — 1',
      'Admins — 1',
      'Members — 1',
    ]);
    expect(sectionMap(container)).toEqual({
      'Owners — 1': ['Founder'],
      'Admins — 1': ['Promoted'],
      'Members — 1': ['Reg'],
    });
  });

  it('shows no Owner section in a direct message', async () => {
    // A DM is created with the trusted_private_chat preset, which puts BOTH people at
    // 100 — so without the `direct` flag whoever started the chat is hoisted above their
    // friend, asserting a hierarchy that does not exist in a 1:1 conversation.
    const members = [
      member({
        userId: '@me:hs',
        roomDisplayName: 'Me',
        powerLevel: 100,
        isCreator: true,
      }),
      member({ userId: '@them:hs', roomDisplayName: 'Them', powerLevel: 100 }),
    ];
    const { container } = await renderMembers(members, { direct: true });

    expect(sectionLabels(container)).toEqual(['Admins — 2']);
    expect(sectionMap(container)['Admins — 2']).toEqual(['Me', 'Them']);
  });

  it('lists a demoted creator by the power they now hold', async () => {
    // The sections are a ranking. A founder who dropped themselves to 0 rendered above
    // the admins who actually run the room would misrepresent it.
    const members = [
      member({
        userId: '@admin:hs',
        roomDisplayName: 'Admin',
        powerLevel: 100,
      }),
      member({
        userId: '@founder:hs',
        roomDisplayName: 'Founder',
        powerLevel: 0,
        isCreator: true,
      }),
    ];
    const { container } = await renderMembers(members);

    expect(sectionLabels(container)).toEqual(['Admins — 1', 'Members — 1']);
    expect(sectionMap(container)['Members — 1']).toEqual(['Founder']);
  });

  it('keeps online-first ordering within a role section', async () => {
    // Two moderators: online sorts above offline inside the Moderator section.
    const members = [
      member({ userId: '@a:hs', roomDisplayName: 'Anna', powerLevel: 50 }),
      member({ userId: '@z:hs', roomDisplayName: 'Zoe', powerLevel: 50 }),
    ];
    const { container } = await renderMembers(members);

    expect(sectionMap(container)).toEqual({
      'Moderators — 2': ['Zoe', 'Anna'],
    });
  });

  it('drops the dot for a member known to be offline, in a role section too', async () => {
    const { fixture } = await renderMembers([
      member({ userId: '@a:hs', roomDisplayName: 'Anna', powerLevel: 50 }),
      member({ userId: '@z:hs', roomDisplayName: 'Zoe', powerLevel: 50 }),
    ]);
    const presence = Object.fromEntries(
      ngMocks
        .findAll(fixture, AvatarComponent)
        .map((avatar) => [
          ngMocks.input(avatar, 'name'),
          ngMocks.input(avatar, 'presence'),
        ]),
    );
    expect(presence).toEqual({ Anna: null, Zoe: 'online' });
  });

  it.each([
    // Anna is offline: below moderator she is listed by presence.
    [49, 'Offline — 1'],
    [50, 'Moderators — 1'],
    [99, 'Moderators — 1'],
    [100, 'Admins — 1'],
    [150, 'Admins — 1'],
  ])(
    'classifies power level %i at the role threshold',
    async (powerLevel, label) => {
      const { container } = await renderMembers([
        member({ userId: '@a:hs', roomDisplayName: 'Anna', powerLevel }),
      ]);

      expect(sectionLabels(container)).toEqual([label]);
    },
  );

  it('re-partitions live when a member is promoted then demoted', async () => {
    const at = (powerLevel: number) => [
      member({ userId: '@a:hs', roomDisplayName: 'Anna', powerLevel }),
    ];
    const { container, fixture } = await renderMembers(at(0));
    expect(sectionLabels(container)).toEqual(['Offline — 1']);

    fixture.componentRef.setInput('members', at(100)); // promote to admin
    fixture.detectChanges();
    expect(sectionLabels(container)).toEqual(['Admins — 1']);

    fixture.componentRef.setInput('members', at(0)); // demote back
    fixture.detectChanges();
    expect(sectionLabels(container)).toEqual(['Offline — 1']);
  });

  it('lists everyone below moderator as online or offline once presence is known', async () => {
    const { container } = await renderMembers([
      member({ userId: '@ada:hs', roomDisplayName: 'Ada', powerLevel: 100 }),
      member({ userId: '@z:hs', roomDisplayName: 'Zoe' }),
      member({ userId: '@a:hs', roomDisplayName: 'Anna' }),
      member({ userId: '@cy:hs', roomDisplayName: 'Cy' }),
    ]);

    expect(sectionMap(container)).toEqual({
      'Admins — 1': ['Ada'],
      'Online — 1': ['Zoe'],
      'Offline — 1': ['Anna'],
      'Members — 1': ['Cy'],
    });
  });

  it('lists everyone below moderator under "Members", unfaded, when no presence is known', async () => {
    // A server with presence off: the SDK still seeds 'offline' for every member.
    const { container } = await renderMembers([
      member({ userId: '@ada:hs', roomDisplayName: 'Ada', powerLevel: 100 }),
      member({ userId: '@bo:hs', roomDisplayName: 'Bo' }),
      member({ userId: '@cy:hs', roomDisplayName: 'Cy' }),
    ]);

    expect(sectionMap(container)).toEqual({
      'Admins — 1': ['Ada'],
      'Members — 2': ['Bo', 'Cy'],
    });
    expect(container.querySelectorAll('.member--offline')).toHaveLength(0);
  });

  it('regroups when presence arrives', async () => {
    const { container, fixture } = await renderMembers([
      member({ userId: '@bo:hs', roomDisplayName: 'Bo' }),
    ]);
    expect(sectionLabels(container)).toEqual(['Members — 1']);

    presenceMap['@bo:hs'] = 'online';
    try {
      presenceRevision.update((n) => n + 1);
      fixture.detectChanges();
      expect(sectionLabels(container)).toEqual(['Online — 1']);
    } finally {
      delete presenceMap['@bo:hs'];
    }
  });

  it('shows a status message under the name, in a taller fixed row', async () => {
    statusMap['@z:hs'] = 'On call this week';
    try {
      const { container } = await renderMembers([
        member({ userId: '@z:hs', roomDisplayName: 'Zoe' }),
        member({ userId: '@cy:hs', roomDisplayName: 'Cy' }),
      ]);

      const rows = [
        ...container.querySelectorAll<HTMLElement>('[data-testid=member-row]'),
      ];
      expect(
        rows[0].querySelector('[data-testid=member-status]')?.textContent,
      ).toBe('On call this week');
      expect(rows[0].style.height).toBe('52px');
      expect(rows[0].getAttribute('aria-label')).toBe(
        'View Zoe, On call this week',
      );
      expect(rows[1].querySelector('[data-testid=member-status]')).toBeNull();
      expect(rows[1].style.height).toBe('44px');
    } finally {
      delete statusMap['@z:hs'];
    }
  });

  it('exposes each role section as a named group for assistive tech', async () => {
    const members = [
      member({ userId: '@ada:hs', roomDisplayName: 'Ada', powerLevel: 100 }),
      member({ userId: '@cy:hs', roomDisplayName: 'Cy', powerLevel: 0 }),
      member({ userId: '@di:hs', roomDisplayName: 'Di', powerLevel: 0 }),
    ];
    const { container } = await renderMembers(members);

    const groups = [...container.querySelectorAll('[role="group"]')].map((g) =>
      g.getAttribute('aria-label'),
    );
    // Count is pluralised, and the visual label is hidden from AT to avoid a double read.
    expect(groups).toEqual(['Admins, 1 member', 'Members, 2 members']);
    expect(
      container
        .querySelector('.members__section-label')
        ?.getAttribute('aria-hidden'),
    ).toBe('true');
  });

  it('labels each section in text alone, the first one closer to the top', async () => {
    const members = [
      member({ userId: '@ada:hs', roomDisplayName: 'Ada', powerLevel: 100 }),
      member({ userId: '@bo:hs', roomDisplayName: 'Bo', powerLevel: 50 }),
      member({ userId: '@cy:hs', roomDisplayName: 'Cy', powerLevel: 0 }),
    ];
    const { container } = await renderMembers(members);

    const labels = [...container.querySelectorAll('.members__section-label')];
    expect(labels).toHaveLength(3);
    expect(labels.map((l) => l.querySelector('trn-icon'))).toEqual([
      null,
      null,
      null,
    ]);
    expect(
      labels.map((l) => l.classList.contains('members__section-label--first')),
    ).toEqual([true, false, false]);
  });
});

describe('MemberListComponent — restyle', () => {
  it('marks group labels for uppercase styling and keeps their text', async () => {
    const { container } = await renderMembers([
      member({ userId: '@a:hs', powerLevel: 100 }),
    ]);

    const label = container.querySelector('.member-group__label');
    expect(label?.textContent?.replace(/\s+/g, ' ').trim()).toBe('Admins — 1');
    expect(label?.classList).toContain('members__section-label');
  });

  it('tints admin and moderator names only', async () => {
    const { container } = await renderMembers([
      member({ userId: '@a:hs', roomDisplayName: 'Ada', powerLevel: 100 }),
      member({ userId: '@m:hs', roomDisplayName: 'Mo', powerLevel: 50 }),
      member({ userId: '@p:hs', roomDisplayName: 'Pat' }),
    ]);

    const nameOf = (text: string) =>
      [...container.querySelectorAll('.member__name')].find(
        (n) => n.textContent?.trim() === text,
      )!;
    expect(nameOf('Ada').classList).toContain('member__name--admin');
    expect(nameOf('Mo').classList).toContain('member__name--moderator');
    expect(nameOf('Pat').className).not.toMatch(/--admin|--moderator/);
  });

  it('tints the owner like an admin', async () => {
    const { container } = await renderMembers([
      member({
        userId: '@o:hs',
        roomDisplayName: 'Olive',
        powerLevel: 100,
        isCreator: true,
      }),
    ]);

    const name = [...container.querySelectorAll('.member__name')].find(
      (n) => n.textContent?.trim() === 'Olive',
    );
    expect(name?.classList).toContain('member__name--admin');
  });

  it('renders rows as the shared panel row, a plain button', async () => {
    const { container } = await renderMembers(MEMBERS);

    const row = container.querySelector('[data-testid=member-row]')!;
    expect(row.tagName).toBe('BUTTON');
    expect(row.getAttribute('type')).toBe('button');
    expect(row.classList).toContain('member');
  });
});

describe('MemberListComponent — filtering', () => {
  const people = [
    member({ userId: '@amelia:hs', roomDisplayName: 'Amelia' }),
    member({ userId: '@bo:hs', roomDisplayName: 'Bo' }),
    member({ userId: '@carla:hs', roomDisplayName: 'Carla' }),
  ];

  /** Type into the filter and let the signal settle. */
  async function filterBy(container: HTMLElement, text: string) {
    const input = container.querySelector<HTMLInputElement>(
      '[data-testid=member-filter]',
    )!;
    input.value = text;
    input.dispatchEvent(new Event('input'));
    TestBed.tick();
  }

  function names(container: HTMLElement): string[] {
    return [...container.querySelectorAll('.member__name')].map(
      (n) => n.textContent?.trim() ?? '',
    );
  }

  it('narrows the list to a name match', async () => {
    const { container } = await renderMembers(people);

    await filterBy(container, 'car');

    expect(names(container)).toEqual(['Carla']);
  });

  it('matches the user id too, which is how you tell two Bos apart', async () => {
    // The two questions a filter answers are different: a reader scanning for someone
    // they can see types the display name, one disambiguating types the id. A
    // name-only filter would return both Bos and answer neither.
    const { fixture, container } = await renderMembers([
      member({ userId: '@bo:hs', roomDisplayName: 'Bo' }),
      member({ userId: '@robert:hs', roomDisplayName: 'Bo' }),
    ]);

    await filterBy(container, 'robert');

    const row = container.querySelector<HTMLElement>('.member');
    expect(container.querySelectorAll('.member').length).toBe(1);
    expect(row?.textContent).toContain('Bo');
    expect(row?.hasAttribute('title')).toBe(false);
    expect(
      fixture.debugElement
        .queryAll(By.directive(TrnTooltip))
        .map((tooltip) => tooltip.nativeElement),
    ).toContain(row);
  });

  it('is case-insensitive on both sides', async () => {
    const { container } = await renderMembers([
      member({ userId: '@a:hs', roomDisplayName: 'AMELIA' }),
    ]);

    await filterBy(container, 'amelia');

    expect(names(container)).toEqual(['AMELIA']);
  });

  it('says so when nothing matches, rather than showing an empty panel', async () => {
    const { container } = await renderMembers(people);

    await filterBy(container, 'nobody here');

    expect(names(container)).toEqual([]);
    expect(
      container.querySelector('[data-testid=member-filter-empty]'),
    ).not.toBeNull();
  });

  it('announces the match count, which windowing makes unreadable otherwise', async () => {
    // The rows outside the scroll window are not in the DOM, so a screen reader cannot
    // count what survived a filter by walking the list. The region is rendered from the
    // start and only its text changes — one created at the moment it has something to say
    // is one the screen reader was not yet watching.
    const { container } = await renderMembers(people);
    const status = container.querySelector(
      '[data-testid=member-filter-status]',
    )!;
    expect(status.textContent?.trim()).toBe('');

    await filterBy(container, 'a');

    expect(status.textContent?.trim()).toBe('2 members match');

    await filterBy(container, 'carla');

    expect(status.textContent?.trim()).toBe('1 member matches');
  });

  it('shows no empty-state message when the room itself is empty', async () => {
    // An unfiltered empty list is the room's business, not the filter's — claiming
    // "no members match that" when nothing was typed would be a lie.
    const { container } = await renderMembers([]);

    expect(
      container.querySelector('[data-testid=member-filter-empty]'),
    ).toBeNull();
  });
});

describe('MemberListComponent — windowing', () => {
  // The component's own geometry, restated so a change to either has to be made twice —
  // deliberately, because these numbers are the contract between the spacer arithmetic and
  // the stylesheet. That they match the RENDERED height is not checkable here (jsdom does
  // no layout); `member-info.spec.mts` measures both in Chromium.
  // Only one section here, so its header is the first one, which sits closer to the top.
  const HEADER_PX = 28;
  const ROW_PX = 44;
  const STATUS_ROW_PX = 52;

  /** Past SMALL_LIST_ROWS (80), so `computeWindow`'s render-everything path is off. */
  function crowd(n: number): MemberSummary[] {
    return Array.from({ length: n }, (_, i) =>
      member({
        userId: `@u${String(i).padStart(4, '0')}:hs`,
        roomDisplayName: `User ${i}`,
      }),
    );
  }

  /** The ResizeObserver watching the scroll host, from the test-setup stub. */
  interface TestRO {
    observed: Set<Element>;
    emit(entries: ResizeObserverEntry[]): void;
  }
  function hostObserver(): TestRO {
    const ro = (
      ResizeObserver as unknown as { instances: TestRO[] }
    ).instances.find((o) =>
      [...o.observed].some((el) => el.matches?.('aside')),
    );
    if (!ro) {
      throw new Error('scroll-host ResizeObserver not found');
    }
    return ro;
  }

  /** Give the panel a real viewport height, which jsdom otherwise reports as 0. */
  function setViewport(container: HTMLElement, height: number) {
    const host = container.querySelector('aside')!;
    hostObserver().emit([
      {
        target: host,
        contentRect: { height } as DOMRectReadOnly,
      } as unknown as ResizeObserverEntry,
    ]);
    TestBed.tick();
  }

  function rowCount(container: HTMLElement): number {
    return container.querySelectorAll('[data-testid=member-row]').length;
  }

  /** The two spacer divs, in order. */
  function spacers(container: HTMLElement): number[] {
    return [...container.querySelectorAll('aside > div[aria-hidden=true]')].map(
      (el) => Number.parseFloat((el as HTMLElement).style.height) || 0,
    );
  }

  beforeEach(() => {
    (ResizeObserver as unknown as { instances: unknown[] }).instances.length =
      0;
  });

  it('renders a short list whole, without paying for windowing', async () => {
    const { container } = await renderMembers(crowd(20));
    setViewport(container, 400);

    expect(rowCount(container)).toBe(20);
    expect(spacers(container)).toEqual([0, 0]);
  });

  it("keeps the spacers out of the flex column's shrinking", async () => {
    // `.members` is a flex COLUMN, so a spacer with only an inline height has
    // `flex-shrink: 1` and an automatic minimum size of zero — the browser collapses both
    // to nothing to fit the rendered rows, and the scrollbar then measures the slice
    // instead of the list. The timeline's windowed scroller carries the same guard.
    // Structural, not visual: jsdom performs no flex layout, so this pins that the class
    // is applied, and the rule behind it lives in the stylesheet.
    const { container } = await renderMembers(crowd(600));
    setViewport(container, 400);

    const pads = container.querySelectorAll('aside > div[aria-hidden=true]');
    expect(pads.length).toBe(2);
    for (const pad of pads) {
      expect(pad.classList.contains('members__pad')).toBe(true);
    }
  });

  it('renders a slice of a crowded room, not all of it', async () => {
    // The failure this exists for: 5,000 members painted 5,000 buttons, each with an
    // avatar. 400px of viewport plus 320px of overscan either side is ~24 rows.
    const { container } = await renderMembers(crowd(600));
    setViewport(container, 400);

    const rendered = rowCount(container);
    expect(rendered).toBeGreaterThan(0);
    expect(rendered).toBeLessThan(60);
  });

  it('keeps the scroll height honest with spacers', async () => {
    // The spacers are what stop the scrollbar from lying: the rendered content plus both
    // spacers must add up to the height the whole list would have had — one header plus
    // 600 rows.
    //
    // What this can and cannot catch, because an earlier version of it caught nothing:
    // it fails on a wrong ROW_PX or a bad slice (checked), and it is algebraically BLIND
    // to HEADER_PX — the bottom spacer is derived from the same total, so the header's
    // height cancels out whatever it is. That number is only checkable against a real
    // cascade, and `member-info.spec.mts` measures it in Chromium.
    const { container } = await renderMembers(crowd(600));
    setViewport(container, 400);

    const [top, bottom] = spacers(container);
    const headerPx = container.querySelectorAll('.members__section-label')
      .length
      ? HEADER_PX
      : 0;
    const renderedPx = rowCount(container) * ROW_PX + headerPx;

    expect(top + renderedPx + bottom).toBe(HEADER_PX + 600 * ROW_PX);
    // And the spacers are actually carrying most of it — the identity above holds
    // trivially when nothing is windowed (0 + everything + 0), so on its own it would
    // pass with windowing switched off.
    expect(top + bottom).toBeGreaterThan(0);
  });

  it('moves the window down as the panel is scrolled', async () => {
    const { container } = await renderMembers(crowd(600));
    setViewport(container, 400);
    const firstAtTop = container
      .querySelector('.member__name')
      ?.textContent?.trim();

    const host = container.querySelector('aside')!;
    setScrollGeometry(host, { scrollTop: 8_000 });
    host.dispatchEvent(new Event('scroll'));
    TestBed.tick();

    const firstAfterScroll = container
      .querySelector('.member__name')
      ?.textContent?.trim();
    expect(firstAfterScroll).not.toBe(firstAtTop);
    // 8000px in at 44px a row is around row 180 — the exact row depends on overscan.
    expect(Number(firstAfterScroll?.replace('User ', ''))).toBeGreaterThan(100);
  });

  it('renders every section a multi-section room has, headers included', async () => {
    // Every other windowing fixture is one flat Member section, which cannot exercise the
    // section-boundary arithmetic at all: with one section `headerIndex` is 0 and
    // `firstRow` is 1, so the guard's two forms differ only when the window ENDS at index
    // 0 — never at a 400px viewport. Real rooms always have at least two sections, and a
    // section dropped at the window's edge leaves the rendered content HEADER_PX shorter
    // than the spacers assume, so the scrollbar drifts as the reader scrolls past it.
    const mixed = [
      ...Array.from({ length: 3 }, (_, i) =>
        member({
          userId: `@admin${i}:hs`,
          roomDisplayName: `Admin ${i}`,
          powerLevel: 100,
        }),
      ),
      ...Array.from({ length: 2 }, (_, i) =>
        member({
          userId: `@mod${i}:hs`,
          roomDisplayName: `Mod ${i}`,
          powerLevel: 50,
        }),
      ),
      ...crowd(200),
    ];
    const { container } = await renderMembers(mixed);
    setViewport(container, 400);

    // The window starts at the top, so all three headers are inside it.
    expect(sectionLabels(container)).toEqual([
      'Admins — 3',
      'Moderators — 2',
      'Members — 200',
    ]);

    const [top, bottom] = spacers(container);
    const renderedPx =
      rowCount(container) * ROW_PX +
      container.querySelectorAll('.members__section-label').length * HEADER_PX;
    expect(top + renderedPx + bottom).toBe(3 * HEADER_PX + 205 * ROW_PX);
  });

  it("renders a section whose header is the window's last row", async () => {
    // The one arrangement that separates the boundary guard's two forms. Flat indices for
    // 3 admins + 2 moderators + members are: 0 Admin header, 1-3 admins, 4 Moderator
    // header, 5-6 moderators, 7 Member header, 8+ members — so the Member header sits at
    // 288..322px. A viewport small enough that 0 + viewport + 320px of overscan lands
    // inside that band makes `endIndex` exactly 7.
    //
    // Testing the first MEMBER row (index 8 > 7) instead of the header (7 > 7 is false)
    // drops the whole section, header included, while `computeWindow` has already counted
    // that header's height as rendered — leaving the content HEADER_PX shorter than the
    // spacers claim.
    const mixed = [
      ...Array.from({ length: 3 }, (_, i) =>
        member({
          userId: `@admin${i}:hs`,
          roomDisplayName: `Admin ${i}`,
          powerLevel: 100,
        }),
      ),
      ...Array.from({ length: 2 }, (_, i) =>
        member({
          userId: `@mod${i}:hs`,
          roomDisplayName: `Mod ${i}`,
          powerLevel: 50,
        }),
      ),
      ...crowd(200),
    ];
    const { container } = await renderMembers(mixed);
    setViewport(container, 1);

    expect(sectionLabels(container)).toContain('Members — 200');

    // And the spacers still account for exactly the whole list.
    const [top, bottom] = spacers(container);
    const renderedPx =
      rowCount(container) * ROW_PX +
      container.querySelectorAll('.members__section-label').length * HEADER_PX;
    expect(top + renderedPx + bottom).toBe(3 * HEADER_PX + 205 * ROW_PX);
  });

  it('keeps a section reachable when its header has scrolled away', async () => {
    // A group whose header is outside the window still renders its rows, and still
    // carries the accessible name — the header is visual, the group's name is not.
    const { container } = await renderMembers(crowd(600));
    setViewport(container, 400);

    const host = container.querySelector('aside')!;
    setScrollGeometry(host, { scrollTop: 8_000 });
    host.dispatchEvent(new Event('scroll'));
    TestBed.tick();

    const group = container.querySelector('.members__section')!;
    expect(group.querySelector('.members__section-label')).toBeNull();
    expect(group.getAttribute('aria-label')).toBe('Members, 600 members');
  });

  it('windows the filtered list, not the full one', async () => {
    const { container } = await renderMembers(crowd(600));
    setViewport(container, 400);

    const input = container.querySelector<HTMLInputElement>(
      '[data-testid=member-filter]',
    )!;
    input.value = 'User 5'; // User 5, 50-59, 500-599 → 111 rows
    input.dispatchEvent(new Event('input'));
    TestBed.tick();

    const [top, bottom] = spacers(container);
    const renderedPx = rowCount(container) * ROW_PX + HEADER_PX;
    expect(top + renderedPx + bottom).toBe(HEADER_PX + 111 * ROW_PX);
    expect(top + bottom).toBeGreaterThan(0);
  });

  describe('rows with a status line', () => {
    // Every third member has a status line, so rows alternate 44, 44, 52px. Known presence
    // puts them all under "Online".
    const ids = Array.from(
      { length: 600 },
      (_, i) => `@m${String(i).padStart(4, '0')}:hs`,
    );
    const heightOf = (i: number) => (i % 3 === 2 ? STATUS_ROW_PX : ROW_PX);

    beforeEach(() => {
      ids.forEach((id, i) => {
        presenceMap[id] = 'online';
        if (i % 3 === 2) statusMap[id] = `status ${i}`;
      });
    });
    afterEach(() => {
      for (const id of ids) {
        delete presenceMap[id];
        delete statusMap[id];
      }
    });

    const people = () =>
      ids.map((userId, i) => member({ userId, roomDisplayName: `M ${i}` }));

    it('keeps the scroll height honest with mixed row heights', async () => {
      const { container } = await renderMembers(people());
      setViewport(container, 400);
      const host = container.querySelector('aside')!;
      setScrollGeometry(host, { scrollTop: 9_000 });
      host.dispatchEvent(new Event('scroll'));
      TestBed.tick();

      const rows = [
        ...container.querySelectorAll<HTMLElement>('[data-testid=member-row]'),
      ];
      const renderedPx = rows.reduce(
        (sum, row) => sum + Number.parseFloat(row.style.height),
        0,
      );
      const header = container.querySelectorAll('.members__section-label')
        .length
        ? HEADER_PX
        : 0;
      const [top, bottom] = spacers(container);
      const total = ids.reduce((sum, _, i) => sum + heightOf(i), HEADER_PX);
      expect(top + renderedPx + header + bottom).toBe(total);
      expect(top).toBeGreaterThan(0);

      // The top spacer stands for exactly the rows above the first rendered one.
      const first = Number(
        rows[0].querySelector('.member__name')?.textContent?.replace('M ', ''),
      );
      const above = Array.from({ length: first }, (_, i) => heightOf(i)).reduce(
        (sum, h) => sum + h,
        HEADER_PX,
      );
      expect(top).toBe(above);
      // And the window holds the row at the scroll offset.
      expect(top).toBeLessThanOrEqual(9_000);
      expect(top + renderedPx + header).toBeGreaterThan(9_000);
    });
  });

  it('groups a 5,000-member room quickly, reading presence once per member', async () => {
    // A server with presence on: everyone reported, a third online, every fifth with a status.
    const states: PresenceState[] = ['online', 'unavailable', 'offline'];
    const peek = vi
      .spyOn(presenceStub, 'peekDetails')
      .mockImplementation((userId: string) => {
        const i = Number(userId.slice(2, 6));
        return {
          state: states[i % 3],
          statusMessage: i % 5 ? '' : `Status ${i}`,
          lastActiveAt: null,
          currentlyActive: i % 3 === 0,
        };
      });
    const tracked = vi.spyOn(presenceStub, 'presenceDetailsFor');
    const big = crowd(5_000);
    const started = performance.now();
    const { container, fixture } = await renderMembers(big);
    setViewport(container, 600);
    const firstRender = performance.now() - started;

    // One read per member, and no per-user signal cached for any of them.
    expect(peek).toHaveBeenCalledTimes(5_000);
    expect(tracked).not.toHaveBeenCalled();
    expect(sectionLabels(container)[0]).toMatch(/^Online/);

    peek.mockClear();
    const again = performance.now();
    presenceRevision.update((n) => n + 1);
    fixture.detectChanges();
    const regroup = performance.now() - again;
    expect(peek).toHaveBeenCalledTimes(5_000);
    // About 100ms and 5ms locally: room for a loaded CI runner, not for a render per member.
    expect(firstRender).toBeLessThan(500);
    expect(regroup).toBeLessThan(250);
    peek.mockRestore();
    tracked.mockRestore();
  });
});
