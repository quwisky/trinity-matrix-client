import {
  RoomSettingsService,
  RoomAliasesService,
} from '@trinity/data-access/room-administration';
import { PublicRoomsService } from '@trinity/data-access/discovery';
import {
  SHARED_MOCKS,
  RoomsTimelineStub,
  UNREAD_AGGREGATOR_PROVIDER,
  matrixClientProvider,
  flushPanelJump,
  invitesProvider,
  selectedRoomLibraryProvider,
  routeQuery,
  setRouteRoom,
  settleWorkspace,
  shellFrom,
} from './rooms-page.spec-harness';
import { signal, type WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import {
  MediaPipeline,
  type StagedMediaReference,
} from '@trinity/data-access/media';
import { RoomNotificationsService } from '@trinity/data-access/notifications';
import {
  RoomLibraryService,
  RoomReadinessService,
  SpacesService,
  AccountScopeService,
  SpaceChildrenService,
  type RoomSummary,
  type SpaceSummary,
} from '@trinity/data-access/room-library';
import { ConversationRuntime } from '@trinity/data-access/timeline';
import {
  TrnAlertService,
  TrnSurfaceService,
  TrnToastService,
} from '@trinity/components/overlay';
import { MockProvider } from 'ng-mocks';
import { Subject, of, throwError } from 'rxjs';
import { expect, it, type Mock, vi } from 'vitest';
import { RoomsPage } from './rooms.page';
import { UserPickerService } from '../user-picker/user-picker.service';
import { RoomSettingsComponent } from '../room-settings/room-settings.component';
import { RoomDirectoryComponent } from '../room-directory/room-directory.component';
import { QuickSwitcherService } from '../quick-switcher/quick-switcher.service';
import { JumpToDateService } from '../jump-to-date/jump-to-date.service';
import { roomSummary } from '../testing/room-summary.fixture';
import { provideLocaleStub } from '@trinity/runtime/i18n-testing';

// The open room is the URL now, and the route the store reads outlives any one TestBed —
// it is one stream in the harness, shared by every test in this file. Without this reset a
// test that opens a room hands it to the next one, where "no room is open" then silently
// asserts against the previous test's room.
beforeEach(() => setRouteRoom(null));

describe('RoomsPage panels, pins and media', () => {
  let toastShow: Mock;
  let setNotifyMode: Mock;
  let leaveRoom: Mock;
  let alertConfirm: Mock;
  let dialogOpen: Mock;
  let roomsSignal: WritableSignal<RoomSummary[]>;
  let editableFields: Mock;
  let currentAccess: Mock;
  let canManageAliases: Mock;
  let parentSpaceIds: Mock;
  let railSpacesSignal: ReturnType<typeof signal<SpaceSummary[]>>;
  let supportsRestricted: Mock;
  let canCurate: Mock;
  let createSpace: Mock;
  let addExistingRoom: Mock;
  let currentIdentity: Mock;
  let joinPublicRoom: Mock;
  let markReadFn: Mock;
  let setMarkedUnreadFn: Mock;
  let clearMarkedUnreadFn: Mock;
  let waitForRoom: Mock;

  function build() {
    toastShow = vi.fn();
    setNotifyMode = vi.fn(() => of(undefined));
    leaveRoom = vi.fn(() => of(undefined));
    alertConfirm = vi.fn(() => of(true));
    dialogOpen = vi.fn(() => of(null));
    roomsSignal = signal<RoomSummary[]>([]);
    editableFields = vi.fn(() => ({
      name: true,
      topic: false,
      avatar: false,
      joinRule: false,
      history: false,
    }));
    currentAccess = vi.fn(() => ({
      joinRule: 'invite',
      historyVisibility: 'shared',
      allowedSpaceIds: [] as string[],
    }));
    parentSpaceIds = vi.fn(() => [] as string[]);
    railSpacesSignal = signal<SpaceSummary[]>([]);
    supportsRestricted = vi.fn(() => false);
    canCurate = vi.fn(() => true);
    createSpace = vi.fn(() => of('!new-space:hs'));
    addExistingRoom = vi.fn(() => of(undefined));
    currentIdentity = vi.fn(() => ({
      name: '',
      topic: '',
      avatarMxc: null as string | null,
    }));
    canManageAliases = vi.fn(() => false);
    joinPublicRoom = vi.fn(() => of('!new:hs'));
    markReadFn = vi.fn(() => of(undefined));
    setMarkedUnreadFn = vi.fn(() => of(undefined));
    clearMarkedUnreadFn = vi.fn(() => of(void 0));
    waitForRoom = vi.fn(() => of(void 0));
    TestBed.configureTestingModule({
      providers: [
        provideLocaleStub(),
        RoomsPage,
        ...SHARED_MOCKS,
        selectedRoomLibraryProvider(),
        MockProvider(RoomLibraryService, {
          selectionAvailability: () => 'available',
          leave: leaveRoom,
          rooms: roomsSignal,
          directRoomIds: signal<ReadonlySet<string>>(new Set()).asReadonly(),
          markRead: markReadFn,
          setMarkedUnread: setMarkedUnreadFn,
          clearMarkedUnread: clearMarkedUnreadFn,
        }),
        MockProvider(RoomReadinessService, { waitForRoom }),
        MockProvider(RoomSettingsService, {
          editableFields,
          currentAccess,
          supportsRestricted,
          currentIdentity,
        }),
        MockProvider(RoomAliasesService, { canManageAliases }),
        MockProvider(PublicRoomsService, { join: joinPublicRoom }),
        MockProvider(SpacesService, {
          openSpace: () => of(void 0),
          parentSpaceIds,
          spaces: railSpacesSignal,
          createSpace,
        }),
        // Account routing reads both signals. ng-mocks does not invent signal members, so
        // an unstubbed one arrives as `undefined` when this block flushes effects.
        MockProvider(AccountScopeService, {
          mixing: signal(false),
          selected: signal(new Set(['@me:hs'])),
        }),
        MockProvider(SpaceChildrenService, { canCurate, addExistingRoom }),
        MockProvider(TrnAlertService, { confirm$: alertConfirm }),
        MockProvider(MediaPipeline),
        matrixClientProvider(),
        UNREAD_AGGREGATOR_PROVIDER,
        invitesProvider(),
        MockProvider(UserPickerService),
        MockProvider(QuickSwitcherService),
        MockProvider(JumpToDateService),
        MockProvider(TrnSurfaceService, { openAndWait$: dialogOpen }),
        MockProvider(TrnToastService, { show: toastShow }),
        MockProvider(RoomNotificationsService, {
          setModeForAccounts: setNotifyMode,
        }),
      ],
    });
    return shellFrom();
  }

  it('opens Room settings with an immutable Account-and-Room target', async () => {
    const shell = build();
    roomsSignal.set([
      roomSummary({
        id: '!r:hs',
        accountId: '@me:hs',
        name: 'General',
        topic: 'The topic',
        memberCount: 2,
      }),
    ]);
    setRouteRoom('!r:hs'); // the open room comes from /rooms/:roomId now
    await settleWorkspace();
    shell.rooms.onOpenRoomSettings();
    await vi.dynamicImportSettled();

    expect(editableFields).not.toHaveBeenCalled();
    expect(currentAccess).not.toHaveBeenCalled();
    expect(canManageAliases).not.toHaveBeenCalled();
    expect(dialogOpen).toHaveBeenCalledWith(RoomSettingsComponent, {
      ariaLabel: 'Room settings',
      autoFocus: '[data-autofocus]',
      dismissGuard: expect.any(Function),
      inputs: {
        accountId: '@me:hs',
        roomId: '!r:hs',
        roomDisplayName: 'General',
        parentSpaces: [],
        direct: false,
      },
    });
  });

  it('opens room settings once when it is requested twice before it loads', async () => {
    const shell = build();
    roomsSignal.set([
      roomSummary({ id: '!r:hs', accountId: '@me:hs', name: 'General' }),
    ]);
    setRouteRoom('!r:hs');
    await settleWorkspace();

    shell.rooms.onOpenRoomSettings();
    shell.rooms.onOpenRoomSettings();
    await vi.dynamicImportSettled();

    expect(
      dialogOpen.mock.calls.filter(([c]) => c === RoomSettingsComponent),
    ).toHaveLength(1);
  });

  it('does not open room settings for a room the user left while it loaded', async () => {
    const shell = build();
    roomsSignal.set([
      roomSummary({ id: '!r:hs', accountId: '@me:hs', name: 'General' }),
      roomSummary({ id: '!other:hs', accountId: '@me:hs', name: 'Other' }),
    ]);
    setRouteRoom('!r:hs');
    await settleWorkspace();

    shell.rooms.onOpenRoomSettings();
    setRouteRoom('!other:hs');
    await settleWorkspace();
    await vi.dynamicImportSettled();

    expect(dialogOpen).not.toHaveBeenCalledWith(
      RoomSettingsComponent,
      expect.anything(),
    );
  });

  it('opens room settings at the given section', async () => {
    const shell = build();
    roomsSignal.set([
      roomSummary({ id: '!r:hs', accountId: '@me:hs', name: 'General' }),
    ]);
    setRouteRoom('!r:hs');
    await settleWorkspace();
    shell.rooms.onOpenRoomSettings('members');
    await vi.dynamicImportSettled();

    expect(dialogOpen).toHaveBeenCalledWith(
      RoomSettingsComponent,
      expect.objectContaining({
        inputs: expect.objectContaining({ initialSection: 'members' }),
      }),
    );
  });

  it('opens Room settings without choosing a placement of its own', async () => {
    const shell = build();
    roomsSignal.set([
      roomSummary({
        id: '!r:hs',
        accountId: '@me:hs',
        name: 'General',
        topic: 'The topic',
        memberCount: 2,
      }),
    ]);
    setRouteRoom('!r:hs'); // the open room comes from /rooms/:roomId now
    await settleWorkspace();
    shell.rooms.onOpenRoomSettings();
    await vi.dynamicImportSettled();

    expect(dialogOpen).toHaveBeenCalledWith(
      RoomSettingsComponent,
      expect.not.objectContaining({ placement: expect.anything() }),
    );
  });

  it('opens the room directory and selects a room joined from it', async () => {
    const shell = build();
    vi.mocked(TestBed.inject(Router).navigate).mockResolvedValueOnce(true);
    dialogOpen.mockReturnValue(
      of({
        accountId: '@me:hs',
        roomId: '!joined:hs',
        isSpace: false,
      }),
    );

    shell.rooms.onExploreRooms();

    await vi.dynamicImportSettled();

    expect(dialogOpen).toHaveBeenCalledWith(RoomDirectoryComponent, {
      autoFocus: '[data-autofocus]',
      inputs: { accountId: '@me:hs' },
    });
    expect(waitForRoom).toHaveBeenCalledWith('@me:hs', '!joined:hs');
    await vi.waitFor(() =>
      expect(shell.store.activeRoomId()).toBe('!joined:hs'),
    );
    expect(shell.store.roomsView()).toBe(true); // listed in the Rooms view
    expect(shell.store.activeSpaceId()).toBeNull();
    expect(shell.store.pane()).toBe('conversation');
  });

  it('selects a space joined from the directory in the rail', async () => {
    const shell = build();
    dialogOpen.mockReturnValue(
      of({
        accountId: '@me:hs',
        roomId: '!space:hs',
        isSpace: true,
      }),
    );

    shell.rooms.onExploreRooms();

    await vi.dynamicImportSettled();

    expect(waitForRoom).toHaveBeenCalledWith('@me:hs', '!space:hs');
    await vi.waitFor(() =>
      expect(shell.store.activeSpaceId()).toBe('!space:hs'),
    ); // onSelectSpace ran
    expect(shell.store.activeRoomId()).toBeNull(); // no room opened
  });

  it('does not select a room when the directory is dismissed', async () => {
    const shell = build();
    dialogOpen.mockReturnValue(of(null));

    shell.rooms.onExploreRooms();

    await vi.dynamicImportSettled();

    expect(shell.store.activeRoomId()).toBeNull();
  });

  it('joins and opens the successor room from the tombstone banner', async () => {
    const shell = build();

    shell.rooms.onGoToUpgradedRoom('!old:hs');
    await settleWorkspace();

    expect(joinPublicRoom).toHaveBeenCalledWith('@me:hs', '!old:hs');
    expect(shell.store.roomsView()).toBe(true); // surfaced in the Rooms view, not opened invisibly
    expect(shell.store.activeRoomId()).toBe('!new:hs'); // onSelectRoom ran with the joined id
  });

  // The room opens for the Account that opened Room settings, even when
  // another Account became active while the dialog was open.
  it('joins a room chosen in Room settings for the Account that opened them', async () => {
    const shell = build();
    roomsSignal.set([
      roomSummary({
        id: '!r:hs',
        accountId: '@me:hs',
        name: 'General',
        topic: 'The topic',
        memberCount: 2,
      }),
    ]);
    setRouteRoom('!r:hs');
    await settleWorkspace();
    dialogOpen.mockReturnValue(
      of({ accountId: '@alt:hs', roomId: '!next:hs' }),
    );

    shell.rooms.onOpenRoomSettings();

    await vi.dynamicImportSettled();
    await settleWorkspace();

    expect(joinPublicRoom).toHaveBeenCalledWith('@alt:hs', '!next:hs');
  });

  it('marks a room read via RoomLibraryService', () => {
    const shell = build();
    shell.readState.onMarkRead({ roomId: '!r:hs', accountIds: ['@me:hs'] });
    expect(markReadFn).toHaveBeenCalledWith('!r:hs', '@me:hs');
  });

  // A row merged from two accounts carries the loudest unread of the two, so acking only
  // one would leave a badge the user has no way to clear.
  it('acks every account joined to a merged row', () => {
    const shell = build();

    shell.readState.onMarkRead({
      roomId: '!r:hs',
      accountIds: ['@me:hs', '@alt:hs', '@me:hs'],
    });

    expect(markReadFn).toHaveBeenCalledTimes(2);
    expect(markReadFn).toHaveBeenCalledWith('!r:hs', '@me:hs');
    expect(markReadFn).toHaveBeenCalledWith('!r:hs', '@alt:hs');
  });

  it('tells the user when flagging a room fails', () => {
    // The service rolls its optimistic overlay back on failure, so without this the row
    // simply un-flags itself and the user is left thinking the click missed.
    const shell = build();
    setMarkedUnreadFn.mockReturnValue(throwError(() => new Error('nope')));

    shell.readState.onMarkUnread({ roomId: '!r:hs', accountIds: ['@me:hs'] });

    expect(toastShow).toHaveBeenCalledWith(
      expect.stringContaining('Could not mark the room unread.'),
      expect.objectContaining({ variant: 'danger' }),
    );
  });

  it('flags a room on every account joined to a merged row', () => {
    const shell = build();

    shell.readState.onMarkUnread({
      roomId: '!r:hs',
      accountIds: ['@me:hs', '@alt:hs'],
    });

    expect(setMarkedUnreadFn).toHaveBeenCalledWith('!r:hs', true, '@me:hs');
    expect(setMarkedUnreadFn).toHaveBeenCalledWith('!r:hs', true, '@alt:hs');
  });

  it('flags on the exact account named by a single-account row', () => {
    const shell = build();

    shell.readState.onMarkUnread({
      roomId: '!r:hs',
      accountIds: ['@me:hs'],
    });

    expect(setMarkedUnreadFn).toHaveBeenCalledTimes(1);
    expect(setMarkedUnreadFn).toHaveBeenCalledWith('!r:hs', true, '@me:hs');
  });

  it('clears the flag whenever a room is opened, however it was opened', async () => {
    // The clear is wired to the room BECOMING OPEN rather than to the focus-gated ack, so
    // every opener goes through it — a permalink hop included, and equally a notification
    // tap or a pasted link, neither of which calls `onSelectRoom` at all.
    //
    // Flushed between the two: opening is a navigation now, and two navigations issued in
    // one tick coalesce in the real router as well, so a room that was never actually
    // shown is not a room that was opened.
    const shell = build();

    shell.nav.onSelectRoom({ roomId: '!r:hs', accountId: '@me:hs' });
    await settleWorkspace();
    shell.nav.onSelectRoom(
      { roomId: '!h:hs', accountId: '@me:hs' },
      'room-hop',
    );
    await settleWorkspace();

    expect(clearMarkedUnreadFn).toHaveBeenCalledWith('!r:hs');
    expect(clearMarkedUnreadFn).toHaveBeenCalledWith('!h:hs');
  });

  // The half `onSelectRoom` cannot cover, and the reason the clear moved: these arrive as
  // a URL change with no call into the shell at all.
  it('clears the flag for a room opened by URL alone', async () => {
    const shell = build();

    setRouteRoom('!tapped:hs');
    await settleWorkspace();

    expect(shell.store.activeRoomId()).toBe('!tapped:hs');
    expect(clearMarkedUnreadFn).toHaveBeenCalledWith('!tapped:hs');
  });

  it('applies a notification level on every account joined to a merged row', () => {
    const shell = build();

    shell.readState.onSetNotifyMode({
      roomId: '!r:hs',
      mode: 'mute',
      accountIds: ['@me:hs', '@alt:hs'],
    });

    expect(setNotifyMode).toHaveBeenCalledWith('!r:hs', 'mute', [
      '@me:hs',
      '@alt:hs',
    ]);
  });

  // Acked per owning account rather than through one bulk call: in the mixed view the
  // header button is offered for rooms belonging to accounts other than the active one,
  // and acking those through the active client would silently do nothing.
  it('marks every unread visible room read on its own account', () => {
    const shell = build();
    const unreadRoom = (
      id: string,
      accountId: string,
      hasUnread: boolean,
    ): RoomSummary =>
      roomSummary({
        id,
        accountId,
        accountIds: [accountId],
        name: id,
        initial: 'X',
        memberCount: 2,
        unreadCount: hasUnread ? 3 : 0,
        hasUnread,
      });
    roomsSignal.set([
      unreadRoom('!a:hs', '@me:hs', true),
      unreadRoom('!b:hs', '@me:hs', false),
      unreadRoom('!c:hs', '@alt:hs', true),
    ]);

    shell.readState.onMarkAllRead();

    expect(markReadFn).toHaveBeenCalledWith('!a:hs', '@me:hs');
    expect(markReadFn).toHaveBeenCalledWith('!c:hs', '@alt:hs');
    expect(markReadFn).not.toHaveBeenCalledWith('!b:hs', expect.anything());
  });

  it('marks read a room that is flagged but has no unread count', () => {
    // The header button selects on hasUnread, which now includes the flag. Narrowing it
    // to a notification count would leave the button offering to clear a row it skips.
    const shell = build();
    const flagged = (id: string): RoomSummary =>
      roomSummary({
        id,
        accountId: '@me:hs',
        name: id,
        initial: 'X',
        memberCount: 2,
        hasUnread: true,
        markedUnread: true,
      });
    roomsSignal.set([flagged('!f:hs')]);

    shell.readState.onMarkAllRead();

    expect(markReadFn).toHaveBeenCalledWith('!f:hs', '@me:hs');
  });

  it('marks read on every account of a merged row', () => {
    // Mirrors the ⋮ path: acking only the winning account leaves a merged row unread
    // with the header button still offering to clear it, forever.
    const shell = build();
    const merged: RoomSummary = roomSummary({
      id: '!m:hs',
      accountId: '@me:hs',
      accountIds: ['@me:hs', '@alt:hs'],
      name: 'merged',
      initial: 'M',
      memberCount: 2,
      hasUnread: true,
      markedUnread: true,
    });
    roomsSignal.set([merged]);

    shell.readState.onMarkAllRead();

    expect(markReadFn).toHaveBeenCalledWith('!m:hs', '@me:hs');
    expect(markReadFn).toHaveBeenCalledWith('!m:hs', '@alt:hs');
  });

  it('opens the threads-list panel for the active room', async () => {
    const shell = build();
    setRouteRoom('!r:hs');
    await settleWorkspace();

    shell.messages.openThreadsList();
    await settleWorkspace();

    expect(routeQuery().get('panel')).toBe('threads');
    // The slot itself, not a spy on a service that no longer exists: the shell's one
    // right-hand slot IS the presentation now, so this is what the user sees. Asserting a
    // call would still pass if the value never reached the layout.
    expect(shell.surfaces.renderedSurface()).toEqual({ kind: 'threads' });
  });

  it('does not open the threads-list panel without an active room', () => {
    const shell = build();
    setRouteRoom(null);
    // The empty slot must keep its identity. That makes both "opened threads" and
    // "re-opened members" fail: nothing at all may be written without a Room for the list.
    const before = shell.surfaces.renderedSurface();

    shell.messages.openThreadsList();

    expect(shell.surfaces.renderedSurface()).toBe(before);
  });

  it('drops a room-scoped panel when the open room changes', async () => {
    // Four of the six surfaces are ABOUT a room — a thread root, a pinned/search hit, a
    // member from their room — while the template binds each of
    // them to the room that is open NOW. Left to persist across a switch they describe one
    // room beside another room's timeline. Back to what this width shows by default.
    const shell = build();
    setRouteRoom('!a:hs');
    await settleWorkspace();
    shell.messages.onOpenThread('$root');
    await settleWorkspace();
    expect(shell.surfaces.renderedSurface()).toEqual({
      kind: 'thread',
      rootEventId: '$root',
    });

    setRouteRoom('!b:hs');
    await settleWorkspace();

    expect(shell.surfaces.renderedSurface()).toBeNull();
  });

  it('gives every panel opener a URL, the search query never in it', async () => {
    const shell = build();
    setRouteRoom('!r:hs');
    await settleWorkspace();
    const opened: readonly [() => void, Record<string, string>][] = [
      [() => shell.page.toggleMembers(), { panel: 'members' }],
      [() => shell.messages.openThreadsList(), { panel: 'threads' }],
      [
        () => shell.messages.onThreadPicked('$root:hs'),
        { panel: 'thread', root: '$root:hs' },
      ],
      [() => shell.messages.openPinnedPanel(), { panel: 'pinned' }],
      [() => shell.messages.openMediaPanel(), { panel: 'media' }],
      [() => shell.messages.openMessageSearch(), { panel: 'search' }],
    ];

    for (const [open, query] of opened) {
      open();
      await settleWorkspace();
      const url = routeQuery();
      expect({
        panel: url.get('panel'),
        ...(url.has('root') ? { root: url.get('root') } : {}),
      }).toEqual(query);
    }
    expect([...routeQuery().keys()].sort()).toEqual(['account', 'panel']);
  });

  it('restores each panel a reloaded URL names', async () => {
    const shell = build();
    for (const kind of [
      'members',
      'threads',
      'pinned',
      'media',
      'search',
    ] as const) {
      setRouteRoom('!r:hs', { query: { panel: kind } });
      await settleWorkspace();
      expect(shell.surfaces.renderedSurface()).toEqual({ kind });
    }
  });

  it('shows a reloaded thread as loading until its root loads', async () => {
    const shell = build();
    const root = new Subject<boolean>();
    const runtime = TestBed.inject(ConversationRuntime);
    vi.mocked(runtime.threads.loadRoot).mockReturnValue(root);
    setRouteRoom('!r:hs', { query: { panel: 'thread', root: '$root:hs' } });
    await settleWorkspace();
    await settleWorkspace();

    expect(shell.surfaces.renderedSurface()).toEqual({
      kind: 'thread',
      rootEventId: '$root:hs',
      loading: true,
    });
    expect(runtime.threads.loadRoot).toHaveBeenCalledWith('$root:hs');

    root.next(true);
    expect(shell.surfaces.renderedSurface()).toEqual({
      kind: 'thread',
      rootEventId: '$root:hs',
    });
  });

  it('carries the open roster to the next Room, but not a temporary panel', async () => {
    // Whether the member column is up is a preference the person owns, so it follows them
    // from Room to Room of the same Account. A thread or a search is about its own Room.
    const shell = build();
    const open = async (roomId: string) => {
      shell.routing.onSelectRoomSelection(
        { accountId: '@me:hs', roomId },
        'room-list',
      );
      await settleWorkspace();
    };
    await open('!a:hs');
    shell.surfaces.transition({ kind: 'open-members' });
    await settleWorkspace();

    await open('!b:hs');
    expect(routeQuery().get('panel')).toBe('members');
    expect(shell.surfaces.renderedSurface()).toEqual({ kind: 'members' });

    shell.messages.openPinnedPanel();
    await settleWorkspace();
    await open('!c:hs');
    expect(shell.surfaces.renderedSurface()).toBeNull();
  });

  it('returns a temporary panel to the roster it was opened over', async () => {
    const shell = build();
    setRouteRoom('!r:hs');
    await settleWorkspace();
    shell.surfaces.transition({ kind: 'open-members' });
    await settleWorkspace();
    shell.messages.openPinnedPanel();
    await settleWorkspace();

    shell.page.closeRightPanel();
    await settleWorkspace();

    expect(routeQuery().get('panel')).toBe('members');
    expect(shell.surfaces.renderedSurface()).toEqual({ kind: 'members' });
  });

  it('onTogglePin pins an unpinned message', () => {
    const shell = build();
    const pinned = TestBed.inject(ConversationRuntime).pins;
    vi.mocked(pinned.isPinned).mockReturnValue(false);
    vi.mocked(pinned.pin).mockReturnValue(
      of({ kind: 'applied', operation: 'pin' }),
    );

    shell.messages.onTogglePin('$1');

    expect(pinned.pin).toHaveBeenCalledWith('$1');
    expect(pinned.unpin).not.toHaveBeenCalled();
    expect(toastShow).toHaveBeenCalledWith(
      'Message pinned.',
      expect.objectContaining({ variant: 'success' }),
    );
  });

  it('onTogglePin unpins an already-pinned message', () => {
    const shell = build();
    const pinned = TestBed.inject(ConversationRuntime).pins;
    vi.mocked(pinned.isPinned).mockReturnValue(true);
    vi.mocked(pinned.unpin).mockReturnValue(
      of({ kind: 'applied', operation: 'unpin' }),
    );

    shell.messages.onTogglePin('$1');

    expect(pinned.unpin).toHaveBeenCalledWith('$1');
    expect(pinned.pin).not.toHaveBeenCalled();
    expect(toastShow).toHaveBeenCalledWith(
      'Message unpinned.',
      expect.objectContaining({ variant: 'success' }),
    );
  });

  it('onTogglePin shows a destructive toast when the pin fails', () => {
    const shell = build();
    const pinned = TestBed.inject(ConversationRuntime).pins;
    vi.mocked(pinned.isPinned).mockReturnValue(false);
    vi.mocked(pinned.pin).mockReturnValue(throwError(() => new Error('nope')));

    shell.messages.onTogglePin('$1');

    expect(toastShow).toHaveBeenCalledWith(
      'Could not pin the message.',
      expect.objectContaining({ variant: 'danger' }),
    );
  });

  it('openPinnedPanel jumps the timeline to the chosen pinned message', async () => {
    // Two steps rather than one awaited dialog result: the panel goes into the slot, and a
    // picked row comes back through `onPanelJump` — which is what the template binds the
    // panel's (selected) output to.
    const shell = build();
    setRouteRoom('!r:hs');
    await settleWorkspace();

    shell.messages.openPinnedPanel();
    await settleWorkspace();
    expect(shell.surfaces.renderedSurface()).toEqual({ kind: 'pinned' });

    shell.messages.onPanelJump('$evt:hs');
    await settleWorkspace();

    flushPanelJump();

    expect(shell.surfaces.jumpTarget()).toBe('$evt:hs');
    expect(shell.surfaces.jumpRevision()).toBe(1);
    // And the slot closes, exactly as the dialog it replaced did. Below the `members`
    // breakpoint the slot is a full-width drawer over the timeline, so jumping with it open
    // scrolls to a message the user cannot see — `pin-messages.spec.mts` pins this in a real
    // browser and caught it when this briefly stayed open.
    expect(shell.surfaces.renderedSurface()).toBeNull();
  });

  it('does not jump, and says so, when the picked message cannot be paged in', async () => {
    const shell = build();
    setRouteRoom('!r:hs');
    await settleWorkspace();
    vi.mocked(TestBed.inject(RoomsTimelineStub).loadEvent).mockReturnValue(
      of(false),
    );

    shell.messages.openPinnedPanel();
    shell.messages.onPanelJump('$old:hs');
    flushPanelJump();

    expect(shell.surfaces.jumpTarget()).toBeNull();
    expect(toastShow).toHaveBeenCalledWith(
      'Could not load that message.',
      expect.objectContaining({ variant: 'danger' }),
    );
  });

  it('jumpToDate scrolls to the event the date resolved to', async () => {
    const shell = build();
    setRouteRoom('!a:hs'); // jumpToDate is a no-op with no room open
    await settleWorkspace();
    const picker = TestBed.inject(JumpToDateService);
    const timeline = TestBed.inject(RoomsTimelineStub);
    vi.mocked(picker.pick$).mockReturnValue(of(1_700_000_000_000));
    vi.mocked(timeline.jumpToDate).mockReturnValue(
      of({ kind: 'found', eventId: '$day:hs' }),
    );

    await shell.messages.jumpToDate();
    flushPanelJump();

    expect(timeline.jumpToDate).toHaveBeenCalledWith(1_700_000_000_000);
    // Reuses the one definition of "scroll the list to this event".
    expect(shell.surfaces.jumpTarget()).toBe('$day:hs');
    expect(shell.surfaces.jumpRevision()).toBe(1);
  });

  it('jumpToDate does nothing at all when the picker is cancelled', async () => {
    const shell = build();
    setRouteRoom('!a:hs');
    await settleWorkspace();
    const picker = TestBed.inject(JumpToDateService);
    const timeline = TestBed.inject(RoomsTimelineStub);
    vi.mocked(picker.pick$).mockReturnValue(of(null));
    vi.mocked(timeline.jumpToDate).mockClear();

    await shell.messages.jumpToDate();

    expect(timeline.jumpToDate).not.toHaveBeenCalled();
    expect(shell.surfaces.jumpRevision()).toBe(0);
  });

  it('jumpToDate says something different for each way it can fail', async () => {
    // Collapsing these into one message would send someone hunting for a problem that is
    // not theirs: "too far back" is fixable by scrolling, "no messages" is a fact about
    // the room, and "unsupported" is their homeserver.
    const cases = [
      ['too-far', /further back/i],
      ['no-event', /No messages/i],
      ['unsupported', /homeserver/i],
    ] as const;

    for (const [kind, expected] of cases) {
      TestBed.resetTestingModule();
      const shell = build();
      setRouteRoom('!a:hs');
      await settleWorkspace();
      const picker = TestBed.inject(JumpToDateService);
      const timeline = TestBed.inject(RoomsTimelineStub);
      vi.mocked(picker.pick$).mockReturnValue(of(1_700_000_000_000));
      vi.mocked(timeline.jumpToDate).mockReturnValue(of({ kind }));

      await shell.messages.jumpToDate();

      expect(toastShow, kind).toHaveBeenCalledWith(
        expect.stringMatching(expected),
        expect.objectContaining({ variant: 'danger' }),
      );
      // And it must NOT pretend the jump happened.
      expect(shell.surfaces.jumpRevision(), kind).toBe(0);
    }
  });

  it('openPinnedPanel bumps the revision again when the SAME message is re-picked', async () => {
    // The bug: re-selecting the same pinned row must still re-trigger a jump —
    // The target alone is a no-op signal write (Object.is), so the list only
    // re-fires because the revision keeps incrementing. Re-picking is cheaper to do
    // now than it was against a dialog, not rarer: the panel never closed.
    const shell = build();
    setRouteRoom('!r:hs');
    await settleWorkspace();
    shell.messages.openPinnedPanel();

    shell.messages.onPanelJump('$evt:hs');

    flushPanelJump();
    expect(shell.surfaces.jumpRevision()).toBe(1);

    shell.messages.onPanelJump('$evt:hs');

    flushPanelJump();

    expect(shell.surfaces.jumpTarget()).toBe('$evt:hs');
    expect(shell.surfaces.jumpRevision()).toBe(2);
  });

  it('openPinnedPanel does not jump when the panel is dismissed without a pick', async () => {
    // "Cancelled" is a dismissal now — the panel's (dismissed) output, which the page
    // handles by emptying the slot. Opening and closing it must leave the timeline exactly
    // where it was: no target, no bump.
    const shell = build();
    setRouteRoom('!r:hs');
    await settleWorkspace();
    shell.messages.openPinnedPanel();
    await settleWorkspace();
    expect(shell.surfaces.renderedSurface()).toEqual({ kind: 'pinned' });

    shell.page.closeRightPanel();
    await settleWorkspace();

    expect(shell.surfaces.renderedSurface()).toBeNull();
    expect(shell.surfaces.jumpTarget()).toBeNull();
    expect(shell.surfaces.jumpRevision()).toBe(0);
  });

  const pngFile = () =>
    new File([new Uint8Array([1])], 'pic.png', { type: 'image/png' });
  const staged = (id: string) =>
    ({
      id,
      filename: 'pic.png',
      mimeType: 'image/png',
      size: 1,
      previewUrl: null,
    }) as unknown as StagedMediaReference;
  const item = (id: string) => ({ id, file: pngFile(), media: staged(id) });
  const sentEvent = { kind: 'sent' as const, eventId: '$media' };
  const progressEvent = (fraction: number) => ({
    kind: 'progress' as const,
    phase: 'uploading' as const,
    fraction,
  });
  /** Focus a room and hand back the capability's `send` mock the batch will drive. */
  function focusRoom(roomId = '!first:hs') {
    const runtime = TestBed.inject(ConversationRuntime);
    const handle = runtime.focus({ accountId: '@me:hs', roomId });
    return {
      runtime,
      mediaSend: handle.media.send as Mock,
      leaveFor: (other: string) =>
        runtime.focus({ accountId: '@me:hs', roomId: other }),
    };
  }

  it('drives uploadProgress 0 → fraction → null over a successful media send', () => {
    const shell = build();
    const { mediaSend } = focusRoom();
    const stream = new Subject<unknown>();
    mediaSend.mockReturnValue(stream.asObservable());

    const outcomes: unknown[] = [];
    shell.messages.onSendMedia({
      items: [item('a')],
      caption: '',
      onOutcomes: (result) => outcomes.push(...result),
    });
    // Which file of how many, not a bare fraction — a send is a batch now.
    expect(shell.messages.uploadProgress()).toEqual({
      index: 1,
      total: 1,
      fraction: 0,
    });

    stream.next(progressEvent(0.5));
    expect(shell.messages.uploadProgress()?.fraction).toBe(0.5);

    stream.next(sentEvent);
    expect(shell.messages.uploadProgress()).toBeNull(); // cleared when the batch ends
    expect(outcomes).toEqual([{ id: 'a', failed: false }]);
    expect(toastShow).not.toHaveBeenCalled(); // no error toast
  });

  it('ignores stale progress and cleanup from an older room batch', () => {
    const shell = build();
    const { mediaSend } = focusRoom();
    const streams = [new Subject<unknown>(), new Subject<unknown>()] as const;
    let streamIndex = 0;
    mediaSend.mockImplementation(
      () => streams[streamIndex++]?.asObservable() ?? of(sentEvent),
    );

    shell.messages.onSendMedia({
      items: [item('old')],
      caption: '',
      onOutcomes: () => undefined,
    });
    shell.messages.onSendMedia({
      items: [item('new')],
      caption: '',
      onOutcomes: () => undefined,
    });
    streams[1].next(progressEvent(0.6));
    expect(shell.messages.uploadProgress()?.fraction).toBe(0.6);

    streams[0].next(progressEvent(0.9));
    expect(shell.messages.uploadProgress()?.fraction).toBe(0.6);

    streams[0].next(sentEvent);
    expect(shell.messages.uploadProgress()?.fraction).toBe(0.6);

    streams[1].next(progressEvent(0.75));
    expect(shell.messages.uploadProgress()?.fraction).toBe(0.75);
    streams[1].next(sentEvent);
    expect(shell.messages.uploadProgress()).toBeNull();
  });

  it('hands a single file its caption, and a batch none', () => {
    // Every other host fixture sends `caption: ''`, so nothing checked that the caption
    // survives the host at all — and a caption swallowed here is destroyed outright, since
    // the composer emptied the box at dispatch and only restores it when NOTHING landed.
    const shell = build();
    const { mediaSend } = focusRoom();
    mediaSend.mockReturnValue(of(sentEvent));

    shell.messages.onSendMedia({
      items: [item('a')],
      caption: "here's the receipt",
      onOutcomes: () => undefined,
    });
    expect(mediaSend.mock.calls[0]?.[1]).toBe("here's the receipt");

    mediaSend.mockClear();
    shell.messages.onSendMedia({
      items: [item('a'), item('b')],
      caption: 'both of these',
      onOutcomes: () => undefined,
    });
    // A batch caption has no file to belong to; the composer posts it as its own message.
    expect(mediaSend.mock.calls.map((call) => call[1])).toEqual(['', '']);
  });

  it('reports outcomes even when every send completes synchronously', () => {
    // A capability stream that emits `sent` inside the subscribe — so `uploadProgress` goes
    // non-null and back before anything downstream can observe it. `onOutcomes` is what
    // releases the composer's send latch, and it has to arrive on this path too, or the
    // composer is left unable to send anything for the rest of the room.
    const shell = build();
    focusRoom().mediaSend.mockReturnValue(of(sentEvent));
    let outcomes: readonly { id: string; failed: boolean }[] | null = null;

    shell.messages.onSendMedia({
      items: [item('a')],
      caption: '',
      onOutcomes: (result) => (outcomes = result),
    });

    expect(outcomes).toEqual([{ id: 'a', failed: false }]);
    expect(shell.messages.uploadProgress()).toBeNull();
  });

  it('tells apart an upload that failed from one abandoned by leaving the room', () => {
    // Both happen in the same batch, and they have different remedies: one file is still in
    // the composer to retry, the other is gone with the staging the room change cleared.
    const shell = build();
    const { mediaSend, leaveFor } = focusRoom();
    let sent = 0;
    mediaSend.mockImplementation(() => {
      sent++;
      if (sent === 1) {
        return throwError(() => new Error('upload failed')); // a genuine failure
      }
      leaveFor('!second:hs');
      return of(sentEvent);
    });

    shell.messages.onSendMedia({
      items: [item('a'), item('b'), item('c'), item('d')],
      caption: '',
      onOutcomes: () => undefined,
    });

    const message = String(toastShow.mock.calls[0]?.[0] ?? '');
    // Asymmetric on purpose: with one of each, "failed" and "failed - abandoned" read the
    // same, and the split that exists to keep them apart could be deleted unnoticed.
    expect(message).toMatch(/2 attachments not sent — you left the room/);
    expect(message).toMatch(/1 could not be uploaded/);
  });

  it('does not mention an upload failure when the batch was only abandoned', () => {
    const shell = build();
    const { mediaSend, leaveFor } = focusRoom();
    mediaSend.mockImplementation(() => {
      leaveFor('!second:hs');
      return of(sentEvent);
    });

    shell.messages.onSendMedia({
      items: [item('a'), item('b')],
      caption: '',
      onOutcomes: () => undefined,
    });

    expect(String(toastShow.mock.calls[0]?.[0] ?? '')).not.toContain(
      'could not be uploaded',
    );
  });

  it('abandons the rest of a batch when the room changes under it, and says so', () => {
    // The batch subscribes its Nth item long after the press. This service belongs to the
    // page and survives a room switch, so without the pin the remaining files would be
    // delivered into whatever room is focused now.
    const shell = build();
    const { mediaSend, leaveFor } = focusRoom();
    mediaSend.mockImplementation(() => {
      leaveFor('!second:hs');
      return of(sentEvent); // the first file goes out, then the user navigates
    });

    let outcomes: readonly { id: string; failed: boolean }[] = [];
    shell.messages.onSendMedia({
      items: [item('a'), item('b')],
      caption: '',
      onOutcomes: (result) => (outcomes = result),
    });

    expect(mediaSend).toHaveBeenCalledTimes(1); // the second was never attempted
    expect(outcomes).toEqual([
      { id: 'a', failed: false },
      { id: 'b', failed: true },
    ]);
    // Not "still in the composer" — the composer drops its staging on a room change, so
    // that wording would send the user looking for a file that is not there.
    expect(toastShow).toHaveBeenCalledWith(
      expect.stringContaining('you left the room'),
      expect.anything(),
    );
  });

  it('pins the exact Account handle when another Account has the same room id', () => {
    const shell = build();
    const runtime = TestBed.inject(ConversationRuntime);
    const sharedRoomId = '!shared:hs';
    const first = runtime.focus({
      accountId: '@first:hs',
      roomId: sharedRoomId,
    });
    const sendThroughFirst = first.media.send as Mock;
    sendThroughFirst.mockImplementation(() => {
      runtime.focus({ accountId: '@second:hs', roomId: sharedRoomId });
      return of({ kind: 'sent' as const, eventId: '$first' });
    });
    const media = {
      id: 'staged-account-bound',
      filename: 'secret.png',
      mimeType: 'image/png',
      size: 1,
      previewUrl: null,
    } as unknown as StagedMediaReference;

    let outcomes: readonly { id: string; failed: boolean }[] = [];
    shell.messages.onSendMedia({
      items: [
        { id: 'a', file: pngFile(), media },
        { id: 'b', file: pngFile(), media },
      ],
      caption: '',
      onOutcomes: (result) => (outcomes = result),
    });

    expect(sendThroughFirst).toHaveBeenCalledTimes(1);
    expect(outcomes).toEqual([
      { id: 'a', failed: false },
      { id: 'b', failed: true },
    ]);
  });

  it('clears uploadProgress and toasts when a media send fails', () => {
    const shell = build();
    const { mediaSend } = focusRoom();
    const stream = new Subject<never>();
    mediaSend.mockReturnValue(stream.asObservable());

    const outcomes: { id: string; failed: boolean }[] = [];
    shell.messages.onSendMedia({
      items: [item('a')],
      caption: '',
      onOutcomes: (result) => outcomes.push(...result),
    });
    expect(shell.messages.uploadProgress()?.index).toBe(1);

    stream.error(new Error('upload failed'));

    expect(shell.messages.uploadProgress()).toBeNull(); // cleared when the batch ends
    // Reported per item rather than thrown, so the composer can keep it staged for a retry.
    expect(outcomes).toEqual([{ id: 'a', failed: true }]);
    expect(toastShow).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ variant: 'danger' }),
    );
  });
});
