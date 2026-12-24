import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { roomsTranslator } from '../shared/rooms-translator';
import { SidePanelComponent } from '../side-panel/side-panel.component';
import { SidePanelEmptyComponent } from '../side-panel/side-panel-empty.component';
import { AvatarComponent } from '@trinity/components/generic-content';
import {
  type MemberRole,
  type RoomAdministrationAvailability,
  type MemberSummary,
  PolicyListsService,
  memberRole,
} from '@trinity/data-access/room-administration';
import { IdentityPresenceService } from '@trinity/data-access/identity';
import { type PresenceState } from '@trinity/util/matrix';
import { TrnInput } from '@trinity/components/controls';
import { TrnIconComponent } from '@trinity/components/foundations';
import { releaseInputTargetOnDestroy } from '@trinity/components/overlay';
import { TrnTooltip } from '@trinity/components/generic-content';
import {
  buildPrefixSums,
  computeWindow,
  type WindowResult,
} from '../message-list/virtual-window';

/** A member decorated with their live presence, status message and role, for the list. */
interface MemberRow {
  readonly member: MemberSummary;
  readonly presence: PresenceState | null;
  /** The member's status message, or '' for none: a second line under the name. */
  readonly status: string;
  readonly role: MemberRole;
}

/**
 * The list's groups: staff by role, then everyone else by reported presence. `members` holds
 * anyone whose presence the server has not reported, so nobody is called offline, or faded,
 * without evidence.
 */
type SectionKey =
  Exclude<MemberRole, 'member'> | 'online' | 'offline' | 'members';

const SECTION_ORDER: readonly SectionKey[] = [
  'owner',
  'admin',
  'moderator',
  'online',
  'offline',
  'members',
];

/**
 * Row geometry, in pixels.
 *
 * All are fixed by `member-list.component.scss` rather than measured (unlike the
 * timeline's use of this windowing math). `ROW_PX` is 32px of avatar plus 6px of padding
 * either side; the template fixes that border box at 44px for every pointer and density,
 * and at `STATUS_ROW_PX` for a row with a status line. The first group label sits closer
 * to the top than the others. If any measurement
 * changes, the spacers drift and the scrollbar lies; source and rendered-layout specs pin
 * them together.
 */
const HEADER_PX = 36;
const FIRST_HEADER_PX = 28;
const ROW_PX = 44; // member-list.component.scss pins the same 44px for the layout specs
const STATUS_ROW_PX = 52;

/** Group headers name the whole group, so they are plural; the singular names one person. */
const GROUP_LABEL: Record<SectionKey, string> = {
  owner: 'roomSettings.memberList.owners',
  admin: 'roomSettings.memberList.admins',
  moderator: 'roomSettings.memberList.moderators',
  online: 'roomSettings.memberList.online',
  offline: 'roomSettings.memberList.offline',
  members: 'roomSettings.memberList.members',
};

/** Rendered beyond the viewport on each side, so a fast scroll does not show blanks. */
const OVERSCAN_PX = 320;

/**
 * Below this many rows the list renders whole: windowing costs a scroll listener, a resize
 * observer and a prefix-sum array, and only a huge room needs it.
 */
const SMALL_LIST_ROWS = 80;

/** A labelled group of members shown under its own header. */
interface MemberSection {
  readonly key: SectionKey;
  /** Visible header, e.g. "Admins". */
  readonly label: string;
  /** Accessible name for the group landmark, e.g. "Admins, 2 members". */
  readonly ariaLabel: string;
  /** The first group: its header sits closer to the top. */
  readonly first: boolean;
  readonly rows: MemberRow[];
}

/** A section narrowed to what the scroll window actually shows. */
interface WindowedSection extends MemberSection {
  /** Whether the header's own flat index is inside the window. */
  readonly showHeader: boolean;
  /**
   * How many members the section really has, apart from `rows.length` (the window slice):
   * the header's count must not change as the reader scrolls.
   */
  readonly totalRows: number;
}

/** Sort order: online first, then away, then offline (stable within each group). */
const PRESENCE_RANK: Record<PresenceState, number> = {
  online: 0,
  unavailable: 1,
  offline: 2,
};

/** Which group a member is listed under. */
function sectionOf(row: MemberRow): SectionKey {
  if (row.role !== 'member') {
    return row.role;
  }
  if (row.presence === null) {
    return 'members';
  }
  return row.presence === 'offline' ? 'offline' : 'online';
}

/** The member list panel: staff by role, then everyone else as online and offline. */
@Component({
  selector: 'trn-member-list',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('roomSettings')],
  imports: [
    TranslocoDirective,
    SidePanelComponent,
    SidePanelEmptyComponent,
    AvatarComponent,
    TrnIconComponent,
    TrnInput,
    TrnTooltip,
  ],
  templateUrl: './member-list.component.html',
  styleUrl: './member-list.component.scss',
  host: {
    '[class.member-list--settings]': "layout() === 'settings'",
  },
})
export class MemberListComponent {
  private readonly presence = inject(IdentityPresenceService);
  private readonly policyLists = inject(PolicyListsService);
  private readonly translate = roomsTranslator('roomSettings');

  readonly members = input<readonly MemberSummary[]>([]);
  readonly layout = input<'panel' | 'settings'>('panel');
  readonly showPresence = input(true);
  readonly availability = input<RoomAdministrationAvailability>('coherent');
  /** The account whose room this is, when it is not the active one's (room settings). */
  readonly accountId = input<string | null>(null);
  /**
   * Whether this is a direct message. A DM has no owner — both participants sit at power
   * level 100 by the trusted_private_chat preset — so the section is suppressed there.
   */
  readonly direct = input(false);
  /** Shows the titled header with its close button; the settings reuse has no panel to close. */
  readonly showHeader = input(true);
  /** The header's X was clicked — the host closes the panel. */
  readonly dismissed = output<void>();
  /** A member row was clicked — the host opens their info panel. */
  readonly selectMember = output<MemberSummary>();

  /** What the reader typed into the filter, matched against name and user id. */
  protected readonly query = signal('');
  protected readonly rowPx = ROW_PX;
  protected readonly statusRowPx = STATUS_ROW_PX;

  private readonly scrollHost =
    viewChild.required<ElementRef<HTMLElement>>('scrollHost');
  private readonly scrollTop = signal(0);
  private readonly viewportH = signal(0);

  /**
   * Every member decorated with live presence and role. Recomputes when membership,
   * any listed member's presence, or a member's power level changes.
   */
  private readonly rows = computed<MemberRow[]>(() => {
    const show = this.showPresence();
    // One untracked read per member, recomputed when any presence changes: a signal per
    // member would leave a cache entry behind for everyone in every roster opened.
    if (show) this.presence.revision();
    return this.members().map((member) => {
      // Only reported presence counts. The SDK seeds every member as 'offline', so its
      // bare state would file a whole room under "Offline" on a server with presence off.
      const details = show ? this.presence.peekDetails(member.userId) : null;
      return {
        member,
        presence: details?.state ?? null,
        status: details?.statusMessage ?? '',
        role: memberRole(member, { direct: this.direct() }),
      };
    });
  });

  /**
   * The rows the filter admits: name AND user id (the id disambiguates equal display
   * names). Case-folded on both sides; an empty query is not a filter and returns the same
   * array reference.
   */
  private readonly matchingRows = computed<MemberRow[]>(() => {
    const needle = this.query().trim().toLowerCase();
    const rows = this.rows();
    if (!needle) {
      return rows;
    }
    return rows.filter(
      (row) =>
        row.member.roomDisplayName.toLowerCase().includes(needle) ||
        row.member.userId.toLowerCase().includes(needle),
    );
  });

  /** Whether a filter is narrowing the list, for the empty state. */
  protected readonly filtering = computed(() => this.query().trim().length > 0);

  /** Only the reader is here: the panel says so below their own row. */
  protected readonly alone = computed(
    () =>
      this.availability() === 'coherent' &&
      !this.filtering() &&
      this.members().length <= 1,
  );

  /**
   * What the live region says while filtering. Windowing makes it necessary: rows outside
   * the window are not in the DOM, so a screen reader cannot count what is left. Empty
   * while nothing is typed (the group headers report the unfiltered size).
   */
  protected readonly filterStatus = computed(() => {
    if (!this.filtering()) {
      return '';
    }
    const count = this.matchingRows().length;
    return this.translate()('roomSettings.memberList.matches', { count });
  });

  /**
   * Members grouped into sections: owners, admins and moderators by role, then everyone else as
   * online and offline; empty sections are dropped. The incoming list is name-sorted and both
   * sorts are stable, so members stay alphabetical within each presence group.
   */
  readonly sections = computed<MemberSection[]>(() => {
    const rows = this.matchingRows();
    const tr = this.translate();
    return SECTION_ORDER.map((key) => {
      const sectionRows = rows
        .filter((row) => sectionOf(row) === key)
        .sort(
          (a, b) =>
            (a.presence === null ? 3 : PRESENCE_RANK[a.presence]) -
            (b.presence === null ? 3 : PRESENCE_RANK[b.presence]),
        );
      const label = tr(GROUP_LABEL[key]);
      return {
        key,
        label,
        ariaLabel: tr('roomSettings.memberList.sectionLabel', {
          label,
          count: sectionRows.length,
        }),
        first: false,
        rows: sectionRows,
      };
    })
      .filter((section) => section.rows.length > 0)
      .map((section, index) => ({ ...section, first: index === 0 }));
  });

  /**
   * The flat row order the windowing math sees: each section's header, then its members
   * (`computeWindow` takes one `ids` array). Headers are rows too: leaving them out shifts
   * the spacers by `HEADER_PX` at every group boundary, compounding down a long list.
   */
  private readonly flatIds = computed<string[]>(() => {
    const ids: string[] = [];
    for (const section of this.sections()) {
      ids.push(`header:${section.key}`);
      for (const row of section.rows) {
        ids.push(`member:${row.member.userId}`);
      }
    }
    return ids;
  });

  /**
   * Heights by id: fixed from CSS rather than measured, so no `ResizeObserver` per row.
   * `estimate` covers one-line member rows; headers and rows with a status line are named.
   */
  private readonly heights = computed(() => {
    const measured = new Map<string, number>();
    for (const section of this.sections()) {
      measured.set(
        `header:${section.key}`,
        section.first ? FIRST_HEADER_PX : HEADER_PX,
      );
      for (const row of section.rows) {
        if (row.status) {
          measured.set(`member:${row.member.userId}`, STATUS_ROW_PX);
        }
      }
    }
    return { measured, estimate: ROW_PX };
  });

  private readonly prefix = computed(() =>
    buildPrefixSums(this.flatIds(), this.heights()),
  );

  private readonly windowResult = computed<WindowResult>(() =>
    computeWindow(
      {
        ids: this.flatIds(),
        heights: this.heights(),
        scrollTop: this.scrollTop(),
        viewportHeight: this.viewportH(),
        overscanPx: OVERSCAN_PX,
        // Never: `pinBottom` is the timeline's "follow the newest message", meaningless for a roster.
        pinBottom: false,
        smallListThreshold: SMALL_LIST_ROWS,
        enabled: true,
      },
      this.prefix(),
    ),
  );

  /** Height of the spacer standing in for the rows scrolled off the top. */
  protected readonly topPadPx = computed(() => this.windowResult().topPadPx);
  /** Height of the spacer standing in for the rows below the window. */
  protected readonly bottomPadPx = computed(
    () => this.windowResult().bottomPadPx,
  );

  /**
   * The sections as rendered: only those overlapping the window, each sliced to it. A
   * section whose header scrolled away still renders its `role="group"` and name: the
   * header is visual, the accessible name is not.
   */
  protected readonly windowedSections = computed<WindowedSection[]>(() => {
    const { startIndex, endIndex } = this.windowResult();
    if (endIndex < 0) {
      return [];
    }
    const windowed: WindowedSection[] = [];
    let cursor = 0;
    for (const section of this.sections()) {
      const headerIndex = cursor;
      const firstRow = cursor + 1;
      const lastRow = cursor + section.rows.length;
      cursor = lastRow + 1;
      // `headerIndex`, not `firstRow`, on the right: the header is a row in the flat index
      // and `computeWindow` already counted its height. Testing the first MEMBER would drop
      // a section whose header is the window's last index, leaving content HEADER_PX short.
      if (lastRow < startIndex || headerIndex > endIndex) {
        continue; // entirely outside the window — the spacers stand in for it
      }
      windowed.push({
        ...section,
        totalRows: section.rows.length,
        showHeader: headerIndex >= startIndex,
        rows: section.rows.slice(
          Math.max(0, startIndex - firstRow),
          Math.max(0, endIndex - firstRow + 1),
        ),
      });
    }
    return windowed;
  });

  constructor() {
    // Closed after a press or key inside it, the roster would otherwise stay in memory,
    // detached, as the CDK's last input target until the next one.
    releaseInputTargetOnDestroy();
    this.policyLists.runProjection().pipe(takeUntilDestroyed()).subscribe();
    // The viewport height is an input to the window, so watch it: the panel shares the
    // right-hand slot and is resized by the split-pane drag as well as the window.
    const host = this.scrollHost;
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(([entry]) =>
        this.viewportH.set(entry.contentRect.height),
      );
      afterNextRender(
        () => {
          const el = host().nativeElement;
          this.viewportH.set(el.clientHeight);
          observer.observe(el);
        },
        { injector: inject(Injector) },
      );
      inject(DestroyRef).onDestroy(() => observer.disconnect());
    }
  }

  /**
   * Whether a ban list the account watches names this member. Asked per rendered row only:
   * the list is windowed, and the service remembers each member's answer until a rule changes.
   */
  protected isOnBanList(userId: string): boolean {
    return this.policyLists.matchUser(userId, this.accountId()) !== null;
  }

  /** The user ID, and for a marked row what its shield means. */
  protected rowTooltip(row: MemberRow): string {
    const userId = row.member.userId;
    return this.isOnBanList(userId)
      ? this.translate()('roomSettings.memberList.onBanListTooltip', { userId })
      : userId;
  }

  protected rowLabel(row: MemberRow): string {
    const text = this.translate();
    const name = row.member.roomDisplayName;
    const label = row.status
      ? text('roomSettings.memberList.viewWithStatus', {
          name,
          status: row.status,
        })
      : text('roomSettings.memberList.view', { name });
    return this.isOnBanList(row.member.userId)
      ? text('roomSettings.memberList.viewOnBanList', { label })
      : label;
  }

  protected onScroll(): void {
    this.scrollTop.set(this.scrollHost().nativeElement.scrollTop);
  }

  /**
   * Take the filter's new value and go back to the top of the results. Without the reset
   * the browser clamps `scrollTop` to the shorter maximum, landing the reader at the END of
   * the matches. The timeline's windowed list resets the same way.
   */
  protected onQuery(value: string): void {
    this.query.set(value);
    this.scrollTop.set(0);
    this.scrollHost().nativeElement.scrollTop = 0;
  }
}
