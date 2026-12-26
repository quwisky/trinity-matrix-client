import { computed, signal, type WritableSignal } from '@angular/core';
import { WorkspaceNavigationService } from '@trinity/application/workspace';
import {
  RoomMembersService,
  type MemberSummary,
} from '@trinity/data-access/room-administration';
import {
  RoomLibraryService,
  type RoomSummary,
} from '@trinity/data-access/room-library';
import { ConversationRuntime } from '@trinity/data-access/timeline';
import {
  TrustUsersService,
  type UserSessions,
  type UserTrust,
} from '@trinity/data-access/trust';
import { fireEvent, render, screen } from '@trinity/testing';
import { MockProvider } from 'ng-mocks';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UnsignedSessionsBannerComponent } from './unsigned-sessions-banner.component';

const ME = '@me:hs';
const BOB = '@bob:hs';
const CAROL = '@carol:hs';

const person = (userId: string, name: string): MemberSummary => ({
  userId,
  roomDisplayName: name,
  roomInitial: name[0] ?? '?',
  roomAvatarMxc: null,
  powerLevel: 0,
  isCreator: false,
});
const BOB_ROW = person(BOB, 'Bob');

/** A verified person's sessions; the ones named here lack their signature. */
const sessions = (...unsigned: string[]): UserSessions => ({
  kind: 'checked',
  notVerified: unsigned.length,
  sessions: [
    ...unsigned.map((id) => ({
      deviceId: id,
      shownId: id,
      name: id,
      verified: false,
    })),
    { deviceId: 'OK', shownId: 'OK', name: 'OK', verified: true },
  ],
});

describe('unsigned sessions banner', () => {
  let trust: Map<string, WritableSignal<UserTrust | null>>;
  let lists: Map<string, WritableSignal<UserSessions | null>>;
  const encrypted = signal(true);
  const active = signal(ME);
  /** A new array each time, as every message in any room makes it. */
  const roomList = signal<readonly string[]>(['!r:hs']);

  beforeEach(() => {
    encrypted.set(true);
    active.set(ME);
    trust = new Map(
      [ME, BOB, CAROL].map((id) => [id, signal<UserTrust | null>('verified')]),
    );
    lists = new Map(
      [ME, BOB, CAROL].map((id) => [
        id,
        signal<UserSessions | null>(sessions()),
      ]),
    );
  });

  const release = vi.fn();
  const banner = (on: { ownSessions?: () => void; member?: () => void } = {}) =>
    render(UnsignedSessionsBannerComponent, {
      on: { reviewOwnSessions: on.ownSessions, viewMember: on.member },
      providers: [
        MockProvider(ConversationRuntime, {
          focused: signal({
            key: { accountId: ME, roomId: '!r:hs' },
          } as never),
        }),
        MockProvider(WorkspaceNavigationService, { activeAccountId: active }),
        MockProvider(RoomLibraryService, {
          rooms: computed(() =>
            roomList().map(
              (id) => ({ id, encrypted: encrypted() }) as RoomSummary,
            ),
          ),
        }),
        MockProvider(RoomMembersService, {
          membersFor: () => signal([person(ME, 'Me'), BOB_ROW]),
          invitedFor: () => signal([person(CAROL, 'Carol')]),
        }),
        MockProvider(TrustUsersService, {
          userTrust: (id: string) => trust.get(id)!,
          userSessions: (id: string) => lists.get(id)!,
          retainUserSessions: () => release,
        }),
      ],
    });
  const shown = () => screen.queryByTestId('unsigned-sessions-banner');

  it('is hidden while everyone signed their sessions', async () => {
    await banner();
    expect(shown()).toBeNull();
  });

  it('names a verified member and opens their card', async () => {
    lists.get(BOB)!.set(sessions('GHOST'));
    const member = vi.fn();
    await banner({ member });

    expect(shown()).toHaveTextContent(
      'Bob has a session they haven’t verified. It can’t read new messages.',
    );
    fireEvent.click(screen.getByRole('button', { name: 'View Bob' }));
    expect(member).toHaveBeenCalledExactlyOnceWith(BOB_ROW);
  });

  it("puts the person's own sessions first and opens them", async () => {
    lists.get(ME)!.set(sessions('GHOST'));
    lists.get(BOB)!.set(sessions('GHOST'));
    const ownSessions = vi.fn();
    await banner({ ownSessions });

    expect(shown()).toHaveTextContent(
      'One of your sessions isn’t verified. It can’t read new messages.',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Review sessions' }));
    expect(ownSessions).toHaveBeenCalledOnce();
  });

  it('counts several people, invited ones too', async () => {
    lists.get(BOB)!.set(sessions('GHOST'));
    lists.get(CAROL)!.set(sessions('GHOST'));
    await banner();
    expect(shown()).toHaveTextContent('2 people have sessions');
  });

  it('says nothing about a person nobody verified', async () => {
    trust.get(BOB)!.set('unverified');
    lists.get(BOB)!.set({
      kind: 'unchecked',
      sessions: [{ deviceId: 'G', shownId: 'G', name: 'G', verified: false }],
    });
    await banner();
    expect(shown()).toBeNull();
  });

  it('is hidden in an unencrypted room and for another account', async () => {
    lists.get(BOB)!.set(sessions('GHOST'));
    encrypted.set(false);
    const { fixture } = await banner();
    expect(shown()).toBeNull();
    encrypted.set(true);
    active.set('@other:hs');
    await fixture.whenStable();
    expect(shown()).toBeNull();
  });

  it('stays hidden after Hide until another unsigned session turns up', async () => {
    lists.get(BOB)!.set(sessions('GHOST'));
    const { fixture } = await banner();
    fireEvent.click(screen.getByRole('button', { name: 'Hide' }));
    await fixture.whenStable();
    expect(shown()).toBeNull();

    lists.get(BOB)!.set(sessions('GHOST', 'GHOST2'));
    await fixture.whenStable();
    expect(shown()).toHaveTextContent('Bob has a session');
  });

  it("shows the others once the person's own sessions are hidden", async () => {
    lists.get(ME)!.set(sessions('GHOST'));
    lists.get(BOB)!.set(sessions('GHOST'));
    const { fixture } = await banner();
    fireEvent.click(screen.getByRole('button', { name: 'Hide' }));
    await fixture.whenStable();
    expect(shown()).toHaveTextContent('Bob has a session');
  });

  it('keeps the session lists when the room list changes', async () => {
    const { fixture } = await banner();
    release.mockClear();
    roomList.update((rooms) => [...rooms]);
    await fixture.whenStable();
    expect(release).not.toHaveBeenCalled();
  });

  it('lets the session lists go when it closes', async () => {
    const { fixture } = await banner();
    release.mockClear();
    fixture.destroy();
    expect(release).toHaveBeenCalledTimes(3);
  });
});
