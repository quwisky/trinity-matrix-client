import { signal } from '@angular/core';
import { TrnDialogRef } from '@trinity/components/overlay';
import { render, TIMERS_AND_DATE } from '@trinity/testing';
import { MockComponent, MockProvider } from 'ng-mocks';
import { of, throwError, type Observable } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  IdentityPresenceService,
  IdentityService,
  type IdentitySummary,
  type PresenceDetails,
} from '@trinity/data-access/identity';
import {
  RoomMembersService,
  type MemberSummary,
} from '@trinity/data-access/room-administration';
import { AvatarComponent } from '@trinity/components/generic-content';
import { UserCardComponent } from './user-card.component';

const BOB: MemberSummary = {
  userId: '@bob:hs',
  roomDisplayName: 'Bobby',
  roomInitial: 'B',
  roomAvatarMxc: null,
  powerLevel: 0,
  isCreator: false,
};

async function setup(
  options: {
    profile?: IdentitySummary;
    members?: readonly MemberSummary[];
    canMention?: boolean;
    selfId?: string;
    statusMessage?: string;
    timeZone?: Observable<string | null>;
  } = {},
) {
  const close = vi.fn();
  const details: PresenceDetails | null = options.statusMessage
    ? {
        state: 'online',
        statusMessage: options.statusMessage,
        lastActiveAt: null,
        currentlyActive: true,
      }
    : null;
  const { fixture, container } = await render(UserCardComponent, {
    inputs: {
      userId: '@bob:hs',
      roomId: '!room:hs',
      canMention: options.canMention ?? false,
    },
    providers: [
      { provide: TrnDialogRef, useValue: { close } },
      MockProvider(IdentityService, {
        lookup: () =>
          of(
            options.profile ?? {
              userId: '@bob:hs',
              displayName: 'Bob',
              avatarMxc: 'mxc://hs/b',
            },
          ),
        lookupTimeZone: () => options.timeZone ?? of(null),
        activeUserId: signal(options.selfId ?? '@me:hs').asReadonly(),
      }),
      MockProvider(IdentityPresenceService, {
        presenceFor: () => signal('online' as const).asReadonly(),
        presenceDetailsFor: () => signal(details).asReadonly(),
      }),
      MockProvider(RoomMembersService, {
        membersFor: () => signal(options.members ?? []).asReadonly(),
      }),
    ],
    componentImports: [MockComponent(AvatarComponent)],
  });
  const find = (id: string) =>
    container.querySelector<HTMLElement>(`[data-testid=user-card-${id}]`);
  return { cmp: fixture.componentInstance, fixture, container, close, find };
}

describe('UserCardComponent', () => {
  it('shows the fetched display name and user id', async () => {
    const { container } = await setup();
    const text = container.textContent ?? '';
    expect(text).toContain('Bob');
    expect(text).toContain('@bob:hs');
  });

  it('falls back to the user id when there is no display name', async () => {
    const { cmp } = await setup({
      profile: { userId: '@bob:hs', displayName: '', avatarMxc: null },
    });
    expect(cmp.displayName()).toBe('@bob:hs');
  });

  it('shows the room display name and an Admin badge for a member with power 100', async () => {
    const { find } = await setup({ members: [{ ...BOB, powerLevel: 100 }] });
    expect(find('name')?.textContent).toContain('Bobby');
    expect(find('role')?.textContent?.trim()).toBe('Admin');
  });

  it('names the role by a translation key, not by fixed English', async () => {
    const { cmp } = await setup({ members: [{ ...BOB, powerLevel: 50 }] });
    expect(cmp.role()).toBe('moderator');
  });

  it('hides Mention for someone who is no longer a member of the room', async () => {
    const { find } = await setup({ members: [], canMention: true });
    expect(find('message')).not.toBeNull();
    expect(find('mention')).toBeNull();
  });

  it('shows no badge for a plain member', async () => {
    const { find } = await setup({ members: [BOB] });
    expect(find('role')).toBeNull();
    expect(find('profile')).not.toBeNull();
  });

  it('shows the status message', async () => {
    const { find } = await setup({ statusMessage: 'on holiday' });
    expect(find('status')?.textContent?.trim()).toBe('on holiday');
  });

  it('hides the badge and the profile link when the user is not a member of the room', async () => {
    const { find } = await setup({ members: [] });
    expect(find('role')).toBeNull();
    expect(find('profile')).toBeNull();
  });

  it('hides Message and Mention on your own card', async () => {
    const { find } = await setup({ selfId: '@bob:hs', canMention: true });
    expect(find('message')).toBeNull();
    expect(find('mention')).toBeNull();
  });

  it('hides Mention unless canMention is set', async () => {
    expect((await setup()).find('mention')).toBeNull();
  });

  it.each(['message', 'mention', 'profile'] as const)(
    'closes with %s from its button',
    async (action) => {
      const { find, close } = await setup({
        members: [BOB],
        canMention: true,
      });
      find(action)!.click();
      expect(close).toHaveBeenCalledWith(action);
    },
  );

  describe('local time', () => {
    afterEach(() => vi.useRealTimers());

    it('shows their local time with the zone offset', async () => {
      vi.useFakeTimers(TIMERS_AND_DATE);
      vi.setSystemTime(new Date('2026-01-15T01:05:20Z'));

      const { find } = await setup({ timeZone: of('Asia/Tokyo') });

      const text = find('local-time')?.textContent ?? '';
      expect(text).toMatch(/10:05/);
      expect(text).toContain('GMT+9');
      expect(text).toContain('for them');
    });

    it('shows no time for someone who shares no time zone', async () => {
      const { find } = await setup({ timeZone: of(null) });

      expect(find('local-time')).toBeNull();
    });

    it('shows no time on your own card', async () => {
      const { find } = await setup({
        timeZone: of('Asia/Tokyo'),
        selfId: '@bob:hs',
      });

      expect(find('local-time')).toBeNull();
    });

    it('shows no time, and no error, when the read fails', async () => {
      const { find, container } = await setup({
        timeZone: throwError(() => new Error('offline')),
      });

      expect(find('local-time')).toBeNull();
      expect(container.textContent).toContain('Bob');
    });

    it('moves on when the minute turns, and stops once the card closes', async () => {
      vi.useFakeTimers(TIMERS_AND_DATE);
      vi.setSystemTime(new Date('2026-01-15T01:05:20Z'));
      const { find, fixture } = await setup({ timeZone: of('Asia/Tokyo') });

      vi.advanceTimersByTime(39_999);
      fixture.detectChanges();
      expect(find('local-time')?.textContent).toMatch(/10:05/);

      vi.advanceTimersByTime(1);
      fixture.detectChanges();
      expect(find('local-time')?.textContent).toMatch(/10:06/);

      vi.advanceTimersByTime(60_000);
      fixture.detectChanges();
      expect(find('local-time')?.textContent).toMatch(/10:07/);

      fixture.destroy();
      expect(vi.getTimerCount()).toBe(0);
    });
  });
});
