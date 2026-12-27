import {
  SHARED_MOCKS,
  UNREAD_AGGREGATOR_PROVIDER,
  matrixClientProvider,
  invitesProvider,
  selectedRoomLibraryProvider,
  setRouteRoom,
  settleWorkspace,
  shellFrom,
  showSurface,
  stubLiveLayout,
} from './rooms-page.spec-harness';
import { signal, type WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { BELOW_MEMBERS_QUERY } from '@trinity/util/ui';
import { KeyboardShortcutsService } from '@trinity/platform-native';
import { MediaPipeline } from '@trinity/data-access/media';
import {
  RoomLibraryService,
  SpacesService,
  type RoomSummary,
} from '@trinity/data-access/room-library';
import { TimelineActionsService } from '@trinity/data-access/timeline';
import {
  TrnSurfaceService,
  TrnToastService,
} from '@trinity/components/overlay';
import { MockProvider } from 'ng-mocks';
import { of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RoomsPage } from './rooms.page';
import { UserPickerService } from '../user-picker/user-picker.service';
import { QuickSwitcherService } from '../quick-switcher/quick-switcher.service';
import { desktopBridgeFixture } from '@trinity/testing';
import { roomSummary as baseRoomSummary } from '../testing/room-summary.fixture';

// The open room is the URL now, and the route the store reads outlives any one TestBed —
// it is one stream in the harness, shared by every block in this file. Without this reset a
// test that opens a room hands it to the next test, where "no room is open" then silently
// asserts against the previous test's room.
beforeEach(() => setRouteRoom(null));

// Keyboard room switching (issue #12): the single `onGlobalKeydown` dispatcher. The MRU
// service and the pure nav helpers have their own specs; these assert the wiring — which
// chord opens what, the desktop gate, and the overlay guard.
describe('RoomsPage keyboard room switching', () => {
  function roomSummary(id: string, unread = 0): RoomSummary {
    return baseRoomSummary({
      id,
      accountId: '@me:hs',
      name: id,
      initial: id[1].toUpperCase(),
      unreadCount: unread,
      hasUnread: unread > 0,
    });
  }

  let dialogOpen = false;

  let keyboardRooms: WritableSignal<RoomSummary[]>;

  const releaseAll = vi.fn();
  function build() {
    releaseAll.mockClear();
    dialogOpen = false;
    // Display order a, b, c; b and c carry unread.
    keyboardRooms = signal<RoomSummary[]>([
      roomSummary('!a:hs'),
      roomSummary('!b:hs', 3),
      roomSummary('!c:hs', 1),
    ]);
    TestBed.configureTestingModule({
      providers: [
        RoomsPage,
        ...SHARED_MOCKS,
        selectedRoomLibraryProvider(),
        MockProvider(RoomLibraryService, {
          selectionAvailability: () => 'available',
          clearMarkedUnread: () => of(void 0),
          rooms: keyboardRooms,
          directRoomIds: signal<ReadonlySet<string>>(new Set()),
        }),
        MockProvider(SpacesService, {
          openSpace: () => of(void 0),
          spaces: signal([]),
          childRoomIds: vi.fn(() => []),
        }),
        MockProvider(TimelineActionsService),
        MockProvider(MediaPipeline, { releaseAll }),
        matrixClientProvider(),
        UNREAD_AGGREGATOR_PROVIDER,
        invitesProvider(),
        MockProvider(UserPickerService),
        MockProvider(QuickSwitcherService),
        MockProvider(TrnSurfaceService, { hasOpen: () => dialogOpen }),
        MockProvider(TrnToastService),
      ],
    });
    return shellFrom();
  }

  /** A minimal KeyboardEvent-like with a preventDefault spy, for the host handler. */
  function key(init: Partial<KeyboardEvent>): KeyboardEvent {
    return {
      key: '',
      code: '',
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      preventDefault: vi.fn(),
      ...init,
    } as unknown as KeyboardEvent;
  }

  afterEach(() => {
    delete (globalThis as { trinityDesktop?: unknown }).trinityDesktop;
  });

  /** Visit a → b → c so the MRU is [c, b, a] and we're in c. */
  async function visitABC(shell: ReturnType<typeof shellFrom>): Promise<void> {
    shell.nav.onSelectRoom({ roomId: '!a:hs', accountId: '@me:hs' });
    await settleWorkspace();
    shell.nav.onSelectRoom({ roomId: '!b:hs', accountId: '@me:hs' });
    await settleWorkspace();
    shell.nav.onSelectRoom({ roomId: '!c:hs', accountId: '@me:hs' });
    await settleWorkspace();
  }

  it('ignores a shortcut that resolves to the room already open', async () => {
    // Not a no-op for tidiness: re-entering onSelectRoom calls media.releaseAll(), which
    // revokes the object URLs for images currently on screen. timeline.open() early-returns
    // on the same id; releaseAll does not. Reachable with a one-room list, because the list
    // walk wraps around to the room you are already in.
    const shell = build();
    keyboardRooms.set([roomSummary('!only:hs')]);
    shell.nav.onSelectRoom({ roomId: '!only:hs', accountId: '@me:hs' });
    await settleWorkspace(); // let the room actually open (this is the releaseAll we allow)
    releaseAll.mockClear();

    shell.page.onGlobalKeydown(key({ key: 'ArrowDown', altKey: true }));
    TestBed.tick(); // without the flush the assertion would hold for any implementation

    expect(releaseAll).not.toHaveBeenCalled();
  });

  it('keeps the keyboard surface wired through the page', async () => {
    // The host binding names a member of the component class, so the page keeps a delegate
    // nothing else calls. Re-pointing this suite onto the coordinators removed the only
    // test crossing that seam — emptying the delegate body left 192 tests green, i.e. the
    // whole keyboard feature could be unplugged from the page unnoticed.
    const shell = build();
    await visitABC(shell);

    shell.page.onGlobalKeydown(key({ key: "'", ctrlKey: true }));
    await settleWorkspace();

    expect(shell.store.activeRoomId()).toBe('!b:hs');
  });

  it('hops back through the visited stack, cycling deeper, without recording mid-cycle', async () => {
    const shell = build();
    await visitABC(shell);

    shell.shortcuts.onGlobalKeydown(key({ key: "'", ctrlKey: true }));
    await settleWorkspace();
    expect(shell.store.activeRoomId()).toBe('!b:hs'); // previous room

    shell.shortcuts.onGlobalKeydown(key({ key: "'", ctrlKey: true }));
    await settleWorkspace();
    expect(shell.store.activeRoomId()).toBe('!a:hs'); // two back — cycling deeper

    // Shift reverses.
    shell.shortcuts.onGlobalKeydown(
      key({ key: '"', code: 'Quote', ctrlKey: true, shiftKey: true }),
    );
    await settleWorkspace();
    expect(shell.store.activeRoomId()).toBe('!b:hs');
  });

  it('consumes the chord it handles and ignores an unmodified quote', async () => {
    const shell = build();
    await visitABC(shell);

    const handled = key({ key: "'", metaKey: true });
    shell.shortcuts.onGlobalKeydown(handled);
    expect(handled.preventDefault).toHaveBeenCalled();

    const typed = key({ key: "'" }); // no modifier → plain typing
    shell.shortcuts.onGlobalKeydown(typed);
    expect(typed.preventDefault).not.toHaveBeenCalled();
  });

  it('walks the visible list with Alt+Arrow, wrapping', async () => {
    const shell = build(); // list order a, b, c; in c after visiting
    await visitABC(shell);

    shell.shortcuts.onGlobalKeydown(key({ key: 'ArrowDown', altKey: true }));
    await settleWorkspace();
    expect(shell.store.activeRoomId()).toBe('!a:hs'); // c → wrap to a

    shell.shortcuts.onGlobalKeydown(key({ key: 'ArrowUp', altKey: true }));
    await settleWorkspace();
    expect(shell.store.activeRoomId()).toBe('!c:hs'); // a → wrap back to c
  });

  it('jumps to the next unread room with Alt+Shift+Arrow', async () => {
    const shell = build(); // b(3) and c(1) are unread
    shell.nav.onSelectRoom({ roomId: '!a:hs', accountId: '@me:hs' }); // in a read room
    await settleWorkspace();

    shell.shortcuts.onGlobalKeydown(
      key({ key: 'ArrowDown', altKey: true, shiftKey: true }),
    );
    await settleWorkspace();
    expect(shell.store.activeRoomId()).toBe('!b:hs'); // first unread
  });

  it('ignores Ctrl/Cmd+1…9 and Ctrl+Tab on the web (browser-reserved)', async () => {
    const shell = build(); // no desktop marker
    await visitABC(shell);

    shell.shortcuts.onGlobalKeydown(
      key({ code: 'Digit1', key: '1', metaKey: true }),
    );
    expect(shell.store.activeRoomId()).toBe('!c:hs'); // unchanged
    shell.shortcuts.onGlobalKeydown(key({ key: 'Tab', ctrlKey: true }));
    expect(shell.store.activeRoomId()).toBe('!c:hs'); // unchanged
  });

  it('jumps to the Nth most-recent room with Ctrl/Cmd+1…9 on the desktop shell', async () => {
    // The marker must be present before the page reads it at construction.
    (globalThis as { trinityDesktop?: unknown }).trinityDesktop =
      desktopBridgeFixture();
    const shell = build();
    await visitABC(shell); // MRU [c, b, a], in c

    shell.shortcuts.onGlobalKeydown(
      key({ code: 'Digit2', key: '2', ctrlKey: true }),
    );
    await settleWorkspace();
    expect(shell.store.activeRoomId()).toBe('!a:hs'); // 2 = two rooms back
  });

  it('hops with Ctrl+Tab on the desktop shell', async () => {
    (globalThis as { trinityDesktop?: unknown }).trinityDesktop =
      desktopBridgeFixture();
    const shell = build();
    await visitABC(shell); // in c

    shell.shortcuts.onGlobalKeydown(key({ key: 'Tab', ctrlKey: true }));
    await settleWorkspace();
    expect(shell.store.activeRoomId()).toBe('!b:hs'); // Tab hops like the quote
  });

  // The MRU outlives account switches and unticks, so a numbered jump can name a room no
  // longer present in the selected Room collection. Opening it would reveal an unticked
  // Account's room, so the shell must constrain history to the same rows it renders.
  it('skips a numbered MRU room the selected list no longer knows', async () => {
    (globalThis as { trinityDesktop?: unknown }).trinityDesktop =
      desktopBridgeFixture();
    const shell = build();
    await visitABC(shell); // MRU [c, b, a], in c
    // '!b:hs' leaves the scope (its account was unticked, or signed out).
    keyboardRooms.set([roomSummary('!a:hs'), roomSummary('!c:hs')]);
    TestBed.tick(); // publish the new selected Room generation before the shortcut

    shell.shortcuts.onGlobalKeydown(
      key({ code: 'Digit1', key: '1', ctrlKey: true }),
    );
    await settleWorkspace();

    expect(shell.store.activeRoomId()).toBe('!a:hs'); // skipped !b rather than opening a hidden row
  });

  it('still jumps to a room that is in scope', async () => {
    (globalThis as { trinityDesktop?: unknown }).trinityDesktop =
      desktopBridgeFixture();
    const shell = build();
    await visitABC(shell);

    shell.shortcuts.onGlobalKeydown(
      key({ code: 'Digit1', key: '1', ctrlKey: true }),
    );
    await settleWorkspace();

    expect(shell.store.activeRoomId()).toBe('!b:hs');
  });

  it('opens in-room search with Ctrl/Cmd+F below the members breakpoint', async () => {
    const restore = stubLiveLayout({ [BELOW_MEMBERS_QUERY]: true });
    try {
      const shell = build();
      await settleWorkspace();
      await visitABC(shell);

      const handled = key({ key: 'f', ctrlKey: true });
      shell.shortcuts.onGlobalKeydown(handled);
      await settleWorkspace();
      expect(handled.preventDefault).toHaveBeenCalled();
      expect(shell.surfaces.renderedSurface()?.kind).toBe('search');
    } finally {
      restore();
    }
  });

  it('clears the header search when the room changes', async () => {
    const shell = build();
    await settleWorkspace();
    await visitABC(shell);
    const query = (
      shell.page as unknown as { searchQuery: WritableSignal<string> }
    ).searchQuery;
    query.set('hello');
    shell.surfaces.transition({ kind: 'open-search' });
    await settleWorkspace();

    shell.nav.onSelectRoom({ roomId: '!b:hs', accountId: '@me:hs' });
    await settleWorkspace();
    TestBed.tick();

    expect(query()).toBe('');
    expect(shell.surfaces.renderedSurface()?.kind).not.toBe('search');
  });

  it('leaves Ctrl+F to the browser find when no room is open', () => {
    const shell = build();

    const ignored = key({ key: 'f', ctrlKey: true });
    shell.shortcuts.onGlobalKeydown(ignored);
    expect(ignored.preventDefault).not.toHaveBeenCalled();
  });

  it('still handles Ctrl+F while a side panel is open, and guards other chords', async () => {
    const restore = stubLiveLayout({ [BELOW_MEMBERS_QUERY]: true });
    try {
      const shell = build();
      await settleWorkspace();
      await visitABC(shell);
      shell.surfaces.transition({ kind: 'open-threads' });
      await settleWorkspace();

      const hop = key({ key: "'", ctrlKey: true });
      shell.shortcuts.onGlobalKeydown(hop);
      await settleWorkspace();
      expect(hop.preventDefault).not.toHaveBeenCalled();
      expect(shell.store.activeRoomId()).toBe('!c:hs');

      const find = key({ key: 'f', ctrlKey: true });
      shell.shortcuts.onGlobalKeydown(find);
      await settleWorkspace();
      expect(find.preventDefault).toHaveBeenCalled();
      expect(shell.surfaces.renderedSurface()?.kind).toBe('search');
    } finally {
      restore();
    }
  });

  it('leaves Ctrl+F to the browser while an overlay owns the screen', async () => {
    const shell = build();
    await visitABC(shell);
    dialogOpen = true;

    const ignored = key({ key: 'f', ctrlKey: true });
    shell.shortcuts.onGlobalKeydown(ignored);
    expect(ignored.preventDefault).not.toHaveBeenCalled();
    expect(shell.surfaces.renderedSurface()).toBeNull();
  });

  it('stays quiet while an overlay owns the screen', async () => {
    const shell = build();
    await visitABC(shell);
    dialogOpen = true;

    const event = key({ key: "'", ctrlKey: true });
    shell.shortcuts.onGlobalKeydown(event);
    expect(shell.store.activeRoomId()).toBe('!c:hs'); // no hop
    expect(event.preventDefault).not.toHaveBeenCalled();
  });

  it('follows a rebound chord, not the old one', async () => {
    const shell = build();
    await visitABC(shell); // in c, MRU [c, b, a]
    // Move "hop back" from Ctrl+' to Alt+J through the registry.
    TestBed.inject(KeyboardShortcutsService).rebind('room.hop.back', {
      accel: false,
      alt: true,
      shift: false,
      key: 'j',
    });

    shell.shortcuts.onGlobalKeydown(key({ key: "'", ctrlKey: true }));
    expect(shell.store.activeRoomId()).toBe('!c:hs'); // old chord no longer hops

    shell.shortcuts.onGlobalKeydown(key({ key: 'j', altKey: true }));
    await settleWorkspace();
    expect(shell.store.activeRoomId()).toBe('!b:hs'); // the new chord does

    TestBed.inject(KeyboardShortcutsService).resetAll(); // don't leak into other specs
  });

  it('ignores a chord while a panel owns the screen, but not while the roster does', async () => {
    // The guard used to be `dialog.hasOpen()` alone, and that answered the question for as
    // long as these surfaces were dialogs. Inline in the slot they are invisible to it, so a
    // chord typed into the search field walked to another room. The roster stays exempt: it
    // is a column beside the timeline, not over it.
    const shell = build();
    await settleWorkspace();
    await visitABC(shell); // in c, MRU [c, b, a]

    shell.surfaces.transition({ kind: 'open-search' });
    await settleWorkspace();
    shell.shortcuts.onGlobalKeydown(key({ key: "'", ctrlKey: true }));
    await settleWorkspace();
    expect(shell.store.activeRoomId()).toBe('!c:hs'); // suppressed

    showSurface(shell, { kind: 'members' });
    await settleWorkspace();
    shell.shortcuts.onGlobalKeydown(key({ key: "'", ctrlKey: true }));
    await settleWorkspace();
    expect(shell.store.activeRoomId()).toBe('!b:hs'); // still hops
  });
});
