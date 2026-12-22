import { ApplicationRef, computed, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  TrnAlertService,
  TrnSurfaceService,
  TrnToastService,
} from '@trinity/components/overlay';
import {
  IdentityPresenceService,
  IdentityService,
  IgnoredUsersService,
} from '@trinity/data-access/identity';
import {
  RoomActionPermissionsService,
  RoomMembersService,
  RoomModerationService,
  type MemberSummary,
} from '@trinity/data-access/room-administration';
import {
  RoomLibraryService,
  type RoomSummary,
} from '@trinity/data-access/room-library';
import { TrustVerificationService } from '@trinity/data-access/trust';
import { BELOW_MD_QUERY } from '@trinity/util/ui';
import { MockProvider } from 'ng-mocks';
import { WorkspaceNavigationService } from '@trinity/application/workspace';
import { NEVER, Subject, of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemberActionsService } from './member-actions.service';
import { type UserCardResult } from '../user-card/user-card.component';
import { RoomShellNavigationService } from './room-shell-navigation.service';
import { RoomShellStore } from './room-shell-store';
import { RoomSurfaceLifecycle } from './room-surface-lifecycle';
import { ShellStatusService } from './shell-status.service';

// The real surface service and dialog stack render member info here, so these tests pin the
// presentation a reader actually gets rather than the arguments of a mocked opener.
const platform = vi.hoisted(() => ({ mobile: false }));
vi.mock('@trinity/platform-native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@trinity/platform-native')>()),
  isMobileOs: () => platform.mobile,
}));

const BOB: MemberSummary = {
  userId: '@bob:hs',
  roomDisplayName: 'Bob',
  roomInitial: 'B',
  roomAvatarMxc: null,
  powerLevel: 0,
  isCreator: false,
};

const ALLOWED = { available: true, reasonKey: null };

function build({ narrow = false } = {}) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === BELOW_MD_QUERY && narrow,
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  }));
  const transition = vi.fn();
  const onSelectRoom = vi.fn();
  const createDirectMessage = vi.fn(() => of('!dm:hs'));
  const kick = vi.fn(() => of(undefined));
  // The shell and identity read the same active Account in the app; one signal here.
  const activeAccountId = signal<string | null>('@me:hs');
  const activeRoomId = signal<string | null>('!r:hs');
  // Set to model the moment the client has switched Account and the shell has not yet.
  const clientAccountId = signal<string | null>(null);
  const showToast = vi.fn();
  TestBed.configureTestingModule({
    providers: [
      MemberActionsService,
      ShellStatusService,
      MockProvider(WorkspaceNavigationService),
      MockProvider(TrnToastService, { show: showToast }),
      MockProvider(TrnAlertService, { prompt$: () => of('') }),
      MockProvider(RoomShellStore, {
        activeAccountId: activeAccountId.asReadonly(),
        activeRoomId: activeRoomId.asReadonly(),
      }),
      MockProvider(RoomSurfaceLifecycle, { transition }),
      MockProvider(RoomShellNavigationService, { onSelectRoom }),
      MockProvider(RoomLibraryService, {
        directRoomIds: signal<ReadonlySet<string>>(new Set()).asReadonly(),
        rooms: signal<RoomSummary[]>([]).asReadonly(),
        createDirectMessage,
      }),
      {
        provide: IdentityPresenceService,
        useValue: {
          presenceFor: () => signal(null),
          presenceDetailsFor: () => signal(null),
        },
      },
      MockProvider(IdentityService, {
        activeUserId: computed(() => clientAccountId() ?? activeAccountId()),
        lookup: () => NEVER,
      }),
      MockProvider(RoomModerationService, { kick }),
      MockProvider(RoomMembersService, { membersOf: () => [BOB] }),
      MockProvider(RoomActionPermissionsService, {
        member: () => ({
          kick: ALLOWED,
          ban: ALLOWED,
          setPower: ALLOWED,
          myPower: 100,
          targetPower: 0,
        }),
        role: () => ALLOWED,
      }),
      MockProvider(IgnoredUsersService, {
        isIgnored: () => false,
        runProjection: () => NEVER,
      }),
      MockProvider(TrustVerificationService),
    ],
  });
  const tick = () => TestBed.inject(ApplicationRef).tick();
  return {
    members: TestBed.inject(MemberActionsService),
    surfaces: TestBed.inject(TrnSurfaceService),
    tick,
    transition,
    onSelectRoom,
    createDirectMessage,
    kick,
    activeAccountId,
    activeRoomId,
    clientAccountId,
    showToast,
  };
}

function shell(): HTMLElement | null {
  return document.querySelector<HTMLElement>(
    'trn-member-info trn-dialog-shell',
  );
}

function button(testId: string): HTMLButtonElement {
  const found = document.querySelector<HTMLButtonElement>(
    `[data-testid="${testId}"]`,
  );
  if (!found) throw new Error(`no ${testId}`);
  return found;
}

describe('MemberActionsService member info', () => {
  let surfaces: TrnSurfaceService | null = null;

  afterEach(() => {
    surfaces?.closeAll();
    surfaces = null;
    platform.mobile = false;
    TestBed.resetTestingModule();
    vi.unstubAllGlobals();
  });

  it('opens member info from the list as a centred dialog on a large screen', async () => {
    const built = build();
    surfaces = built.surfaces;

    built.members.onSelectMember(BOB);

    await vi.dynamicImportSettled();
    built.tick();

    expect(shell()?.dataset['presentation']).toBe('dialog');
    expect(
      document.querySelector('trn-member-info trn-sheet-frame'),
    ).toBeNull();
    // A modal surface over the list, not a write to the Room surface slot.
    expect(built.transition).not.toHaveBeenCalled();
  });

  it('opens member info from the list as a bottom sheet below md', async () => {
    const built = build({ narrow: true });
    surfaces = built.surfaces;

    built.members.onSelectMember(BOB);

    await vi.dynamicImportSettled();
    built.tick();

    expect(shell()?.dataset['presentation']).toBe('sheet');
    // The shared frame owns the touch handle and swipe-to-close.
    expect(
      document.querySelector('trn-member-info trn-sheet-frame'),
    ).not.toBeNull();
    expect(built.transition).not.toHaveBeenCalled();
  });

  it('opens member info from the list as a bottom sheet on a mobile OS at any width', async () => {
    platform.mobile = true;
    const built = build();
    surfaces = built.surfaces;

    built.members.onSelectMember(BOB);

    await vi.dynamicImportSettled();
    built.tick();

    expect(shell()?.dataset['presentation']).toBe('sheet');
  });

  it('closes without touching the Room surface slot, so the list stays open', async () => {
    const built = build();
    surfaces = built.surfaces;
    built.members.onSelectMember(BOB);
    await vi.dynamicImportSettled();
    built.tick();

    button('member-info-close').click();
    built.tick();

    expect(built.surfaces.hasOpen()).toBe(false);
    expect(built.transition).not.toHaveBeenCalled();
    expect(built.createDirectMessage).not.toHaveBeenCalled();
  });

  it('closes after a kick lands, leaving the list to show the change', async () => {
    const built = build();
    surfaces = built.surfaces;
    built.members.onSelectMember(BOB);
    await vi.dynamicImportSettled();
    built.tick();

    button('member-info-kick').click();
    built.tick();

    expect(built.kick).toHaveBeenCalledWith('!r:hs', '@bob:hs', undefined);
    expect(built.surfaces.hasOpen()).toBe(false);
    expect(built.transition).not.toHaveBeenCalled();
    expect(built.onSelectRoom).not.toHaveBeenCalled();
  });

  it('closes on Message and opens the direct message', async () => {
    const built = build();
    surfaces = built.surfaces;
    built.members.onSelectMember(BOB);
    await vi.dynamicImportSettled();
    built.tick();

    button('member-info-message').click();
    built.tick();

    expect(built.surfaces.hasOpen()).toBe(false);
    expect(built.createDirectMessage).toHaveBeenCalledWith('@bob:hs');
    expect(built.onSelectRoom).toHaveBeenCalledWith({
      roomId: '!dm:hs',
      accountId: '@me:hs',
    });
  });

  it('names the dialog by its visible title', async () => {
    const built = build();
    surfaces = built.surfaces;

    built.members.onSelectMember(BOB);

    await vi.dynamicImportSettled();
    built.tick();

    expect(
      document.querySelector('[role="dialog"]')?.getAttribute('aria-label'),
    ).toBe('Member info');
  });

  it('does not carry member info into the next room', async () => {
    const built = build();
    surfaces = built.surfaces;
    built.members.onSelectMember(BOB);
    await vi.dynamicImportSettled();
    built.tick();
    expect(built.surfaces.hasOpen()).toBe(true);

    built.activeRoomId.set('!other:hs');
    built.tick();

    expect(built.surfaces.hasOpen()).toBe(false);
    expect(document.querySelector('trn-member-info')).toBeNull();
    expect(built.kick).not.toHaveBeenCalled();
    expect(built.createDirectMessage).not.toHaveBeenCalled();
  });

  it('does not carry member info into another account', async () => {
    // A notification tap can switch Account while member info is open; its commands and
    // "Message" belong to the Account it was opened for, so it closes.
    const built = build();
    surfaces = built.surfaces;
    built.members.onSelectMember(BOB);
    await vi.dynamicImportSettled();
    built.tick();

    built.activeAccountId.set('@other:hs');
    built.tick();

    expect(built.surfaces.hasOpen()).toBe(false);
    expect(document.querySelector('trn-member-info')).toBeNull();
    expect(built.kick).not.toHaveBeenCalled();
    expect(built.createDirectMessage).not.toHaveBeenCalled();
    expect(built.onSelectRoom).not.toHaveBeenCalled();
  });

  it('keeps moderation on the owning account before the switch closes it', async () => {
    const built = build();
    surfaces = built.surfaces;
    built.members.onSelectMember(BOB);
    await vi.dynamicImportSettled();
    built.tick();

    // The switch has landed but nothing has rendered since: the dialog is still up.
    built.activeAccountId.set('@other:hs');
    button('member-info-kick').click();

    expect(built.kick).toHaveBeenCalledWith(
      { accountId: '@me:hs', roomId: '!r:hs' },
      '@bob:hs',
      undefined,
    );
  });

  it('opens no direct message from another account than the one that owned it', async () => {
    const built = build();
    surfaces = built.surfaces;
    built.members.onSelectMember(BOB);
    await vi.dynamicImportSettled();
    built.tick();

    built.activeAccountId.set('@other:hs');
    button('member-info-message').click();
    built.tick();

    expect(built.createDirectMessage).not.toHaveBeenCalled();
    expect(built.onSelectRoom).not.toHaveBeenCalled();
  });

  it('opens no direct message once the client has switched account, before the shell follows', async () => {
    const built = build();
    surfaces = built.surfaces;
    built.members.onSelectMember(BOB);
    await vi.dynamicImportSettled();
    built.tick();

    built.clientAccountId.set('@other:hs');
    button('member-info-message').click();
    built.tick();

    expect(built.createDirectMessage).not.toHaveBeenCalled();
    expect(built.showToast).toHaveBeenCalledWith(
      'Message not started: you switched account while this was open.',
      expect.anything(),
    );
  });

  it('opens no direct message from a user card as an account that became active while it was open', () => {
    const built = build();
    surfaces = built.surfaces;
    const picked = new Subject<string | undefined>();
    vi.spyOn(built.surfaces, 'openAndWait$').mockReturnValue(picked);

    built.members.openUserCard('@bob:hs');
    built.activeAccountId.set('@other:hs');
    picked.next('message');

    expect(built.createDirectMessage).not.toHaveBeenCalled();
    expect(built.onSelectRoom).not.toHaveBeenCalled();
  });

  /** Open the card with the surface stubbed, so a test decides what the viewer picks. */
  function openCard(mention?: () => void) {
    const built = build();
    surfaces = built.surfaces;
    const picked = new Subject<UserCardResult>();
    const open = vi
      .spyOn(built.surfaces, 'openAndWait$')
      .mockReturnValue(picked);
    built.members.openUserCard('@bob:hs', undefined, mention);
    return { built, picked, open };
  }

  it('opens the user card for the active room, offering a mention only when it can write one', () => {
    const { open } = openCard(() => undefined);

    expect(open.mock.calls[0][1]?.inputs).toEqual({
      userId: '@bob:hs',
      roomId: '!r:hs',
      direct: false,
      canMention: true,
    });
  });

  it('writes the mention when the viewer picks Mention', () => {
    const mention = vi.fn();
    const { picked, built } = openCard(mention);

    picked.next('mention');

    expect(mention).toHaveBeenCalledOnce();
    expect(built.createDirectMessage).not.toHaveBeenCalled();
  });

  it('writes no mention into the composer of a room opened while the card was up', () => {
    const mention = vi.fn();
    const { picked, built } = openCard(mention);

    built.activeRoomId.set('!elsewhere:hs');
    picked.next('mention');

    expect(mention).not.toHaveBeenCalled();
  });

  it('opens member info for that member when the viewer picks the full profile', async () => {
    const { picked, built } = openCard();
    vi.mocked(built.surfaces.openAndWait$).mockRestore();

    picked.next('profile');
    await vi.dynamicImportSettled();
    built.tick();

    expect(shell()).not.toBeNull();
    expect(document.querySelector('trn-member-info')?.textContent).toContain(
      'Bob',
    );
  });

  it('opens no member info for a room left while the card was open', async () => {
    const { picked, built } = openCard();

    built.activeRoomId.set('!elsewhere:hs');
    picked.next('profile');
    await vi.dynamicImportSettled();
    built.tick();

    expect(document.querySelector('trn-member-info')).toBeNull();
  });
});
