import { RoomModerationService } from '@trinity/data-access/room-administration';
import { signal } from '@angular/core';
import { BELOW_MEMBERS_QUERY } from '@trinity/util/ui';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import type { InboxRow } from '@trinity/data-access/notifications';
import { Router } from '@angular/router';
import { WorkspaceBackService } from '@trinity/application/workspace';
import {
  type MemberSummary,
  RoomMembersService,
} from '@trinity/data-access/room-administration';
import {
  TrustVerificationService,
  TrustService,
} from '@trinity/data-access/trust';
import { InvitesService } from '@trinity/data-access/room-library';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import {
  IgnoredUsersService,
  IdentityPresenceService,
} from '@trinity/data-access/identity';
import {
  AccountScopeService,
  RoomLibraryService,
  SelectedRoomLibraryService,
  SpaceChildrenService,
  SpacesService,
  type RoomSummary,
} from '@trinity/data-access/room-library';
import { TimelineActionsService } from '@trinity/data-access/timeline';
import {
  TrnAlertService,
  TrnSurfaceService,
  TrnToastService,
} from '@trinity/components/overlay';
import { MediaPipeline } from '@trinity/data-access/media';
import {
  FeatureFlagsService,
  HapticsService,
  MessageGestureSettingsService,
  ShellLayoutService,
} from '@trinity/platform-native';
import { MockComponent, MockProvider } from 'ng-mocks';
import { NEVER, of } from 'rxjs';
import { beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import { ChannelSidebarComponent } from '../channel-sidebar/channel-sidebar.component';
import { NotificationInboxComponent } from '../inbox/notification-inbox.component';
import { SidebarUserPanelComponent } from '../channel-sidebar/sidebar-user-panel/sidebar-user-panel.component';
import { ShellStatusBarComponent } from '../shell-status-bar/shell-status-bar.component';
import { EncryptionCardComponent } from '../attention/encryption-card.component';
import { MessageListComponent } from '../message-list/message-list.component';
import {
  NO_RAIL_UNREAD_CHATS,
  type RailUnreadChat,
  type RailUnreadChats,
} from '../server-rail/rail-unread-chats';
import { ServerRailComponent } from '../server-rail/server-rail.component';
import { TombstoneBannerComponent } from '../tombstone-banner/tombstone-banner.component';
import { IdentityChangeBannerComponent } from '../identity-change/identity-change-banner.component';
import { UnsignedSessionsBannerComponent } from '../unsigned-sessions-banner/unsigned-sessions-banner.component';
import { JoinRequestsBannerComponent } from '../join-requests-banner/join-requests-banner.component';
import { AccountRoutingService } from './account-routing.service';
import { InviteActionsService } from './invite-actions.service';
import { MemberActionsService } from './member-actions.service';
import { MessageActionsService } from './message-actions.service';
import { PaneHandleComponent } from '@trinity/components/navigation-layout';
import { ReadStateService } from './read-state.service';
import { RoomActionsService } from './room-actions.service';
import { RoomShellNavigationService } from './room-shell-navigation.service';
import { RoomSurfaceLifecycle } from './room-surface-lifecycle';
import { RoomShellViewModel } from './room-shell-view-model';
import { RoomsPage } from './rooms.page';
import {
  ROUTE_PROVIDER,
  ROOM_WIDGETS_STUB,
  SHARED_MOCKS,
  panelCommitted,
  SYSTEM_STATUS_PROVIDER,
  RoomsTimelineStub,
  UNREAD_AGGREGATOR_PROVIDER,
  invitesProvider,
  matrixClientProvider,
  setRouteRoom,
  shellFrom,
  workspacePanelStub,
} from './rooms-page.spec-harness';
import { SessionActionsService } from './session-actions.service';
import { ShellShortcutsService } from './shell-shortcuts.service';
import { ShellStatusService } from './shell-status.service';
import { SpaceActionsService } from './space-actions.service';
import { WorkspaceNavigationService } from '@trinity/application/workspace';
import { roomSummary } from '../testing/room-summary.fixture';
import { compileBeforeTests } from '../testing/test-bed';
import { type RenderedRoomSurface } from './room-surface-lifecycle';
import { UserPickerService } from '../user-picker/user-picker.service';
import { QuickSwitcherService } from '../quick-switcher/quick-switcher.service';

const BOB: MemberSummary = {
  userId: '@bob:hs',
  roomDisplayName: 'Bob',
  roomInitial: 'B',
  roomAvatarMxc: null,
  powerLevel: 0,
  isCreator: false,
};

const ROOM: RoomSummary = roomSummary({
  id: '!r:hs',
  accountId: '@me:hs',
  name: 'General',
  memberCount: 2,
});

beforeEach(() => setRouteRoom(null));

compileBeforeTests(() => {
  const { fixture } = buildPage();
  fixture.debugElement.injector
    .get(RoomSurfaceLifecycle)
    .transition({ kind: 'open-members' });
  return fixture;
});

interface BuildOptions {
  /** Render the real space rail instead of a mock, so its entries can be activated. */
  readonly realRail?: boolean;
  readonly routing?: Partial<Record<keyof AccountRoutingService, unknown>>;
  readonly shortcuts?: Partial<Record<keyof ShellShortcutsService, unknown>>;
}

function buildPage({
  realRail = false,
  routing = {},
  shortcuts = {},
}: BuildOptions = {}) {
  const memberActions = { onSelectMember: vi.fn() };
  const inboxView = signal(false);
  const placement = signal<'list' | 'conversation' | 'split'>('split');
  const vm = {
    backLabel: signal<'Back to inbox' | 'Back to rooms'>('Back to rooms'),
    inboxShown: signal(true),
    accountBadges: signal(new Map()),
    accounts: signal([]),
    activeAccountId: signal<string | null>('@me:hs'),
    lockedHomeserver: signal<string | null>(null),
    activeRoom: signal<RoomSummary | null>(ROOM),
    activeRoomIsDirect: signal(false),
    activeSpaceListed: signal(false),
    activeSpacePending: signal(false),
    roomListLoading: signal(false),
    anyRoomUnread: signal(false),
    canConfigureSpace: signal(false),
    canCurateSpace: signal(false),
    roomInvitePermission: signal({ available: false, reasonKey: null }),
    spaceCuratePermission: signal({ available: false, reasonKey: null }),
    spaceInvitePermission: signal({ available: false, reasonKey: null }),
    spaceMembershipPermission: signal({ available: false, reasonKey: null }),
    spaceOrderOwnerName: signal(null),
    defaultSpaceSortMode: signal('recent'),
    filteredRooms: signal<RoomSummary[]>([]),
    members: signal<MemberSummary[]>([BOB]),
    membersView: signal({
      availability: 'coherent' as const,
      current: [BOB],
      stale: null,
    }),
    railSpaces: signal([]),
    railUnreadChats: signal<RailUnreadChats>(NO_RAIL_UNREAD_CHATS),
    railUnread: signal({
      recent: { unread: 0, mentions: 0 },
      home: { unread: 0, mentions: 0 },
      rooms: { unread: 0, mentions: 0 },
      perSpace: {},
    }),
    reauthAccounts: signal([]),
    accountsRestoring: signal(false),
    sidebarTitle: signal('Home'),
    spaceSortMode: signal('recent'),
    spaceSortOverridden: signal(false),
    syncLabel: signal('Connecting…'),
    userAvatarMxc: signal<string | null>(null),
    userId: signal('@me:hs'),
    userInitial: signal('M'),
    userName: signal('Me'),
    userProfile: signal({
      userId: '@me:hs',
      displayName: 'Me',
      avatarMxc: null,
    }),
  };
  const nav = { bindFocus: vi.fn(), releaseOpenRoom: vi.fn() };
  const status = { error: signal<string | null>(null), showError: vi.fn() };

  TestBed.configureTestingModule({
    providers: [
      ROUTE_PROVIDER,
      ROOM_WIDGETS_STUB,
      SYSTEM_STATUS_PROVIDER,
      MockProvider(Router),
      MockProvider(MessageGestureSettingsService, {
        messageSwipe: signal('off'),
      }),
      {
        provide: ShellLayoutService,
        useValue: {
          sidebarWidth: signal(280),
          rightPanelWidth: signal(360),
          sidebarBounds: { min: 240, max: 560 },
          rightPanelBounds: { min: 320, max: 720 },
        },
      },
      MockProvider(HapticsService),
      MockProvider(WorkspaceBackService, { register: () => vi.fn() }),
      MockProvider(RoomLibraryService, {
        selectionAvailability: () => 'available',
        clearMarkedUnread: () => of(void 0),
        createDirectMessage: vi.fn(() => of('!dm:hs')),
      }),
      MockProvider(SpacesService, {
        openSpace: () => of(void 0),
        spaces: signal([]),
      }),
      MockProvider(AccountScopeService, {
        selected: signal(new Set(['@me:hs'])),
        mixing: signal(false),
      }),
      MockProvider(SelectedRoomLibraryService, {
        view: signal({
          accountIds: new Set(['@me:hs']),
          mode: 'active' as const,
          rooms: [ROOM],
          spaces: [],
          spaceChildRoomIdsByAccount: new Map(),
          invitations: [],
        }),
      }),
      MockProvider(InvitesService),
      MockProvider(TimelineActionsService),
      MockProvider(FeatureFlagsService, {
        deferMediaWhileScrolling: signal(false),
        flingPlaceholders: signal(false),
        richTextComposer: signal(false),
      }),
      MockProvider(MatrixClientService, {
        activeUserId: signal<string | null>('@me:hs'),
        accountIds: signal<readonly string[]>(['@me:hs']),
        endedByServer: NEVER,
        restarting: signal<ReadonlySet<string>>(new Set()),
        suspended: signal<readonly string[]>([]),
        locked: signal<readonly string[]>([]),
      }),
      MockProvider(TrustService),
      MockProvider(IdentityPresenceService, {
        presenceFor: () => signal('offline'),
        presenceDetailsFor: () => signal(null),
        revision: signal(0),
        peekDetails: () => null,
      }),
      MockProvider(SpaceChildrenService),
      MockProvider(RoomMembersService),
      MockProvider(RoomModerationService),
      MockProvider(TrustVerificationService),
      MockProvider(IgnoredUsersService, {
        isIgnored: () => false,
        runProjection: () => NEVER,
      }),
      MockProvider(TrnAlertService),
      MockProvider(TrnToastService),
    ],
  });
  TestBed.overrideComponent(RoomsPage, {
    remove: {
      providers: [
        ShellStatusService,
        RoomShellViewModel,
        RoomShellNavigationService,
        MemberActionsService,
        AccountRoutingService,
        InviteActionsService,
        SpaceActionsService,
        RoomActionsService,
        ReadStateService,
        MessageActionsService,
        ShellShortcutsService,
        SessionActionsService,
      ],
      imports: [
        ServerRailComponent,
        ChannelSidebarComponent,
        NotificationInboxComponent,
        SidebarUserPanelComponent,
        PaneHandleComponent,
        MessageListComponent,
        EncryptionCardComponent,
        ShellStatusBarComponent,
        TombstoneBannerComponent,
        IdentityChangeBannerComponent,
        UnsignedSessionsBannerComponent,
        JoinRequestsBannerComponent,
      ],
    },
    add: {
      providers: [
        { provide: ShellStatusService, useValue: status },
        { provide: RoomShellViewModel, useValue: vm },
        { provide: RoomShellNavigationService, useValue: nav },
        {
          provide: WorkspaceNavigationService,
          useValue: {
            activeAccountId: signal<string | null>('@me:hs'),
            activeSpaceId: signal<string | null>(null),
            recentView: signal(true),
            roomsView: signal(false),
            inboxView,
            activeRoomId: signal<string | null>('!r:hs'),
            pane: signal<'list' | 'conversation'>('conversation'),
            placement,
            eventTarget: signal(null),
            ...workspacePanelStub(),
          },
        },
        { provide: MemberActionsService, useValue: memberActions },
        {
          provide: AccountRoutingService,
          useFactory: (surfaces: RoomSurfaceLifecycle) => ({
            onOpenRoomMembers: () =>
              surfaces.transition({ kind: 'toggle-members' }),
            ...routing,
          }),
          deps: [RoomSurfaceLifecycle],
        },
        { provide: InviteActionsService, useValue: {} },
        { provide: SpaceActionsService, useValue: {} },
        { provide: RoomActionsService, useValue: {} },
        { provide: ReadStateService, useValue: {} },
        {
          provide: MessageActionsService,
          useValue: { uploadProgress: signal(null) },
        },
        {
          provide: ShellShortcutsService,
          useValue: { bindSearchFocus: vi.fn(), ...shortcuts },
        },
        { provide: SessionActionsService, useValue: {} },
      ],
      imports: [
        realRail ? ServerRailComponent : MockComponent(ServerRailComponent),
        MockComponent(ChannelSidebarComponent),
        MockComponent(NotificationInboxComponent),
        MockComponent(SidebarUserPanelComponent),
        MockComponent(PaneHandleComponent),
        MockComponent(MessageListComponent),
        MockComponent(EncryptionCardComponent),
        MockComponent(ShellStatusBarComponent),
        MockComponent(TombstoneBannerComponent),
        MockComponent(IdentityChangeBannerComponent),
        MockComponent(UnsignedSessionsBannerComponent),
        MockComponent(JoinRequestsBannerComponent),
      ],
    },
  });
  setRouteRoom('!r:hs');
  return {
    fixture: TestBed.createComponent(RoomsPage),
    vm,
    memberActions,
    inboxView,
    placement,
  };
}

function showSurface(
  shell: ReturnType<typeof shellFrom>,
  surface: RenderedRoomSurface,
): void {
  if (surface.kind === 'thread') {
    shell.surfaces.transition({
      kind: 'open-thread',
      rootEventId: surface.rootEventId,
    });
    return;
  }
  if (
    surface.kind === 'threads' ||
    surface.kind === 'pinned' ||
    surface.kind === 'search'
  ) {
    shell.surfaces.transition({ kind: `open-${surface.kind}` });
    return;
  }
  shell.surfaces.transition({ kind: 'open-members' });
}

describe('RoomsPage rendered right-panel focus', () => {
  it('keeps the rendered roster and its focused row when a row opens member info', () => {
    // Member info is a modal surface over the roster: the row asks for it and the
    // slot keeps the list, so the dialog's focus restore has a row to come back to.
    const { fixture, memberActions } = buildPage();
    fixture.debugElement.injector
      .get(RoomSurfaceLifecycle)
      .transition({ kind: 'open-members' });
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    const row = host.querySelector<HTMLElement>('[data-testid="member-row"]');
    expect(row).not.toBeNull();
    row!.focus();

    row!.click();
    fixture.detectChanges();
    TestBed.tick();

    expect(memberActions.onSelectMember).toHaveBeenCalledWith(BOB);
    expect(host.querySelector('trn-member-info')).toBeNull();
    expect(host.querySelector('[data-testid="member-row"]')).toBe(row);
    expect(document.activeElement).toBe(row);
  });

  it('returns focus to the members toggle when the members drawer X closes it', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === BELOW_MEMBERS_QUERY,
      media: query,
    }));
    try {
      const { fixture } = buildPage();
      fixture.detectChanges();
      const host = fixture.nativeElement as HTMLElement;
      const toggle = host.querySelector<HTMLElement>(
        '[data-testid="toggle-members"]',
      );
      expect(toggle).not.toBeNull();
      toggle!.focus();

      toggle!.click();
      fixture.detectChanges();
      TestBed.tick();
      expect(document.activeElement).not.toBe(toggle);
      const close = host.querySelector<HTMLElement>(
        '[data-testid="close-members"]',
      );
      expect(close).not.toBeNull();

      close!.click();
      fixture.detectChanges();
      TestBed.tick();

      expect(host.querySelector('[data-testid="member-list"]')).toBeNull();
      expect(document.activeElement).toBe(toggle);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  let timelineOpen: Mock;
  let releaseAll: Mock;

  function build() {
    timelineOpen = vi.fn();
    releaseAll = vi.fn();
    TestBed.configureTestingModule({
      providers: [
        RoomsPage,
        ...SHARED_MOCKS,
        MockProvider(RoomLibraryService, {
          selectionAvailability: () => 'available',
          clearMarkedUnread: () => of(void 0),
          // ng-mocks >= 14.18 no longer stubs signal fields; the selected-library
          // projection reads this one.
          rooms: signal<RoomSummary[]>([]),
        }),
        MockProvider(SpacesService, {
          openSpace: () => of(void 0),
          spaces: signal([]),
        }),
        {
          provide: RoomsTimelineStub,
          useFactory: () => {
            const timeline = new RoomsTimelineStub();
            timeline.focusRoom = vi.fn((roomId: string) => {
              timelineOpen(roomId);
              timeline.open(roomId);
            });
            return timeline;
          },
        },
        MockProvider(TimelineActionsService),
        MockProvider(MediaPipeline, { releaseAll }),
        matrixClientProvider(),
        UNREAD_AGGREGATOR_PROVIDER,
        invitesProvider(),
        MockProvider(UserPickerService),
        MockProvider(QuickSwitcherService),
        MockProvider(TrnSurfaceService),
        MockProvider(TrnToastService),
      ],
    });
    return shellFrom();
  }

  it('gives focus back to whatever opened the slot once it empties', async () => {
    // CDK did this for the four dialogs these panels replaced. Without it a keyboard user who
    // opens Threads, reads the list and closes it lands on `<body>` — and in-room search is
    // worse, because it deliberately takes focus when it opens.
    const shell = build();
    setRouteRoom('!r:hs');
    shell.page.closeRightPanel();
    const trigger = document.createElement('button');
    document.body.append(trigger);
    try {
      trigger.focus();

      shell.surfaces.transition({ kind: 'open-threads' });
      await panelCommitted();
      TestBed.tick();
      trigger.blur(); // the panel took focus, then its removal orphans it
      shell.page.clearRightPanel();
      await panelCommitted();
      TestBed.tick();
      TestBed.tick(); // the restore is deferred to after the render that removes the panel

      expect(document.activeElement).toBe(trigger);
    } finally {
      trigger.remove();
    }
  });

  it('leaves focus alone when something else has claimed it', async () => {
    // The room-change handoff, or a DM the panel just opened, has a better idea than a
    // remembered button does — so the restore only fires when the removal orphaned focus.
    const shell = build();
    setRouteRoom('!r:hs');
    shell.page.closeRightPanel();
    await panelCommitted();
    const trigger = document.createElement('button');
    const elsewhere = document.createElement('button');
    document.body.append(trigger, elsewhere);
    try {
      trigger.focus();
      shell.surfaces.transition({ kind: 'open-threads' });
      await panelCommitted();
      TestBed.tick();

      shell.page.clearRightPanel();
      await panelCommitted();
      elsewhere.focus();
      TestBed.tick();
      TestBed.tick();

      expect(document.activeElement).toBe(elsewhere);
    } finally {
      trigger.remove();
      elsewhere.remove();
    }
  });

  it.each<{
    name: string;
    from: RenderedRoomSurface;
    to: RenderedRoomSurface;
    targetTag: 'button' | 'input';
  }>([
    {
      name: 'threads → thread',
      from: { kind: 'threads' },
      to: { kind: 'thread', rootEventId: '$root' },
      targetTag: 'button',
    },
    {
      name: 'members → pinned',
      from: { kind: 'members' },
      to: { kind: 'pinned' },
      targetTag: 'button',
    },
    {
      name: 'search → members',
      from: { kind: 'search' },
      to: { kind: 'members' },
      targetTag: 'input',
    },
  ])(
    'hands focus to the replacement on $name',
    async ({ from, to, targetTag }) => {
      const shell = build();
      setRouteRoom('!r:hs');
      shell.page.closeRightPanel();
      await panelCommitted();
      TestBed.tick();
      const trigger = document.createElement('button');
      const slot = document.createElement('div');
      slot.dataset['rightPanelSlot'] = '';
      document.body.append(trigger, slot);
      try {
        trigger.focus();
        showSurface(shell, from);
        await panelCommitted();
        TestBed.tick();

        const source = document.createElement('button');
        slot.append(source);
        source.focus();
        showSurface(shell, to);
        await panelCommitted();
        source.remove(); // the outgoing panel's render removal orphans focus
        const target = document.createElement(targetTag);
        target.dataset['rightPanelFocus'] = '';
        slot.append(target);
        TestBed.tick();
        TestBed.tick();

        expect(document.activeElement).toBe(target);
      } finally {
        trigger.remove();
        slot.remove();
      }
    },
  );

  it('restores the original external trigger after an inline swap then close', async () => {
    const shell = build();
    setRouteRoom('!r:hs');
    shell.page.closeRightPanel();
    await panelCommitted();
    TestBed.tick();
    const trigger = document.createElement('button');
    const slot = document.createElement('div');
    slot.dataset['rightPanelSlot'] = '';
    document.body.append(trigger, slot);
    try {
      trigger.focus();
      shell.surfaces.transition({ kind: 'open-threads' });
      await panelCommitted();
      TestBed.tick();

      const source = document.createElement('button');
      slot.append(source);
      source.focus();
      shell.surfaces.transition({
        kind: 'open-thread',
        rootEventId: '$root',
      });
      await panelCommitted();
      source.remove();
      const threadClose = document.createElement('button');
      threadClose.dataset['rightPanelFocus'] = '';
      slot.append(threadClose);
      TestBed.tick();
      TestBed.tick();
      expect(document.activeElement).toBe(threadClose);

      shell.page.clearRightPanel();
      await panelCommitted();
      slot.remove();
      TestBed.tick();
      TestBed.tick();

      expect(document.activeElement).toBe(trigger);
    } finally {
      trigger.remove();
      slot.remove();
    }
  });

  it('remembers an outside opener when the wide roster was already open', async () => {
    const shell = build();
    setRouteRoom('!r:hs');
    showSurface(shell, { kind: 'members' });
    await panelCommitted();
    expect(shell.surfaces.renderedSurface()).toEqual({ kind: 'members' });
    TestBed.tick(); // establish the already-rendered roster before its toolbar replacement
    const trigger = document.createElement('button');
    const slot = document.createElement('div');
    slot.dataset['rightPanelSlot'] = '';
    document.body.append(trigger, slot);
    try {
      trigger.focus();
      shell.surfaces.transition({ kind: 'open-threads' });
      await panelCommitted();
      TestBed.tick();

      const threadRow = document.createElement('button');
      slot.append(threadRow);
      threadRow.focus();
      shell.surfaces.transition({
        kind: 'open-thread',
        rootEventId: '$root',
      });
      await panelCommitted();
      threadRow.remove();
      const threadClose = document.createElement('button');
      threadClose.dataset['rightPanelFocus'] = '';
      slot.append(threadClose);
      TestBed.tick();
      TestBed.tick();
      expect(document.activeElement).toBe(threadClose);

      shell.page.clearRightPanel();
      await panelCommitted();
      slot.remove();
      TestBed.tick();
      TestBed.tick();

      expect(document.activeElement).toBe(trigger);
    } finally {
      trigger.remove();
      slot.remove();
    }
  });

  it('remembers a timeline opener beside an open wide roster', async () => {
    const shell = build();
    setRouteRoom('!r:hs');
    showSurface(shell, { kind: 'members' });
    await panelCommitted();
    expect(shell.surfaces.renderedSurface()).toEqual({ kind: 'members' });
    TestBed.tick();
    const slot = document.createElement('div');
    slot.dataset['rightPanelSlot'] = '';
    const timelineTrigger = document.createElement('button');
    slot.append(timelineTrigger);
    document.body.append(slot);
    try {
      timelineTrigger.focus();
      shell.surfaces.transition({
        kind: 'open-thread',
        rootEventId: '$root',
      });
      await panelCommitted();
      TestBed.tick();

      const panel = document.createElement('div');
      panel.dataset['rightPanelSurface'] = '';
      const threadClose = document.createElement('button');
      threadClose.dataset['rightPanelFocus'] = '';
      panel.append(threadClose);
      slot.append(panel);
      threadClose.focus();

      shell.page.clearRightPanel();
      await panelCommitted();
      panel.remove();
      TestBed.tick();
      TestBed.tick();

      expect(document.activeElement).toBe(timelineTrigger);
    } finally {
      slot.remove();
    }
  });

  it('does not steal focus claimed while an inline swap renders', async () => {
    const shell = build();
    setRouteRoom('!r:hs');
    shell.page.closeRightPanel();
    await panelCommitted();
    TestBed.tick();
    const trigger = document.createElement('button');
    const elsewhere = document.createElement('button');
    const slot = document.createElement('div');
    slot.dataset['rightPanelSlot'] = '';
    document.body.append(trigger, elsewhere, slot);
    try {
      trigger.focus();
      shell.surfaces.transition({ kind: 'open-threads' });
      await panelCommitted();
      TestBed.tick();

      const source = document.createElement('button');
      slot.append(source);
      source.focus();
      shell.surfaces.transition({
        kind: 'open-thread',
        rootEventId: '$root',
      });
      await panelCommitted();
      source.remove();
      const target = document.createElement('button');
      target.dataset['rightPanelFocus'] = '';
      slot.append(target);
      elsewhere.focus();
      TestBed.tick();
      TestBed.tick();

      expect(document.activeElement).toBe(elsewhere);
    } finally {
      trigger.remove();
      elsewhere.remove();
      slot.remove();
    }
  });
});

const UNREAD_CHAT: RailUnreadChat = {
  key: '@me:hs\u0000!c:hs',
  selection: { accountId: '@me:hs', roomId: '!c:hs' },
  name: 'Team',
  initial: 'T',
  avatarMxc: null,
  direct: false,
  countLabel: '3',
  accountBadge: null,
  label: 'Team · 3 unread',
  activityTs: 0,
};

describe('RoomsPage rail unread chat focus', () => {
  it('moves focus into the conversation when the activated entry leaves the rail', () => {
    let ready: (() => void) | undefined;
    const onSelectRoomSelection = vi.fn(
      (_selection: unknown, _origin: unknown, onReady?: () => void) => {
        ready = onReady;
      },
    );
    const { fixture, vm } = buildPage({
      realRail: true,
      routing: { onSelectRoomSelection },
    });
    vm.railUnreadChats.set({
      entries: [UNREAD_CHAT],
      overflow: 0,
      overflowEntries: [],
    });
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    const entry = host.querySelector<HTMLElement>(
      '[data-testid="rail-unread-chat"] button',
    )!;
    expect(entry).not.toBeNull();
    entry.focus();
    expect(document.activeElement).toBe(entry);

    entry.click();
    // Workspace opens the chat: the split view stops listing it, then navigation is ready.
    vm.railUnreadChats.set(NO_RAIL_UNREAD_CHATS);
    ready?.();
    fixture.detectChanges();
    TestBed.tick();

    expect(host.querySelector('[data-testid="rail-unread-chat"]')).toBeNull();
    const active = document.activeElement;
    expect(active).not.toBe(document.body);
    expect(active?.isConnected).toBe(true);
    expect(active).toBe(host.querySelector('main'));
    expect(onSelectRoomSelection).toHaveBeenCalledWith(
      UNREAD_CHAT.selection,
      'rail-unread',
      expect.any(Function),
    );
  });

  it('leaves focus alone when something else took it before the chat opened', () => {
    let ready: (() => void) | undefined;
    const { fixture, vm } = buildPage({
      realRail: true,
      routing: {
        onSelectRoomSelection: (
          _selection: unknown,
          _origin: unknown,
          onReady?: () => void,
        ) => {
          ready = onReady;
        },
      },
    });
    vm.railUnreadChats.set({
      entries: [UNREAD_CHAT],
      overflow: 0,
      overflowEntries: [],
    });
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    host
      .querySelector<HTMLElement>('[data-testid="rail-unread-chat"] button')!
      .click();
    const recent = host.querySelector<HTMLElement>(
      '[data-testid="rail-recent"]',
    )!;
    recent.focus();

    vm.railUnreadChats.set(NO_RAIL_UNREAD_CHATS);
    ready?.();
    fixture.detectChanges();
    TestBed.tick();

    expect(document.activeElement).toBe(recent);
  });
});

describe('RoomsPage rendered inbox', () => {
  it('swaps the sidebar list for the inbox, keeping the rail and user panel', async () => {
    const { fixture, inboxView } = buildPage();
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    expect(root.querySelector('trn-channel-sidebar')).not.toBeNull();
    expect(root.querySelector('trn-notification-inbox')).toBeNull();

    inboxView.set(true);
    fixture.detectChanges();
    await vi.dynamicImportSettled(); // the inbox loads on demand
    await fixture.whenStable();
    fixture.detectChanges();

    expect(root.querySelector('trn-channel-sidebar')).toBeNull();
    expect(root.querySelector('trn-notification-inbox')).not.toBeNull();
    expect(root.querySelector('trn-server-rail')).not.toBeNull();
    expect(root.querySelector('trn-sidebar-user-panel')).not.toBeNull();
  });

  it('holds the column with a placeholder until the inbox has loaded', () => {
    const { fixture, inboxView } = buildPage();
    fixture.detectChanges();
    inboxView.set(true);
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;

    const placeholder = root.querySelector('[data-testid="inbox-placeholder"]');
    expect(placeholder?.classList.contains('shell-side__rooms')).toBe(true);
    expect(root.querySelector('trn-channel-sidebar')).toBeNull();
  });

  function inboxFrom(fixture: ComponentFixture<RoomsPage>) {
    return fixture.debugElement.query(By.directive(NotificationInboxComponent))
      .componentInstance as NotificationInboxComponent;
  }

  it('opens the row the inbox emits, at its account and message', async () => {
    const openInboxRow = vi.fn();
    const { fixture, inboxView } = buildPage({ routing: { openInboxRow } });
    inboxView.set(true);
    fixture.detectChanges();
    await vi.dynamicImportSettled(); // the inbox loads on demand
    await fixture.whenStable();
    fixture.detectChanges();
    const row = { eventId: '$e', roomId: '!r:hs', accountId: '@me:hs' };

    inboxFrom(fixture).openRow.emit(row as InboxRow);

    expect(openInboxRow).toHaveBeenCalledExactlyOnceWith(row);
  });

  it('tells the inbox the open room, and hands its switcher to the shell', async () => {
    const openSwitcher = vi.fn();
    const { fixture, inboxView } = buildPage({ shortcuts: { openSwitcher } });
    inboxView.set(true);
    fixture.detectChanges();
    await vi.dynamicImportSettled(); // the inbox loads on demand
    await fixture.whenStable();
    fixture.detectChanges();
    const inbox = inboxFrom(fixture);

    expect(inbox.activeRoomId()).toBe('!r:hs');
    expect(inbox.showSwitcher()).toBe(true);
    inbox.openSwitcher.emit();
    expect(openSwitcher).toHaveBeenCalledTimes(1);
  });

  it('tells the inbox only while a compact Conversation hides its pane', async () => {
    const { fixture, inboxView, placement } = buildPage();
    inboxView.set(true);
    fixture.detectChanges();
    await vi.dynamicImportSettled(); // the inbox loads on demand
    await fixture.whenStable();
    fixture.detectChanges();
    const inbox = inboxFrom(fixture);
    expect(inbox.paneHidden()).toBe(false);

    placement.set('conversation');
    fixture.detectChanges();
    expect(inbox.paneHidden()).toBe(true);

    placement.set('list');
    fixture.detectChanges();
    expect(inbox.paneHidden()).toBe(false);
  });

  it("labels the header back arrow with the view model's label", () => {
    const { fixture, vm } = buildPage();
    vm.backLabel.set('Back to inbox');
    fixture.detectChanges();
    const arrow = (fixture.nativeElement as HTMLElement).querySelector(
      '[data-testid="back-to-rooms"]',
    );

    expect(arrow?.getAttribute('aria-label')).toBe('Back to inbox');
  });
});
