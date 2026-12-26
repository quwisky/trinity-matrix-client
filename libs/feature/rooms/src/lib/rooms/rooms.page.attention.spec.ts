import { RoomModerationService } from '@trinity/data-access/room-administration';
import { type FactoryProvider, signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { Router } from '@angular/router';
import {
  WORKSPACE_SYSTEM_STATUS,
  WorkspaceBackService,
  type AttentionItem,
} from '@trinity/application/workspace';
import {
  type MemberSummary,
  RoomMembersService,
} from '@trinity/data-access/room-administration';
import {
  TrustVerificationService,
  TrustService,
} from '@trinity/data-access/trust';
import { InvitesService } from '@trinity/data-access/room-library';
import { AccountRuntimeService } from '@trinity/data-access/accounts';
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
import {
  FeatureFlagsService,
  HapticsService,
  MessageGestureSettingsService,
  ShellLayoutService,
} from '@trinity/platform-native';
import { MockComponent, MockProvider, ngMocks } from 'ng-mocks';
import { NEVER, Subject, of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ChannelSidebarComponent } from '../channel-sidebar/channel-sidebar.component';
import { NotificationInboxComponent } from '../inbox/notification-inbox.component';
import { SidebarUserPanelComponent } from '../channel-sidebar/sidebar-user-panel/sidebar-user-panel.component';
import { ShellStatusBarComponent } from '../shell-status-bar/shell-status-bar.component';
import { EncryptionCardComponent } from '../attention/encryption-card.component';
import { MessageListComponent } from '../message-list/message-list.component';
import {
  NO_RAIL_UNREAD_CHATS,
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
import { RoomHeaderComponent } from '../room-header/room-header.component';
import { AttentionActionsService } from '../attention/attention-actions.service';
import {
  ROUTE_PROVIDER,
  ROOM_WIDGETS_STUB,
  SYSTEM_STATUS_PROVIDER,
  setRouteRoom,
  workspacePanelStub,
} from './rooms-page.spec-harness';
import { SessionActionsService } from './session-actions.service';
import { ShellShortcutsService } from './shell-shortcuts.service';
import { ShellStatusService } from './shell-status.service';
import { SpaceActionsService } from './space-actions.service';
import { WorkspaceNavigationService } from '@trinity/application/workspace';
import { roomSummary } from '../testing/room-summary.fixture';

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

const logout = vi.fn();
const listRef = () => ({ close: vi.fn(), closed: new Subject<unknown>() });
const open = vi.fn().mockImplementation(listRef);
const items = signal<readonly AttentionItem[]>([]);
const activeUserId = signal<string | null>('@me:hs');
const accountIds = signal<readonly string[]>(['@me:hs']);
const restarting = signal<ReadonlySet<string>>(new Set());
const restoring = signal(false);

function buildPage() {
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
      {
        provide: WORKSPACE_SYSTEM_STATUS,
        useFactory: () => ({
          ...(SYSTEM_STATUS_PROVIDER as FactoryProvider).useFactory(),
          attention: items,
        }),
      },
      MockProvider(TrnSurfaceService, { open }),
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
        activeUserId,
        accountIds,
        restarting,
        suspended: signal<readonly string[]>([]),
        locked: signal<readonly string[]>([]),
      }),
      MockProvider(AccountRuntimeService, {
        restoringInBackground: () => restoring(),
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
          useValue: { bindSearchFocus: vi.fn() },
        },
        { provide: SessionActionsService, useValue: { logout } },
      ],
      imports: [
        MockComponent(ServerRailComponent),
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

const SIGN_IN: AttentionItem = { kind: 'sign-in-again', accountId: '@me:hs' };
const LIMITED: AttentionItem = { kind: 'limited', message: 'Offline mode' };
const NEEDS_SETUP: AttentionItem = {
  kind: 'encryption',
  prompt: 'needs-setup',
  forecast: false,
};

const announced = (fixture: ComponentFixture<RoomsPage>) =>
  fixture.nativeElement
    .querySelector('[data-testid="attention-announcer"]')
    .textContent.trim();

function pressShield(fixture: ComponentFixture<RoomsPage>) {
  ngMocks
    .output(
      ngMocks.find(fixture.debugElement, SidebarUserPanelComponent),
      'openAttention',
    )
    .emit();
}

/** Every text the live region shows from now on, clears included. */
function record(fixture: ComponentFixture<RoomsPage>): string[] {
  const spoken: string[] = [];
  const region = fixture.nativeElement.querySelector(
    '[data-testid="attention-announcer"]',
  );
  new MutationObserver(() => spoken.push(region.textContent.trim())).observe(
    region,
    { subtree: true, childList: true, characterData: true },
  );
  return spoken;
}

async function nextFrame(fixture: ComponentFixture<RoomsPage>) {
  await new Promise((resolve) => requestAnimationFrame(resolve));
  fixture.detectChanges();
  await fixture.whenStable();
}

describe('RoomsPage attention', () => {
  beforeEach(() => {
    open.mockClear();
    items.set([]);
    activeUserId.set('@me:hs');
    accountIds.set(['@me:hs']);
    restarting.set(new Set());
    restoring.set(false);
  });

  async function shown() {
    const { fixture } = buildPage();
    fixture.detectChanges();
    await fixture.whenStable();
    return fixture;
  }

  async function settle(fixture: ComponentFixture<RoomsPage>) {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  it('shows a locked account its notice in place of the rooms, and the rooms again once unlocked', async () => {
    const { fixture, vm } = buildPage();
    await settle(fixture);
    const page = fixture.nativeElement as HTMLElement;
    expect(page.querySelector('.rooms-workspace')).not.toBeNull();

    vm.lockedHomeserver.set('hs');
    await settle(fixture);

    const notice = page.querySelector('[data-testid="account-locked"]');
    expect(notice?.textContent).toContain('Your account is locked');
    expect(notice?.textContent).toContain('hs has locked this account.');
    // It takes the focus the removed rooms held, which also has it read out.
    expect(document.activeElement).toBe(notice);
    expect(page.querySelector('.rooms-workspace')).toBeNull();
    // The account menu stays, to switch to another account.
    expect(
      ngMocks.find(fixture.debugElement, SidebarUserPanelComponent),
    ).toBeTruthy();

    page
      .querySelector<HTMLElement>('[data-testid="account-locked-sign-out"]')!
      .click();
    expect(logout).toHaveBeenCalledWith('@me:hs');

    vm.lockedHomeserver.set(null);
    await settle(fixture);

    expect(page.querySelector('[data-testid="account-locked"]')).toBeNull();
    expect(page.querySelector('.rooms-workspace')).not.toBeNull();
  });

  it('opens the list with the page injector so its actions resolve', async () => {
    items.set([SIGN_IN]);
    const fixture = await shown();

    pressShield(fixture);
    await vi.waitFor(() => expect(open).toHaveBeenCalledOnce());

    const [component, options] = open.mock.calls[0];
    expect(component.name).toBe('AttentionListComponent');
    expect(options.injector.get(AttentionActionsService)).toBeInstanceOf(
      AttentionActionsService,
    );
  });

  it('opens one list however often it is pressed, and again once it closed', async () => {
    items.set([SIGN_IN]);
    const fixture = await shown();

    pressShield(fixture);
    pressShield(fixture);
    await vi.waitFor(() => expect(open).toHaveBeenCalledOnce());
    pressShield(fixture);
    await new Promise((resolve) => setTimeout(resolve));
    expect(open).toHaveBeenCalledOnce();

    open.mock.results[0].value.closed.next(undefined);
    pressShield(fixture);
    await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(2));
  });

  it('closes the list when the page goes, since dialogs outlive navigation', async () => {
    items.set([SIGN_IN]);
    const fixture = await shown();
    pressShield(fixture);
    await vi.waitFor(() => expect(open).toHaveBeenCalledOnce());
    const ref = open.mock.results[0].value;

    fixture.destroy();

    expect(ref.close).toHaveBeenCalledOnce();
  });

  it('opens the list from the room menu, where a phone has no account bar', async () => {
    items.set([SIGN_IN]);
    const fixture = await shown();

    ngMocks
      .output(ngMocks.find(fixture.debugElement, RoomHeaderComponent), 'action')
      .emit({ type: 'attention' });

    await vi.waitFor(() => expect(open).toHaveBeenCalledOnce());
    expect(open.mock.calls[0][0].name).toBe('AttentionListComponent');
  });

  it('falls back to System status when the list fails to load', async () => {
    items.set([SIGN_IN]);
    const fixture = await shown();
    vi.doMock('../attention/attention-list.component', () => {
      throw new Error('Failed to fetch dynamically imported module');
    });
    try {
      pressShield(fixture);
      const status = TestBed.inject(WORKSPACE_SYSTEM_STATUS);
      await vi.waitFor(() => expect(status.show).toHaveBeenCalledOnce());
      expect(open).not.toHaveBeenCalled();
    } finally {
      vi.doUnmock('../attention/attention-list.component');
    }
  });

  it('projects one encryption card into the list view on screen', async () => {
    const { fixture, inboxView } = buildPage();
    await settle(fixture);
    const cards = (): HTMLElement[] => [
      ...fixture.nativeElement.querySelectorAll('trn-encryption-card'),
    ];
    expect(cards()).toHaveLength(1);
    expect(cards()[0].closest('trn-channel-sidebar')).not.toBeNull();

    inboxView.set(true);
    await settle(fixture);
    await vi.waitFor(() =>
      expect(cards()[0]?.closest('trn-notification-inbox')).toBeTruthy(),
    );
    expect(cards()).toHaveLength(1);
  });

  it('announces a new item once', async () => {
    const fixture = await shown();
    expect(announced(fixture)).toBe('');

    items.set([SIGN_IN]);
    await settle(fixture);
    await vi.waitFor(() =>
      expect(announced(fixture)).toBe('Needs attention: Sign in again'),
    );

    items.set([SIGN_IN, LIMITED]);
    await settle(fixture);
    await vi.waitFor(() =>
      expect(announced(fixture)).toBe(
        'Needs attention: Some features are limited',
      ),
    );

    const spoken = record(fixture);
    items.set([SIGN_IN, LIMITED]);
    await settle(fixture);
    await nextFrame(fixture);
    expect(spoken).toEqual([]);
  });

  it('announces a returning item again, clearing the region first', async () => {
    items.set([LIMITED]);
    const fixture = await shown();
    await vi.waitFor(() =>
      expect(announced(fixture)).toBe(
        'Needs attention: Some features are limited',
      ),
    );
    const spoken = record(fixture);

    items.set([]);
    await settle(fixture);
    items.set([LIMITED]);
    await settle(fixture);
    await vi.waitFor(() =>
      expect(spoken).toEqual([
        '',
        'Needs attention: Some features are limited',
      ]),
    );
  });

  it('announces what is already there at the first render', async () => {
    items.set([SIGN_IN]);
    const fixture = await shown();

    await vi.waitFor(() =>
      expect(announced(fixture)).toBe('Needs attention: Sign in again'),
    );
  });

  it('does not announce again what was announced before the page was left', async () => {
    items.set([SIGN_IN]);
    const fixture = await shown();
    await vi.waitFor(() =>
      expect(announced(fixture)).toBe('Needs attention: Sign in again'),
    );
    fixture.destroy();

    const back = TestBed.createComponent(RoomsPage);
    await settle(back);
    await nextFrame(back);
    expect(announced(back)).toBe('');

    items.set([SIGN_IN, LIMITED]);
    await settle(back);
    await vi.waitFor(() =>
      expect(announced(back)).toBe(
        'Needs attention: Some features are limited',
      ),
    );
  });

  it('does not announce on account switch or for a forecast', async () => {
    accountIds.set(['@me:hs', '@other:hs']);
    const fixture = await shown();

    items.set([{ kind: 'encryption', prompt: 'needs-setup', forecast: true }]);
    await settle(fixture);
    await nextFrame(fixture);
    expect(announced(fixture)).toBe('');

    activeUserId.set('@other:hs');
    items.set([{ kind: 'sliding-sync-lost', accountId: '@other:hs' }]);
    await settle(fixture);
    await nextFrame(fixture);
    expect(announced(fixture)).toBe('');

    items.set([
      { kind: 'sliding-sync-lost', accountId: '@other:hs' },
      { kind: 'sliding-sync-lost', accountId: '@me:hs' },
    ]);
    await settle(fixture);
    await vi.waitFor(() =>
      expect(announced(fixture)).toBe('Needs attention: Faster sync stopped'),
    );
  });

  it('announces the items of an account signed in since, even ones another account has', async () => {
    items.set([NEEDS_SETUP]);
    const fixture = await shown();
    await vi.waitFor(() =>
      expect(announced(fixture)).toBe(
        'Needs attention: Encryption isn’t set up',
      ),
    );
    const spoken = record(fixture);

    accountIds.set(['@me:hs', '@new:hs']);
    await settle(fixture);
    activeUserId.set('@new:hs');
    await settle(fixture);
    await vi.waitFor(() =>
      expect(spoken).toEqual(['', 'Needs attention: Encryption isn’t set up']),
    );
  });

  it('announces the items of an account signed out and in again', async () => {
    items.set([SIGN_IN]);
    const fixture = await shown();
    await vi.waitFor(() =>
      expect(announced(fixture)).toBe('Needs attention: Sign in again'),
    );
    fixture.destroy();

    accountIds.set([]);
    activeUserId.set(null);
    items.set([]);
    TestBed.tick();
    accountIds.set(['@me:hs']);
    activeUserId.set('@me:hs');
    items.set([SIGN_IN]);

    const back = TestBed.createComponent(RoomsPage);
    await settle(back);
    await vi.waitFor(() =>
      expect(announced(back)).toBe('Needs attention: Sign in again'),
    );
  });

  it('does not announce again across a restart', async () => {
    items.set([{ kind: 'sliding-sync-lost', accountId: '@me:hs' }]);
    const fixture = await shown();
    await vi.waitFor(() =>
      expect(announced(fixture)).toBe('Needs attention: Faster sync stopped'),
    );
    const spoken = record(fixture);

    restarting.set(new Set(['@me:hs']));
    accountIds.set([]);
    activeUserId.set(null);
    await settle(fixture);
    accountIds.set(['@me:hs']);
    activeUserId.set('@me:hs');
    restarting.set(new Set());
    await settle(fixture);
    await nextFrame(fixture);
    expect(spoken).toEqual([]);
  });

  it('does not announce on a switch to an account restored after the first render', async () => {
    restoring.set(true);
    const fixture = await shown();
    accountIds.set(['@me:hs', '@late:hs']);
    await settle(fixture);
    restoring.set(false);
    await settle(fixture);

    activeUserId.set('@late:hs');
    items.set([{ kind: 'sliding-sync-lost', accountId: '@late:hs' }]);
    await settle(fixture);
    await nextFrame(fixture);
    expect(announced(fixture)).toBe('');
  });

  it('does not announce on the switch that signing out one of two accounts makes', async () => {
    accountIds.set(['@me:hs', '@other:hs']);
    const fixture = await shown();

    accountIds.set(['@other:hs']);
    activeUserId.set('@other:hs');
    items.set([NEEDS_SETUP]);
    await settle(fixture);
    await nextFrame(fixture);
    expect(announced(fixture)).toBe('');
  });
});
