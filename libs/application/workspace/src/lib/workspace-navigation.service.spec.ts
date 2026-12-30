import { ErrorHandler, signal, type WritableSignal } from '@angular/core';
import { liveConsumers } from '@trinity/testing';
import { TestBed } from '@angular/core/testing';
import { convertToParamMap } from '@angular/router';
import { type AccountSwitchOutcome } from '@trinity/data-access/accounts';
import {
  Observable,
  Subject,
  delay,
  firstValueFrom,
  from,
  map,
  of,
  switchMap,
  tap,
  throwError,
} from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { encodeRoomSegment } from '@trinity/util/matrix';
import type { WorkspaceNavigationScope } from './workspace-navigation.models';
import { WorkspaceVisitHistoryService } from './workspace-visit-history.service';
import {
  ALICE,
  BOB,
  ROOM,
  go,
  harness,
  settle,
} from './workspace-navigation.spec-harness';

/** The client of `accountId` no longer holds `roomId`, as after a sync dropping it. */
function drop(
  h: ReturnType<typeof harness>,
  accountId: string,
  roomId: string,
): void {
  h.held.update((held) => ({
    ...held,
    [accountId]: (held[accountId] ?? []).filter((id) => id !== roomId),
  }));
}

afterEach(() => TestBed.resetTestingModule());

describe('WorkspaceNavigationService', () => {
  it('canonicalizes a bare route even when its destination matches the active Workspace', async () => {
    const h = harness();

    await vi.waitFor(() =>
      expect(h.navigate).toHaveBeenCalledWith(['/rooms'], {
        queryParams: { account: ALICE },
        replaceUrl: true,
      }),
    );
    expect(h.service.view()).toEqual({
      accountId: ALICE,
      scope: { kind: 'recent' },
      roomId: null,
      pane: 'list',
      panel: null,
    });
    expect(h.conversations.focus).not.toHaveBeenCalled();
    expect(h.conversations.blur).not.toHaveBeenCalled();
    expect(h.media.releaseAll).not.toHaveBeenCalled();
  });

  it('commits a canonical external Back destination without redundantly navigating', async () => {
    const h = harness({
      routeAccountId: ALICE,
      routeRoomId: ROOM,
      routeView: 'rooms',
    });
    h.navigate.mockClear();
    h.conversations.blur.mockClear();

    h.paramMap.next(convertToParamMap({}));
    h.queryParamMap.next(convertToParamMap({ account: ALICE, view: 'rooms' }));

    await vi.waitFor(() =>
      expect(h.service.view()).toEqual({
        accountId: ALICE,
        scope: { kind: 'rooms' },
        roomId: null,
        pane: 'list',
        panel: null,
      }),
    );
    expect(h.navigate).not.toHaveBeenCalled();
    expect(h.conversations.blur).toHaveBeenCalled();
  });

  it('releases projections outside Workspace and restores them on return', async () => {
    const h = harness({ routeAccountId: ALICE, routeRoomId: ROOM });
    h.navigate.mockClear();
    h.conversations.focus.mockClear();
    h.conversations.blur.mockClear();
    h.media.releaseAll.mockClear();

    h.locationMode.next('outside');

    await vi.waitFor(() => expect(h.conversations.blur).toHaveBeenCalledOnce());
    expect(h.media.releaseAll).toHaveBeenCalledOnce();

    h.conversations.focus.mockClear();
    h.locationMode.next('workspace');

    await vi.waitFor(() =>
      expect(h.conversations.focus).toHaveBeenCalledWith({
        accountId: ALICE,
        roomId: ROOM,
      }),
    );
    expect(h.navigate).not.toHaveBeenCalled();
  });

  it('keeps following the address bar after an Account switch fails with an error', async () => {
    const h = harness({ routeAccountId: ALICE, routeRoomId: ROOM });
    const handleError = vi
      .spyOn(TestBed.inject(ErrorHandler), 'handleError')
      .mockReturnValue();
    const defect = new Error('defect');
    h.switchActiveAccount.mockReturnValueOnce(throwError(() => defect));

    h.queryParamMap.next(convertToParamMap({ account: BOB }));
    await settle();
    expect(handleError).toHaveBeenCalledExactlyOnceWith(defect);

    h.queryParamMap.next(convertToParamMap({ account: BOB, view: 'rooms' }));
    await vi.waitFor(() => expect(h.service.view().accountId).toBe(BOB));
  });

  it('opens an inactive notification destination and publishes its event anchor after repair', async () => {
    const h = harness({
      routeAccountId: BOB,
      routeRoomId: ROOM,
      routeEventId: '$notification',
    });

    await vi.waitFor(() =>
      expect(h.service.eventTarget()).toMatchObject({
        eventId: '$notification',
      }),
    );
    expect(h.service.view()).toMatchObject({
      accountId: BOB,
      roomId: ROOM,
      pane: 'conversation',
      panel: null,
    });
    expect(h.conversations.focus).toHaveBeenLastCalledWith({
      accountId: BOB,
      roomId: ROOM,
    });
  });

  it('keeps a notification for a room the live Account has not synced yet', async () => {
    const h = harness({
      routeAccountId: BOB,
      routeRoomId: '!missing:example.org',
      routeEventId: '$notification',
    });

    await vi.waitFor(() => expect(h.service.view().accountId).toBe(BOB));
    expect(h.service.view()).toMatchObject({
      roomId: '!missing:example.org',
      pane: 'conversation',
      panel: null,
    });
    // The anchor must survive for a room the client has yet to hold: the list jumps to it
    // once the room loads.
    expect(h.service.eventTarget()).toMatchObject({ eventId: '$notification' });
  });

  it('repairs a room alias segment to the list', async () => {
    const h = harness({
      routeAccountId: ALICE,
      routeRoomId: '#alias:example.org',
    });

    await vi.waitFor(() =>
      expect(h.navigate).toHaveBeenCalledWith(['/rooms'], {
        queryParams: { account: ALICE },
        replaceUrl: true,
      }),
    );
    expect(h.service.view()).toMatchObject({ roomId: null, pane: 'list' });
  });

  it('repairs a room on an Account whose client is not live to the list', async () => {
    const h = harness({
      routeAccountId: ALICE,
      rooms: { [ALICE]: [ROOM] },
    });
    h.navigate.mockClear();

    await go(h, {
      kind: 'restoration',
      accountId: ALICE,
      scope: { kind: 'recent' },
      roomId: ROOM,
      pane: 'conversation',
      panel: null,
      canonical: false,
    });
    h.activeAccountId.set(BOB);
    h.navigate.mockClear();
    await go(h, {
      kind: 'restoration',
      accountId: BOB,
      scope: { kind: 'recent' },
      roomId: ROOM,
      pane: 'conversation',
      panel: null,
      canonical: false,
    });
    expect(h.service.view()).toMatchObject({ roomId: null, pane: 'list' });
    expect(h.navigate).toHaveBeenLastCalledWith(['/rooms'], {
      queryParams: { account: BOB },
      replaceUrl: true,
    });
  });

  it('clears a restored room’s marked-unread flag as it opens', async () => {
    const h = harness({ routeAccountId: ALICE, routeRoomId: ROOM });

    await vi.waitFor(() =>
      expect(h.rooms.clearMarkedUnread).toHaveBeenCalledExactlyOnceWith(ROOM),
    );
  });

  it('keeps a restored room’s marked-unread flag behind App lock until unlock', async () => {
    const attentive = signal(false);
    const h = harness({ routeAccountId: ALICE, routeRoomId: ROOM, attentive });
    await vi.waitFor(() =>
      expect(h.conversations.focus).toHaveBeenCalledWith({
        accountId: ALICE,
        roomId: ROOM,
      }),
    );
    TestBed.tick();
    expect(h.rooms.clearMarkedUnread).not.toHaveBeenCalled();

    attentive.set(true);
    TestBed.tick();
    expect(h.rooms.clearMarkedUnread).toHaveBeenCalledExactlyOnceWith(ROOM);
  });

  it('does not clear the flag of a room left before unlock', async () => {
    const attentive = signal(false);
    const h = harness({ routeAccountId: ALICE, routeRoomId: ROOM, attentive });
    await vi.waitFor(() => expect(h.conversations.focus).toHaveBeenCalled());
    TestBed.tick();

    h.paramMap.next(convertToParamMap({}));
    h.queryParamMap.next(convertToParamMap({ account: ALICE }));
    await vi.waitFor(() =>
      expect(h.service.view()).toMatchObject({ roomId: null }),
    );
    // The cancelled wait stops watching instead of living as long as the root service.
    expect(liveConsumers(attentive)).toBe(0);
    attentive.set(true);
    TestBed.tick();

    expect(h.rooms.clearMarkedUnread).not.toHaveBeenCalled();
  });

  it('seeds a cold start naming an unconfirmed room on the active Account', async () => {
    const h = harness({
      routeAccountId: ALICE,
      routeRoomId: '!pending:example.org',
    });

    expect(h.service.view()).toMatchObject({
      accountId: ALICE,
      roomId: '!pending:example.org',
    });
  });

  it('restores an inactive Account deep link before atomically focusing its Conversation', async () => {
    const h = harness({
      routeAccountId: BOB,
      routeRoomId: ROOM,
    });

    await vi.waitFor(() => {
      expect(h.service.view()).toEqual({
        accountId: BOB,
        scope: { kind: 'recent' },
        roomId: ROOM,
        pane: 'conversation',
        panel: null,
      });
    });
    expect(h.switchActiveAccount).toHaveBeenCalledWith(
      BOB,
      expect.objectContaining({
        prepare: expect.any(Function),
        onCommitStarted: expect.any(Function),
      }),
    );
    expect(h.conversations.focus).toHaveBeenLastCalledWith({
      accountId: BOB,
      roomId: ROOM,
    });
    expect(h.navigate).not.toHaveBeenCalled();
  });

  describe('a URL naming an Account that still restores after the start', () => {
    const start = (settingsOpen?: WritableSignal<boolean>) =>
      harness({
        settingsOpen,
        routeAccountId: BOB,
        routeRoomId: ROOM,
        routeEventId: '$event',
        restoring: [BOB],
      });

    it('opens once the Account has restored', async () => {
      const h = start();
      await settle();
      expect(h.service.view().accountId).toBe(ALICE);

      h.restoring.set(new Set());
      await settle();

      expect(h.service.view()).toMatchObject({ accountId: BOB, roomId: ROOM });
      expect(h.service.eventTarget()).toEqual({ eventId: '$event' });
    });

    it('is given up when the person opens something else meanwhile', async () => {
      const h = start();
      await settle();

      await go(h, {
        kind: 'room',
        accountId: ALICE,
        roomId: ROOM,
        origin: 'shortcut',
      });
      h.restoring.set(new Set());
      await settle();

      expect(h.service.view()).toMatchObject({
        accountId: ALICE,
        roomId: ROOM,
      });
      expect(h.switchActiveAccount).not.toHaveBeenCalled();
    });

    it.each([
      ['is given up when Settings opens over the rooms meanwhile', false, 0],
      ['still opens when Settings was open before', true, 1],
    ])('%s', async (_name, openBefore, switches) => {
      const settings = signal(openBefore);
      const h = start(settings);
      await settle();

      settings.set(true);
      await settle();
      h.restoring.set(new Set());
      await settle();

      expect(h.switchActiveAccount).toHaveBeenCalledTimes(switches);
    });

    it('leaves the active Account usable when the Account fails to restore', async () => {
      const h = harness({
        routeAccountId: BOB,
        rooms: { [ALICE]: [ROOM] },
        restoring: [BOB],
      });
      h.restoring.set(new Set());
      await settle();

      await go(h, {
        kind: 'room',
        accountId: ALICE,
        roomId: ROOM,
        origin: 'shortcut',
      });

      expect(h.service.view()).toMatchObject({
        accountId: ALICE,
        roomId: ROOM,
      });
    });

    it('lets a notification tapped at that moment open too', async () => {
      const h = start();
      await settle();
      let resolve: (navigated: boolean) => void = () => undefined;
      h.restoring.set(new Set());
      const prepared = new Promise<boolean>((done) => (resolve = done));
      const switchAccount = h.switchActiveAccount.getMockImplementation()!;
      h.switchActiveAccount.mockImplementationOnce((accountId, coordination) =>
        from(prepared).pipe(
          switchMap(() => switchAccount(accountId, coordination)),
        ),
      );
      TestBed.tick();

      const tapped = go(h, {
        kind: 'notification',
        accountId: BOB,
        roomId: ROOM,
        eventId: '$event',
      });
      resolve(true);
      await settle();

      expect((await tapped).kind).toBe('ready');
      expect(h.service.view()).toMatchObject({ accountId: BOB, roomId: ROOM });
    });
  });

  it('keeps the view unchanged until a user URL push succeeds', async () => {
    const h = harness({ routeAccountId: ALICE });
    const navigation = new Subject<boolean>();
    h.navigate.mockImplementationOnce(() => firstValueFrom(navigation));
    const result = go(h, {
      kind: 'room',
      accountId: ALICE,
      roomId: ROOM,
      scope: { kind: 'rooms' },
      origin: 'room-list',
    });

    expect(h.service.view()).toEqual({
      accountId: ALICE,
      scope: { kind: 'recent' },
      roomId: null,
      pane: 'list',
      panel: null,
    });
    expect(h.navigate).toHaveBeenLastCalledWith(
      ['/rooms', encodeRoomSegment(ROOM)],
      {
        queryParams: { account: ALICE, view: 'rooms' },
        replaceUrl: false,
      },
    );

    navigation.next(true);
    navigation.complete();
    await expect(result).resolves.toMatchObject({
      kind: 'ready',
      change: 'committed',
    });
    expect(h.service.view()).toMatchObject({
      accountId: ALICE,
      roomId: ROOM,
      pane: 'conversation',
      panel: null,
    });
  });

  it('treats selecting the exact active destination as a successful no-op', async () => {
    const h = harness({ routeAccountId: ALICE, routeRoomId: ROOM });
    h.navigate.mockClear();
    h.navigate.mockResolvedValueOnce(false);
    h.conversations.focus.mockClear();
    h.conversations.blur.mockClear();
    h.media.releaseAll.mockClear();

    await expect(
      firstValueFrom(
        h.service.navigate({
          kind: 'room',
          accountId: ALICE,
          roomId: ROOM,
          origin: 'room-list',
        }),
      ),
    ).resolves.toEqual({ kind: 'ready', change: 'unchanged' });
    expect(h.navigate).not.toHaveBeenCalled();
    expect(h.conversations.focus).not.toHaveBeenCalled();
    expect(h.conversations.blur).not.toHaveBeenCalled();
    expect(h.media.releaseAll).not.toHaveBeenCalled();
  });

  describe('semantic Room navigation', () => {
    it('resolves an exact Room intent without exposing destination or history policy', async () => {
      const h = harness({ routeAccountId: ALICE });
      h.navigate.mockClear();

      await expect(
        firstValueFrom(
          h.service.navigate({
            kind: 'room',
            accountId: BOB,
            roomId: ROOM,
            origin: 'room-list',
          }),
        ),
      ).resolves.toMatchObject({
        kind: 'ready',
        change: 'committed',
      });
      expect(h.service.view()).toEqual({
        accountId: BOB,
        scope: { kind: 'recent' },
        roomId: ROOM,
        pane: 'conversation',
        panel: null,
      });
      expect(h.navigate).toHaveBeenLastCalledWith(
        ['/rooms', encodeRoomSegment(ROOM)],
        {
          queryParams: { account: BOB },
          replaceUrl: false,
        },
      );
    });

    it('keeps exact-current selection unchanged but opens a retained compact Room', async () => {
      const h = harness({
        routeAccountId: ALICE,
        routeRoomId: ROOM,
        compact: true,
      });
      const intent = {
        kind: 'room',
        accountId: ALICE,
        roomId: ROOM,
        origin: 'room-list',
      } as const;
      h.navigate.mockClear();
      h.conversations.focus.mockClear();
      h.conversations.blur.mockClear();
      h.media.releaseAll.mockClear();

      await expect(
        firstValueFrom(h.service.navigate(intent)),
      ).resolves.toMatchObject({
        kind: 'ready',
        change: 'unchanged',
      });
      expect(h.navigate).not.toHaveBeenCalled();
      expect(h.conversations.focus).not.toHaveBeenCalled();
      expect(h.conversations.blur).not.toHaveBeenCalled();
      expect(h.media.releaseAll).not.toHaveBeenCalled();

      await go(h, { kind: 'list', origin: 'compact-close' });
      h.navigate.mockClear();
      h.conversations.focus.mockClear();

      await expect(
        firstValueFrom(h.service.navigate(intent)),
      ).resolves.toMatchObject({
        kind: 'ready',
        change: 'committed',
      });
      expect(h.service.view()).toMatchObject({
        roomId: ROOM,
        pane: 'conversation',
        panel: null,
      });
      expect(h.navigate).toHaveBeenCalledOnce();
      expect(h.conversations.focus).toHaveBeenCalledWith({
        accountId: ALICE,
        roomId: ROOM,
      });
    });

    it('is cold, joins an identical intent, and types conflicts', async () => {
      const h = harness({ routeAccountId: ALICE });
      const navigation = new Subject<boolean>();
      h.navigate.mockImplementationOnce(() => firstValueFrom(navigation));
      h.navigate.mockClear();
      const intent = {
        kind: 'room',
        accountId: ALICE,
        roomId: ROOM,
        origin: 'room-list',
      } as const;
      const command = h.service.navigate(intent);

      expect(h.navigate).not.toHaveBeenCalled();
      const first = firstValueFrom(command);
      const joined = firstValueFrom(command);
      await expect(
        firstValueFrom(h.service.navigate({ ...intent, accountId: BOB })),
      ).resolves.toEqual({
        kind: 'unavailable',
        reason: 'transition-in-progress',
      });
      expect(h.navigate).toHaveBeenCalledOnce();

      navigation.next(true);
      navigation.complete();
      await expect(first).resolves.toMatchObject({ kind: 'ready' });
      await expect(joined).resolves.toMatchObject({ kind: 'ready' });
    });

    it('does not join matching destinations with different history policy', async () => {
      const h = harness({ routeAccountId: ALICE, routeRoomId: ROOM });
      const navigation = new Subject<boolean>();
      h.navigate.mockImplementationOnce(() => firstValueFrom(navigation));
      h.navigate.mockClear();

      const close = go(h, { kind: 'list', origin: 'compact-close' });
      await expect(
        firstValueFrom(
          h.service.navigate({ kind: 'list', origin: 'workspace-back' }),
        ),
      ).resolves.toEqual({
        kind: 'unavailable',
        reason: 'transition-in-progress',
      });

      navigation.next(true);
      navigation.complete();
      await expect(close).resolves.toMatchObject({ kind: 'ready' });
    });

    it('returns a typed failure when a different Room location is rejected', async () => {
      const h = harness({ routeAccountId: ALICE });
      h.navigate.mockResolvedValueOnce(false);

      await expect(
        firstValueFrom(
          h.service.navigate({
            kind: 'room',
            accountId: ALICE,
            roomId: ROOM,
            origin: 'room-list',
          }),
        ),
      ).resolves.toMatchObject({
        kind: 'unavailable',
        reason: 'navigation-rejected',
      });
      expect(h.service.view()).toMatchObject({ roomId: null, pane: 'list' });
    });

    it('keeps the media of a Room that stays open, and releases it when another opens', async () => {
      const h = harness({
        routeAccountId: ALICE,
        routeRoomId: ROOM,
        compact: true,
      });
      await settle();
      h.media.releaseAll.mockClear();

      await go(h, {
        kind: 'scope',
        accountId: ALICE,
        scope: { kind: 'home' },
      });
      await go(h, { kind: 'list', origin: 'compact-close' });
      await go(h, {
        kind: 'room',
        accountId: ALICE,
        roomId: ROOM,
        origin: 'room-list',
      });
      expect(h.service.view()).toMatchObject({
        roomId: ROOM,
        pane: 'conversation',
      });
      expect(h.media.releaseAll).not.toHaveBeenCalled();

      await go(h, {
        kind: 'room',
        accountId: BOB,
        roomId: ROOM,
        origin: 'room-list',
      });
      expect(h.media.releaseAll).toHaveBeenCalled();
    });

    it('derives Account and scope destinations inside Workspace', async () => {
      const spaceId = '!space:example.org';
      const h = harness({
        routeAccountId: ALICE,
        rooms: { [ALICE]: [ROOM], [BOB]: [ROOM, spaceId] },
      });
      h.navigate.mockClear();

      await expect(
        firstValueFrom(
          h.service.navigate({
            kind: 'account',
            accountId: BOB,
          }),
        ),
      ).resolves.toMatchObject({ kind: 'ready', change: 'committed' });
      expect(h.service.view()).toEqual({
        accountId: BOB,
        scope: { kind: 'home' },
        roomId: null,
        pane: 'list',
        panel: null,
      });

      await expect(
        firstValueFrom(
          h.service.navigate({
            kind: 'scope',
            accountId: BOB,
            scope: { kind: 'space', spaceId },
          }),
        ),
      ).resolves.toMatchObject({ kind: 'ready', change: 'committed' });
      expect(h.service.view()).toEqual({
        accountId: BOB,
        scope: { kind: 'space', spaceId },
        roomId: null,
        pane: 'list',
        panel: null,
      });
      expect(h.navigate).toHaveBeenLastCalledWith(['/rooms'], {
        queryParams: { account: BOB, space: encodeRoomSegment(spaceId) },
        replaceUrl: false,
      });
    });

    describe('in the mixed view', () => {
      const SPACE = '!space:example.org';
      // ALICE holds the space; BOB holds only the room the space lists.
      const mixed = { accountIds: [ALICE, BOB], spaceIds: [SPACE] };
      const rooms = { [ALICE]: [SPACE], [BOB]: [ROOM] };

      it('keeps a space another selected Account holds when opening its room as BOB (#1369)', async () => {
        const h = harness({ routeAccountId: ALICE, rooms, mixed });
        await go(h, {
          kind: 'scope',
          accountId: ALICE,
          scope: { kind: 'space', spaceId: SPACE },
        });

        await expect(
          firstValueFrom(
            h.service.navigate({
              kind: 'room',
              accountId: BOB,
              roomId: ROOM,
              origin: 'room-list',
            }),
          ),
        ).resolves.toMatchObject({ kind: 'ready', change: 'committed' });
        expect(h.switchActiveAccount).toHaveBeenCalledWith(
          BOB,
          expect.anything(),
        );
        expect(h.service.view()).toEqual({
          accountId: BOB,
          scope: { kind: 'space', spaceId: SPACE },
          roomId: ROOM,
          pane: 'conversation',
          panel: null,
        });
        expect(h.navigate).toHaveBeenLastCalledWith(
          ['/rooms', encodeRoomSegment(ROOM)],
          {
            queryParams: { account: BOB, space: encodeRoomSegment(SPACE) },
            replaceUrl: false,
          },
        );
      });

      it('restores that space and room on BOB while ALICE still holds the space', async () => {
        const h = harness({
          accountId: BOB,
          routeAccountId: BOB,
          routeSpaceId: SPACE,
          routeRoomId: ROOM,
          rooms,
          mixed,
        });

        await vi.waitFor(() =>
          expect(h.conversations.focus).toHaveBeenCalled(),
        );
        expect(h.service.view()).toEqual({
          accountId: BOB,
          scope: { kind: 'space', spaceId: SPACE },
          roomId: ROOM,
          pane: 'conversation',
          panel: null,
        });
      });

      it('repairs the space to Recent, keeping the room, once no selected Account holds it', async () => {
        const h = harness({
          accountId: BOB,
          routeAccountId: BOB,
          routeSpaceId: SPACE,
          routeRoomId: ROOM,
          rooms,
          mixed: { accountIds: [BOB], spaceIds: [] },
        });

        await vi.waitFor(() =>
          expect(h.service.view()).toEqual({
            accountId: BOB,
            scope: { kind: 'recent' },
            roomId: ROOM,
            pane: 'conversation',
            panel: null,
          }),
        );
      });

      it('returns BOB to Recent with his room once the Account holding the space is unticked (#1402)', async () => {
        const h = harness({
          accountId: BOB,
          routeAccountId: BOB,
          routeSpaceId: SPACE,
          routeRoomId: ROOM,
          rooms,
          mixed,
        });
        await vi.waitFor(() =>
          expect(h.service.view().scope).toEqual({
            kind: 'space',
            spaceId: SPACE,
          }),
        );
        h.navigate.mockClear();

        h.mixed.set({ accountIds: [BOB], spaceIds: [] });

        await vi.waitFor(() => {
          TestBed.tick();
          expect(h.service.view()).toEqual({
            accountId: BOB,
            scope: { kind: 'recent' },
            roomId: ROOM,
            pane: 'conversation',
            panel: null,
          });
        });
        expect(h.navigate).toHaveBeenCalledExactlyOnceWith(
          ['/rooms', encodeRoomSegment(ROOM)],
          { queryParams: { account: BOB }, replaceUrl: true },
        );
      });
    });

    // SpacesService.openSpace can wait for the Account to join the space; that wait is a
    // lifetime, owned by the committed view rather than finishing on its own.
    it('holds the open space for the committed view only: a new view, leaving Workspace and teardown end it', async () => {
      const SPACE = '!space:example.org';
      const h = harness({
        routeAccountId: ALICE,
        rooms: { [ALICE]: [ROOM, SPACE], [BOB]: [ROOM] },
      });
      await settle();
      const lifetimes: { spaceId: string | null; ended: boolean }[] = [];
      h.spaces.openSpace.mockImplementation(
        (spaceId) =>
          new Observable<void>(() => {
            const lifetime = { spaceId, ended: false };
            lifetimes.push(lifetime);
            return () => (lifetime.ended = true);
          }),
      );
      const open = (scope: WorkspaceNavigationScope) =>
        go(h, { kind: 'scope', accountId: ALICE, scope });

      await open({ kind: 'space', spaceId: SPACE });
      expect(lifetimes).toEqual([{ spaceId: SPACE, ended: false }]);

      await open({ kind: 'recent' });
      expect(lifetimes[0].ended).toBe(true);
      await open({ kind: 'space', spaceId: SPACE });
      expect(lifetimes.at(-1)).toEqual({ spaceId: SPACE, ended: false });

      h.locationMode.next('outside');
      await settle();
      expect(lifetimes.at(-1)?.ended).toBe(true);

      h.locationMode.next('workspace');
      await settle();
      expect(lifetimes.at(-1)).toEqual({ spaceId: SPACE, ended: false });

      TestBed.resetTestingModule();
      expect(lifetimes.every((lifetime) => lifetime.ended)).toBe(true);
    });

    describe('a space its Account has not synced yet (#1401)', () => {
      const SPACE = '!space:example.org';
      const restored = {
        routeAccountId: ALICE,
        routeSpaceId: SPACE,
        routeRoomId: ROOM,
        rooms: { [ALICE]: [ROOM], [BOB]: [ROOM] },
        synced: [BOB],
      } as const;
      const inSpace = {
        accountId: ALICE,
        scope: { kind: 'space', spaceId: SPACE },
        roomId: ROOM,
        pane: 'conversation',
        panel: null,
      } as const;

      it('seeds a cold start naming an unconfirmed space', () => {
        const h = harness(restored);

        expect(h.service.view()).toEqual(inSpace);
      });

      it('keeps a restored space its Account has not confirmed, with its room, writing no URL', async () => {
        const h = harness(restored);

        await vi.waitFor(() =>
          expect(h.conversations.focus).toHaveBeenCalledWith({
            accountId: ALICE,
            roomId: ROOM,
          }),
        );
        await settle();
        expect(h.service.view()).toEqual(inSpace);
        expect(h.navigate).not.toHaveBeenCalled();
        expect(h.spaces.openSpace).toHaveBeenLastCalledWith(SPACE);
      });

      it('keeps it once the Account syncs and holds it', async () => {
        const h = harness(restored);
        await settle();

        h.held.update((held) => ({ ...held, [ALICE]: [ROOM, SPACE] }));
        h.synced.set(new Set([ALICE, BOB]));
        await settle();

        expect(h.service.view()).toEqual(inSpace);
        expect(h.navigate).not.toHaveBeenCalled();
      });

      it('falls back to Recent once synced without it, keeping the room, replacing history, recording no visit', async () => {
        const h = harness(restored);
        await settle();
        const record = vi.spyOn(
          TestBed.inject(WorkspaceVisitHistoryService),
          'record',
        );

        h.synced.set(new Set([ALICE, BOB]));

        await vi.waitFor(() => {
          TestBed.tick();
          expect(h.service.view()).toEqual({
            ...inSpace,
            scope: { kind: 'recent' },
          });
        });
        expect(h.navigate).toHaveBeenCalledExactlyOnceWith(
          ['/rooms', encodeRoomSegment(ROOM)],
          { queryParams: { account: ALICE }, replaceUrl: true },
        );
        expect(record).not.toHaveBeenCalled();
        expect(h.conversations.focus).toHaveBeenLastCalledWith({
          accountId: ALICE,
          roomId: ROOM,
        });
      });
    });

    describe('a selected space that disappears (#1402)', () => {
      const SPACE = '!space:example.org';
      const OTHER = '!other:example.org';
      const rooms = { [ALICE]: [ROOM, OTHER, SPACE], [BOB]: [ROOM] };

      async function openInSpace(h: ReturnType<typeof harness>) {
        await go(h, {
          kind: 'room',
          accountId: ALICE,
          roomId: ROOM,
          scope: { kind: 'space', spaceId: SPACE },
          origin: 'room-action',
        });
        await settle();
        h.navigate.mockClear();
      }

      it('returns the rail to Recent and keeps the open room, replacing history', async () => {
        const h = harness({ routeAccountId: ALICE, rooms });
        await openInSpace(h);

        drop(h, ALICE, SPACE);

        await vi.waitFor(() => {
          TestBed.tick();
          expect(h.service.view()).toEqual({
            accountId: ALICE,
            scope: { kind: 'recent' },
            roomId: ROOM,
            pane: 'conversation',
            panel: null,
          });
        });
        expect(h.navigate).toHaveBeenCalledExactlyOnceWith(
          ['/rooms', encodeRoomSegment(ROOM)],
          { queryParams: { account: ALICE }, replaceUrl: true },
        );
      });

      it('keeps the open Room panel through the repair', async () => {
        const h = harness({ routeAccountId: ALICE, rooms });
        await openInSpace(h);
        h.service.openPanel({ kind: 'members' });
        await settle();
        h.navigate.mockClear();

        drop(h, ALICE, SPACE);

        await vi.waitFor(() => {
          TestBed.tick();
          expect(h.service.view()).toMatchObject({
            scope: { kind: 'recent' },
            roomId: ROOM,
            panel: { kind: 'members' },
          });
        });
        expect(h.navigate).toHaveBeenCalledExactlyOnceWith(
          ['/rooms', encodeRoomSegment(ROOM)],
          {
            queryParams: { account: ALICE, panel: 'members' },
            replaceUrl: true,
          },
        );
      });

      // The person did not make this navigation, so it must not move their focus.
      it('projects its repair as a background navigation, unlike a navigation the person made', async () => {
        const h = harness({ routeAccountId: ALICE, rooms });
        await openInSpace(h);
        expect(h.projections.at(-1)).toEqual({
          history: 'push',
          overList: false,
        });

        drop(h, ALICE, SPACE);

        await vi.waitFor(() => {
          TestBed.tick();
          expect(h.service.view().scope).toEqual({ kind: 'recent' });
        });
        expect(h.projections.at(-1)).toEqual({
          history: 'replace',
          overList: false,
          background: true,
        });
      });

      it('does not repair while the space is unconfirmed', async () => {
        const h = harness({ routeAccountId: ALICE, rooms });
        await openInSpace(h);

        // A replacement client that has only replayed a cache without the space.
        h.synced.set(new Set([BOB]));
        drop(h, ALICE, SPACE);
        await settle();

        expect(h.service.view().scope).toEqual({
          kind: 'space',
          spaceId: SPACE,
        });
        expect(h.navigate).not.toHaveBeenCalled();
      });

      /** Open OTHER from the space's list, its Router navigation held until `finish`. */
      function openHeld(h: ReturnType<typeof harness>) {
        const project = h.navigate.getMockImplementation()!;
        let finish!: (navigated: boolean) => void;
        h.navigate.mockImplementationOnce((commands, extras) => {
          void project(commands, extras);
          return new Promise<boolean>((resolve) => (finish = resolve));
        });
        const opened = go(h, {
          kind: 'room',
          accountId: ALICE,
          roomId: OTHER,
          origin: 'room-list',
        });
        return { opened, finish: (navigated: boolean) => finish(navigated) };
      }

      it('does not repair mid-transition, and checks the view it commits', async () => {
        const h = harness({ routeAccountId: ALICE, rooms });
        await openInSpace(h);
        const open = openHeld(h);

        drop(h, ALICE, SPACE);
        await settle();
        expect(h.navigate).toHaveBeenCalledOnce();
        expect(h.service.view().roomId).toBe(ROOM);

        open.finish(true);
        await open.opened;
        await vi.waitFor(() => {
          TestBed.tick();
          expect(h.service.view()).toEqual({
            accountId: ALICE,
            scope: { kind: 'recent' },
            roomId: OTHER,
            pane: 'conversation',
            panel: null,
          });
        });
        expect(h.navigate).toHaveBeenCalledTimes(2);
      });

      it('checks the view again once a transition that did not commit settles', async () => {
        const h = harness({ routeAccountId: ALICE, rooms });
        await openInSpace(h);
        const open = openHeld(h);

        drop(h, ALICE, SPACE);
        await settle();
        open.finish(false);
        await open.opened;

        await vi.waitFor(() => {
          TestBed.tick();
          expect(h.service.view()).toEqual({
            accountId: ALICE,
            scope: { kind: 'recent' },
            roomId: ROOM,
            pane: 'conversation',
            panel: null,
          });
        });
      });

      // Repairing would cancel that navigation and land the person on Recent instead.
      it('does not repair while a navigation the person started is in flight, and checks again once it settles', async () => {
        const h = harness({ routeAccountId: ALICE, rooms });
        await openInSpace(h);

        h.routerNavigating.set(true);
        drop(h, ALICE, SPACE);
        await settle();
        expect(h.navigate).not.toHaveBeenCalled();
        expect(h.service.view().scope).toEqual({
          kind: 'space',
          spaceId: SPACE,
        });

        h.routerNavigating.set(false);

        await vi.waitFor(() => {
          TestBed.tick();
          expect(h.service.view()).toEqual({
            accountId: ALICE,
            scope: { kind: 'recent' },
            roomId: ROOM,
            pane: 'conversation',
            panel: null,
          });
        });
      });

      it("does not repair a space this app is leaving; the leave flow's Home is the only navigation", async () => {
        const h = harness({ routeAccountId: ALICE, rooms });
        await openInSpace(h);

        h.leaving.set(new Set([`${ALICE} ${SPACE}`]));
        drop(h, ALICE, SPACE);
        await settle();
        expect(h.navigate).not.toHaveBeenCalled();

        // What the leave flow does once its request settles: navigate, then clear the mark.
        const home = go(h, {
          kind: 'scope',
          accountId: ALICE,
          scope: { kind: 'home' },
        });
        h.leaving.set(new Set());
        await home;
        await settle();

        expect(h.service.view().scope).toEqual({ kind: 'home' });
        expect(h.navigate).toHaveBeenCalledOnce();
      });

      it('does not repair outside Workspace; the return repairs through restoration', async () => {
        const h = harness({ routeAccountId: ALICE, rooms });
        await openInSpace(h);

        h.locationMode.next('outside');
        drop(h, ALICE, SPACE);
        await settle();
        expect(h.navigate).not.toHaveBeenCalled();

        h.locationMode.next('workspace');

        await vi.waitFor(() =>
          expect(h.service.view()).toEqual({
            accountId: ALICE,
            scope: { kind: 'recent' },
            roomId: ROOM,
            pane: 'conversation',
            panel: null,
          }),
        );
        expect(h.navigate).toHaveBeenCalledExactlyOnceWith(
          ['/rooms', encodeRoomSegment(ROOM)],
          { queryParams: { account: ALICE }, replaceUrl: true },
        );
      });

      it('makes one attempt per committed view when the Router rejects the repair', async () => {
        const h = harness({ routeAccountId: ALICE, rooms });
        await openInSpace(h);
        h.navigate.mockImplementation(() => Promise.resolve(false));

        drop(h, ALICE, SPACE);
        await settle();
        expect(h.navigate).toHaveBeenCalledOnce();

        // Unconfirmed, then unavailable again: the same committed view is not retried.
        h.synced.set(new Set([BOB]));
        await settle();
        h.synced.set(new Set([ALICE, BOB]));
        await settle();

        expect(h.navigate).toHaveBeenCalledOnce();
        expect(h.service.view().scope).toEqual({
          kind: 'space',
          spaceId: SPACE,
        });
      });

      it('keeps the open room when a navigation names a space no Account holds', async () => {
        const h = harness({ routeAccountId: ALICE, routeRoomId: ROOM, rooms });
        await settle();

        await expect(
          firstValueFrom(
            h.service.navigate({
              kind: 'scope',
              accountId: ALICE,
              scope: { kind: 'space', spaceId: '!gone:example.org' },
            }),
          ),
        ).resolves.toMatchObject({ kind: 'ready', change: 'committed' });
        expect(h.service.view()).toEqual({
          accountId: ALICE,
          scope: { kind: 'recent' },
          roomId: ROOM,
          pane: 'conversation',
          panel: null,
        });
      });
    });

    it('derives invitation scope when the cold command is subscribed', async () => {
      const h = harness({
        routeAccountId: ALICE,
        rooms: { [ALICE]: [ROOM], [BOB]: [ROOM] },
      });
      const invitation = h.service.navigate({
        kind: 'room',
        accountId: ALICE,
        roomId: ROOM,
        origin: 'room-invitation',
      });

      await go(h, {
        kind: 'scope',
        accountId: ALICE,
        scope: { kind: 'rooms' },
      });
      await firstValueFrom(invitation);

      expect(h.service.view()).toMatchObject({
        accountId: ALICE,
        scope: { kind: 'rooms' },
        roomId: ROOM,
      });
    });

    it('derives compact close, Workspace Back, and Room-removal history', async () => {
      const h = harness({ routeAccountId: ALICE, routeRoomId: ROOM });
      h.navigate.mockClear();

      // No list below this Conversation (a reload): the list replaces it, so it is not one
      // history step behind the list (#1113).
      await go(h, { kind: 'list', origin: 'compact-close' });
      expect(h.service.view()).toMatchObject({
        roomId: ROOM,
        pane: 'list',
        panel: null,
      });
      expect(h.navigate).toHaveBeenLastCalledWith(
        ['/rooms', encodeRoomSegment(ROOM)],
        {
          queryParams: { account: ALICE, pane: 'list' },
          replaceUrl: true,
        },
      );

      await go(h, {
        kind: 'room',
        accountId: ALICE,
        roomId: ROOM,
        origin: 'room-list',
      });
      await go(h, { kind: 'list', origin: 'workspace-back' });
      expect(h.navigate).toHaveBeenLastCalledWith(
        ['/rooms', encodeRoomSegment(ROOM)],
        {
          queryParams: { account: ALICE, pane: 'list' },
          replaceUrl: true,
        },
      );

      await go(h, { kind: 'list', origin: 'room-removed' });
      expect(h.service.view()).toMatchObject({ roomId: null, pane: 'list' });
      expect(h.navigate).toHaveBeenLastCalledWith(['/rooms'], {
        queryParams: { account: ALICE },
        replaceUrl: true,
      });
    });

    it('pushes a Room opened from its list over that list, and only then', async () => {
      const h = harness({ routeAccountId: ALICE, compact: true });

      await go(h, {
        kind: 'room',
        accountId: ALICE,
        roomId: ROOM,
        origin: 'room-list',
      });
      expect(h.projections.at(-1)).toEqual({ history: 'push', overList: true });

      // From a Conversation, the entry below is not the list.
      await go(h, {
        kind: 'room',
        accountId: ALICE,
        roomId: '!other:example.org',
        origin: 'room-list',
      });
      expect(h.projections.at(-1)).toEqual({
        history: 'push',
        overList: false,
      });
    });

    it('opens a Room in split view without marking it over the list', async () => {
      const h = harness({ routeAccountId: ALICE });

      await go(h, {
        kind: 'room',
        accountId: ALICE,
        roomId: ROOM,
        origin: 'room-list',
      });

      expect(h.projections.at(-1)).toEqual({
        history: 'push',
        overList: false,
      });
    });

    it.each(['compact-close', 'workspace-back'] as const)(
      'pops a Conversation pushed over its list on %s',
      async (origin) => {
        const h = harness({ routeAccountId: ALICE, routeRoomId: ROOM });
        h.listBelow.set(true);
        h.navigate.mockClear();

        await go(h, { kind: 'list', origin });

        expect(h.projections.at(-1)?.history).toBe('back');
        expect(h.popHistory).toHaveBeenCalledOnce();
        expect(h.navigate).not.toHaveBeenCalled();
        expect(h.service.view()).toMatchObject({ roomId: ROOM, pane: 'list' });
      },
    );

    it('reports a Conversation over its list only while one is in view', async () => {
      const h = harness({ routeAccountId: ALICE, routeRoomId: ROOM });
      expect(h.service.conversationOverList()).toBe(false);
      h.listBelow.set(true);
      expect(h.service.conversationOverList()).toBe(true);

      await go(h, { kind: 'list', origin: 'compact-close' });
      expect(h.service.conversationOverList()).toBe(false);
    });

    it('preserves Room-hop MRU policy while recording shortcut navigation', async () => {
      const secondRoom = '!second:example.org';
      const h = harness({
        routeAccountId: ALICE,
        rooms: { [ALICE]: [ROOM, secondRoom], [BOB]: [ROOM] },
      });
      const mru = TestBed.inject(WorkspaceVisitHistoryService);

      await go(h, {
        kind: 'room',
        accountId: ALICE,
        roomId: ROOM,
        origin: 'room-hop',
      });
      expect(mru.visited()).toEqual([]);

      await go(h, {
        kind: 'room',
        accountId: ALICE,
        roomId: secondRoom,
        origin: 'shortcut',
      });
      expect(mru.visited()).toEqual([{ accountId: ALICE, roomId: secondRoom }]);
    });

    it('resolves visit-history commands behind the semantic interface', async () => {
      const secondRoom = '!second:example.org';
      const h = harness({
        routeAccountId: ALICE,
        rooms: { [ALICE]: [ROOM, secondRoom] },
      });

      await go(h, {
        kind: 'room',
        accountId: ALICE,
        roomId: ROOM,
        origin: 'shortcut',
      });
      await go(h, {
        kind: 'room',
        accountId: ALICE,
        roomId: secondRoom,
        origin: 'shortcut',
      });

      await expect(
        firstValueFrom(
          h.service.navigate({
            kind: 'history',
            action: 'jump',
            position: 1,
            availableRooms: [
              { accountId: ALICE, roomId: ROOM },
              { accountId: ALICE, roomId: secondRoom },
            ],
          }),
        ),
      ).resolves.toEqual({ kind: 'ready', change: 'committed' });
      expect(h.service.view()).toMatchObject({
        accountId: ALICE,
        roomId: ROOM,
      });
    });

    it('opens exact Conversation and Space search results', async () => {
      const spaceId = '!space:example.org';
      const h = harness({
        routeAccountId: ALICE,
        rooms: { [ALICE]: [ROOM], [BOB]: [ROOM, spaceId] },
      });

      await expect(
        firstValueFrom(
          h.service.navigate({
            kind: 'conversation',
            accountId: BOB,
            roomId: ROOM,
          }),
        ),
      ).resolves.toMatchObject({ kind: 'ready', change: 'committed' });
      expect(h.service.view()).toMatchObject({
        accountId: BOB,
        roomId: ROOM,
      });

      await go(h, {
        kind: 'space',
        accountId: BOB,
        spaceId,
      });
      expect(h.service.view()).toMatchObject({
        accountId: BOB,
        scope: { kind: 'space', spaceId },
      });
    });

    it('never creates the direct Conversation as an Account that became active underneath', async () => {
      const dm = '!dm:example.org';
      const h = harness({
        routeAccountId: ALICE,
        rooms: { [ALICE]: [ROOM, dm], [BOB]: [ROOM] },
      });
      const createdAs: (string | null)[] = [];
      h.rooms.createDirectMessage.mockImplementation(() => {
        createdAs.push(h.activeAccountId());
        return of(dm);
      });
      // A notification click switched the client; the shown Account has not followed yet.
      h.activeAccountId.set(BOB);

      await firstValueFrom(
        h.service.navigate({
          kind: 'person',
          accountId: ALICE,
          userId: '@person:example.org',
        }),
      );

      expect(createdAs).not.toContain(BOB);
    });

    it('prepares an exact Account before creating and opening a direct Conversation', async () => {
      const dm = '!dm:example.org';
      const h = harness({
        routeAccountId: ALICE,
        rooms: { [ALICE]: [ROOM], [BOB]: [ROOM, dm] },
      });
      h.navigate.mockClear();

      await expect(
        firstValueFrom(
          h.service.navigate({
            kind: 'person',
            accountId: BOB,
            userId: '@person:example.org',
          }),
        ),
      ).resolves.toMatchObject({ kind: 'ready', change: 'committed' });

      expect(h.rooms.createDirectMessage).toHaveBeenCalledWith(
        '@person:example.org',
      );
      expect(h.waitForRoom).toHaveBeenCalledWith(BOB, dm);
      expect(h.service.view()).toEqual({
        accountId: BOB,
        scope: { kind: 'home' },
        roomId: dm,
        pane: 'conversation',
        panel: null,
      });
      expect(h.navigate).toHaveBeenNthCalledWith(1, ['/rooms'], {
        queryParams: { account: BOB, view: 'home' },
        replaceUrl: true,
      });
      expect(h.navigate).toHaveBeenNthCalledWith(
        2,
        ['/rooms', encodeRoomSegment(dm)],
        {
          queryParams: { account: BOB, view: 'home' },
          replaceUrl: false,
        },
      );
    });

    it('joins an invitation before opening its exact Account destination', async () => {
      const invitedSpace = '!invited-space:example.org';
      const h = harness({
        routeAccountId: ALICE,
        rooms: { [ALICE]: [ROOM], [BOB]: [ROOM, invitedSpace] },
      });

      await go(h, {
        kind: 'invitation',
        accountId: BOB,
        roomId: invitedSpace,
        target: 'space',
      });

      expect(h.acceptInvite).toHaveBeenCalledWith(invitedSpace, BOB);
      expect(h.waitForRoom).toHaveBeenCalledWith(BOB, invitedSpace);
      expect(h.service.view()).toMatchObject({
        accountId: BOB,
        scope: { kind: 'space', spaceId: invitedSpace },
      });
    });

    it('projects and republishes a same-Room notification event target', async () => {
      const h = harness({ routeAccountId: ALICE, routeRoomId: ROOM });
      h.navigate.mockClear();
      h.conversations.focus.mockClear();

      await go(h, {
        kind: 'notification',
        accountId: ALICE,
        roomId: ROOM,
        eventId: '$event',
      });
      const firstTarget = h.service.eventTarget();
      expect(firstTarget).toEqual({ eventId: '$event' });
      expect(h.navigate).toHaveBeenCalledWith(
        ['/rooms', encodeRoomSegment(ROOM)],
        {
          queryParams: { account: ALICE, event: '$event' },
          replaceUrl: false,
        },
      );

      h.navigate.mockClear();
      await go(h, {
        kind: 'notification',
        accountId: ALICE,
        roomId: ROOM,
        eventId: '$event',
      });
      expect(h.service.eventTarget()).toEqual({ eventId: '$event' });
      expect(h.service.eventTarget()).not.toBe(firstTarget);
      expect(h.navigate).not.toHaveBeenCalled();
      expect(h.conversations.focus).not.toHaveBeenCalled();
    });

    it('keeps an unsynced notification room through normal Workspace policy', async () => {
      const h = harness({ routeAccountId: ALICE });
      h.navigate.mockClear();

      await expect(
        firstValueFrom(
          h.service.navigate({
            kind: 'notification',
            accountId: BOB,
            roomId: '!missing:example.org',
            eventId: '$event',
          }),
        ),
      ).resolves.toMatchObject({ kind: 'ready', change: 'committed' });
      expect(h.service.view()).toMatchObject({
        accountId: BOB,
        roomId: '!missing:example.org',
        pane: 'conversation',
        panel: null,
      });
      expect(h.conversations.focus).toHaveBeenLastCalledWith(
        expect.objectContaining({ roomId: '!missing:example.org' }),
      );
      expect(h.service.eventTarget()).toMatchObject({ eventId: '$event' });
    });
  });

  it('opens a Room at the message a Room intent names, and clears it without one', async () => {
    const h = harness({ routeAccountId: ALICE });
    const target = h.service.eventTarget;

    await go(h, {
      kind: 'room',
      accountId: BOB,
      roomId: ROOM,
      eventId: '$e',
      origin: 'deep-link',
    });
    expect(h.service.view()).toMatchObject({ accountId: BOB, roomId: ROOM });
    expect(target()).toEqual({ eventId: '$e' });

    await go(h, {
      kind: 'room',
      accountId: BOB,
      roomId: ROOM,
      origin: 'deep-link',
    });
    expect(target()).toBeNull();
  });

  it('transitions when selecting a different pane for the active Room', async () => {
    const h = harness({ routeAccountId: ALICE, routeRoomId: ROOM });
    h.navigate.mockClear();

    await expect(
      firstValueFrom(
        h.service.navigate({ kind: 'list', origin: 'compact-close' }),
      ),
    ).resolves.toMatchObject({
      kind: 'ready',
      change: 'committed',
    });
    expect(h.service.view()).toMatchObject({
      accountId: ALICE,
      roomId: ROOM,
      pane: 'list',
      panel: null,
    });
    expect(h.navigate).toHaveBeenCalledOnce();
  });

  it('keeps an unsynced room and replaces malformed history', async () => {
    const h = harness({ routeAccountId: ALICE });
    h.navigate.mockClear();

    await expect(
      firstValueFrom(
        h.service.navigate({
          kind: 'restoration',
          accountId: ALICE,
          scope: { kind: 'home' },
          roomId: '!missing:example.org',
          pane: 'conversation',
          panel: null,
          canonical: false,
        }),
      ),
    ).resolves.toMatchObject({
      kind: 'ready',
      change: 'committed',
    });
    expect(h.service.view()).toEqual({
      accountId: ALICE,
      scope: { kind: 'home' },
      roomId: '!missing:example.org',
      pane: 'conversation',
      panel: null,
    });
    expect(h.navigate).toHaveBeenLastCalledWith(
      ['/rooms', encodeRoomSegment('!missing:example.org')],
      {
        queryParams: { account: ALICE, view: 'home' },
        replaceUrl: true,
      },
    );
    expect(h.conversations.focus).toHaveBeenLastCalledWith(
      expect.objectContaining({ roomId: '!missing:example.org' }),
    );
  });

  it('exposes narrow derived signals from one read-only view', async () => {
    const h = harness({
      routeAccountId: ALICE,
      compact: true,
      rooms: { [ALICE]: [ROOM, '!space:example.org'] },
    });

    await expect(
      firstValueFrom(
        h.service.navigate({
          kind: 'room',
          accountId: ALICE,
          roomId: ROOM,
          scope: { kind: 'space', spaceId: '!space:example.org' },
          origin: 'room-action',
        }),
      ),
    ).resolves.toMatchObject({ kind: 'ready' });
    expect(h.service.activeAccountId()).toBe(ALICE);
    expect(h.service.activeSpaceId()).toBe('!space:example.org');
    expect(h.service.recentView()).toBe(false);
    expect(h.service.roomsView()).toBe(false);
    expect(h.service.activeRoomId()).toBe(ROOM);
    expect(h.service.pane()).toBe('conversation');
    expect(h.service.placement()).toBe('conversation');
  });

  it('preserves only responsive placement outside the canonical destination', () => {
    const h = harness({ routeAccountId: ALICE, compact: false });

    expect(h.service.view().pane).toBe('list');
    expect(h.service.placement()).toBe('split');
  });

  it('keeps the current destination when Account activation fails', async () => {
    const h = harness({ routeAccountId: ALICE });
    const failed = {
      kind: 'failed',
      accountId: '@missing:example.org',
      failure: 'account-unavailable',
    } satisfies AccountSwitchOutcome;
    h.switchActiveAccount.mockReturnValueOnce(of(failed));
    const before = h.service.view();

    await expect(
      firstValueFrom(
        h.service.navigate({
          kind: 'account',
          accountId: '@missing:example.org',
        }),
      ),
    ).resolves.toEqual({
      kind: 'unavailable',
      reason: 'account-transition-failed',
    });
    expect(h.service.view()).toBe(before);
  });

  it('does not activate another Account when its canonical URL is rejected', async () => {
    const h = harness({
      routeAccountId: ALICE,
      routeRoomId: ROOM,
    });
    h.navigate.mockResolvedValueOnce(false);
    const before = h.service.view();

    await expect(
      firstValueFrom(
        h.service.navigate({
          kind: 'room',
          accountId: BOB,
          roomId: ROOM,
          scope: { kind: 'rooms' },
          origin: 'room-list',
        }),
      ),
    ).resolves.toMatchObject({
      kind: 'unavailable',
      reason: 'navigation-rejected',
    });
    expect(h.activeAccountId()).toBe(ALICE);
    expect(h.service.view()).toBe(before);
    expect(h.conversations.focus).toHaveBeenLastCalledWith({
      accountId: ALICE,
      roomId: ROOM,
    });
  });

  describe('when an Account switch fails with an error after the address changed', () => {
    const defect = new Error('defect');
    const refused = {
      kind: 'failed',
      accountId: BOB,
      failure: 'workspace-transition-failed',
    } satisfies AccountSwitchOutcome;

    /** Alice's Room is open; the switch to Bob breaks once `duringSwitch` has run. */
    async function brokenSwitch(
      duringSwitch: (h: ReturnType<typeof harness>) => void = () => undefined,
      fail: () => Observable<AccountSwitchOutcome> = () =>
        throwError(() => defect),
    ) {
      const h = harness({ routeAccountId: ALICE, routeRoomId: ROOM });
      await settle();
      h.navigate.mockClear();
      const handleError = vi
        .spyOn(TestBed.inject(ErrorHandler), 'handleError')
        .mockReturnValue();
      h.switchActiveAccount.mockImplementationOnce((_accountId, coordination) =>
        coordination.prepare().pipe(
          // The address write has settled by the time anything else happens.
          delay(0),
          tap(() => duringSwitch(h)),
          switchMap(fail),
        ),
      );
      return { ...h, handleError };
    }

    it('puts the address back with the view and answers once that it failed', async () => {
      const h = await brokenSwitch();
      const before = h.service.view();
      const outcomes: unknown[] = [];

      h.service
        .navigate({ kind: 'account', accountId: BOB })
        .subscribe((outcome) => outcomes.push(outcome));
      await settle();

      expect(outcomes).toEqual([
        { kind: 'unavailable', reason: 'account-transition-failed' },
      ]);
      expect(h.handleError).toHaveBeenCalledExactlyOnceWith(defect);
      expect(h.service.view()).toBe(before);
      expect(h.navigate).toHaveBeenCalledTimes(2);
      expect(h.navigate).toHaveBeenLastCalledWith(
        ['/rooms', encodeRoomSegment(ROOM)],
        { queryParams: { account: ALICE }, replaceUrl: true },
      );
    });

    it('still answers that it failed when the address cannot be put back', async () => {
      const h = await brokenSwitch(({ navigate }) =>
        navigate.mockRejectedValueOnce(new Error('router')),
      );

      await expect(
        go(h, { kind: 'account', accountId: BOB }),
      ).resolves.toMatchObject({ reason: 'account-transition-failed' });
    });

    it.each([
      ['an error', () => throwError(() => defect)],
      ['a refusal', () => of(refused)],
    ])(
      'follows an address Back or a link reached before %s',
      async (_, fail) => {
        const h = await brokenSwitch(
          ({ queryParamMap }) =>
            queryParamMap.next(
              convertToParamMap({ account: ALICE, view: 'rooms' }),
            ),
          fail,
        );

        await go(h, { kind: 'account', accountId: BOB });
        await settle();

        expect(h.navigate).toHaveBeenCalledOnce();
        expect(h.queryParamMap.value.get('view')).toBe('rooms');
        expect(h.service.view()).toMatchObject({
          accountId: ALICE,
          scope: { kind: 'rooms' },
          roomId: null,
        });
      },
    );

    it('leaves the Conversation unfocused once the person is on another page', async () => {
      const h = await brokenSwitch(({ locationMode }) =>
        locationMode.next('outside'),
      );
      h.conversations.focus.mockClear();

      await go(h, { kind: 'account', accountId: BOB });
      await settle();

      expect(h.navigate).toHaveBeenCalledOnce();
      expect(h.conversations.focus).not.toHaveBeenCalled();

      h.paramMap.next(convertToParamMap({ roomId: encodeRoomSegment(ROOM) }));
      h.queryParamMap.next(convertToParamMap({ account: ALICE }));
      h.locationMode.next('workspace');
      await settle();
      expect(h.conversations.focus).toHaveBeenLastCalledWith({
        accountId: ALICE,
        roomId: ROOM,
      });
    });

    it('does not cancel a navigation to another page', async () => {
      const h = await brokenSwitch(({ routerNavigating }) =>
        routerNavigating.set(true),
      );

      await go(h, { kind: 'account', accountId: BOB });

      expect(h.navigate).toHaveBeenCalledOnce();
    });

    it('puts the address back after a tapped notification, and lets a second one open', async () => {
      const h = await brokenSwitch();
      const tap = {
        kind: 'notification',
        accountId: BOB,
        roomId: ROOM,
        eventId: '$event',
      } as const;

      const first = go(h, tap);
      const second = go(h, tap);

      await expect(first).resolves.toMatchObject({
        reason: 'account-transition-failed',
      });
      await expect(second).resolves.toMatchObject({ kind: 'ready' });
      await settle();
      expect(h.queryParamMap.value.get('account')).toBe(BOB);
      expect(h.service.view()).toMatchObject({ accountId: BOB, roomId: ROOM });
    });

    it('follows the Account that became active before the error', async () => {
      const h = await brokenSwitch(({ activeAccountId }) =>
        activeAccountId.set(BOB),
      );

      await expect(go(h, { kind: 'account', accountId: BOB })).rejects.toBe(
        defect,
      );
      await settle();

      expect(h.service.view()).toMatchObject({ accountId: BOB, roomId: null });
      expect(h.queryParamMap.value.get('account')).toBe(BOB);
      expect(
        h.navigate.mock.calls.map(([, extras]) => extras?.queryParams),
      ).toEqual([{ account: BOB, view: 'home' }, { account: BOB }]);
    });
  });

  describe('when the address itself starts an Account switch that fails', () => {
    const refused = {
      kind: 'failed',
      accountId: BOB,
      failure: 'account-unavailable',
    } satisfies AccountSwitchOutcome;

    /** Alice's Room is open; the next switch ends as `fail` says. */
    async function aliceOpen(
      fail: Parameters<
        ReturnType<
          typeof harness
        >['switchActiveAccount']['mockImplementationOnce']
      >[0],
    ) {
      const h = harness({ routeAccountId: ALICE, routeRoomId: ROOM });
      await settle();
      h.navigate.mockClear();
      h.conversations.focus.mockClear();
      vi.spyOn(TestBed.inject(ErrorHandler), 'handleError').mockReturnValue();
      h.switchActiveAccount.mockImplementationOnce(fail);
      const failures = vi.fn();
      h.service.addressSwitchFailed.subscribe(failures);
      return { ...h, failures };
    }

    const openBob = (h: ReturnType<typeof harness>): void =>
      h.queryParamMap.next(convertToParamMap({ account: BOB, view: 'rooms' }));

    function expectAliceBack(h: Awaited<ReturnType<typeof aliceOpen>>): void {
      expect(h.failures).toHaveBeenCalledOnce();
      expect(h.navigate).toHaveBeenCalledExactlyOnceWith(
        ['/rooms', encodeRoomSegment(ROOM)],
        { queryParams: { account: ALICE }, replaceUrl: true },
      );
      expect(h.service.view()).toMatchObject({
        accountId: ALICE,
        scope: { kind: 'recent' },
        roomId: ROOM,
      });
    }

    it.each<[string, Parameters<typeof aliceOpen>[0]]>([
      ['refused at once', () => of(refused)],
      [
        'refused after preparation',
        (_accountId, { prepare }) => prepare().pipe(map(() => refused)),
      ],
      [
        'broken by an error',
        (_accountId, { prepare }) =>
          prepare().pipe(
            switchMap(() => throwError(() => new Error('defect'))),
          ),
      ],
    ])('puts the address back and reports it once when %s', async (_, fail) => {
      const h = await aliceOpen(fail);

      openBob(h);
      await settle();

      expectAliceBack(h);
    });

    it('puts the address back once the navigation that brought it has ended', async () => {
      const h = await aliceOpen(() => of(refused));

      // The Router announces a landing before it stops counting as navigating.
      h.routerNavigating.set(true);
      openBob(h);
      await settle();
      h.routerNavigating.set(false);
      await settle();

      expectAliceBack(h);
    });

    it('opens the active Account when none is shown yet, as at a start', async () => {
      const h = harness({ accountId: null });
      await settle();
      const failures = vi.fn();
      h.service.addressSwitchFailed.subscribe(failures);
      h.switchActiveAccount.mockReturnValueOnce(of(refused));
      h.activeAccountId.set(ALICE);
      h.navigate.mockClear();

      openBob(h);
      await settle();

      expect(failures).toHaveBeenCalledOnce();
      expect(h.navigate).toHaveBeenCalledExactlyOnceWith(['/rooms'], {
        queryParams: { account: ALICE },
        replaceUrl: true,
      });
      expect(h.service.view()).toMatchObject({
        accountId: ALICE,
        scope: { kind: 'recent' },
        roomId: null,
      });
    });

    it('leaves a person who goes to another page during a start there', async () => {
      const h = harness({ accountId: null });
      await settle();
      h.switchActiveAccount.mockReturnValueOnce(of(refused));
      h.activeAccountId.set(ALICE);
      h.navigate.mockClear();

      h.routerNavigating.set(true);
      openBob(h);
      await settle();
      h.locationMode.next('outside');
      h.routerNavigating.set(false);
      await settle();

      expect(h.navigate).not.toHaveBeenCalled();
    });

    it('shows the Conversation again when the person came from another page', async () => {
      const h = await aliceOpen(() => of(refused));
      h.locationMode.next('outside');
      await settle();

      h.queryParamMap.next(convertToParamMap({ account: BOB, view: 'rooms' }));
      h.locationMode.next('workspace');
      await settle();

      expectAliceBack(h);
      expect(h.conversations.focus).toHaveBeenLastCalledWith({
        accountId: ALICE,
        roomId: ROOM,
      });
    });

    it('follows an address reached meanwhile', async () => {
      const h = await aliceOpen((_accountId, { prepare }) =>
        prepare().pipe(
          tap(() =>
            h.queryParamMap.next(
              convertToParamMap({ account: ALICE, view: 'home' }),
            ),
          ),
          map(() => refused),
        ),
      );

      openBob(h);
      await settle();

      expect(h.failures).toHaveBeenCalledOnce();
      expect(h.navigate).not.toHaveBeenCalled();
      expect(h.queryParamMap.value.get('view')).toBe('home');
      expect(h.service.view()).toMatchObject({
        accountId: ALICE,
        scope: { kind: 'home' },
      });
    });

    it('leaves a failed switch the person asked for to its caller', async () => {
      const h = await aliceOpen((_accountId, { prepare }) =>
        prepare().pipe(map(() => refused)),
      );

      await go(h, { kind: 'account', accountId: BOB });
      await settle();

      expect(h.failures).not.toHaveBeenCalled();
    });
  });

  it('captures rollback state when a cold command is subscribed, not created', async () => {
    const h = harness({ routeAccountId: ALICE });
    const delayed = h.service.navigate({ kind: 'account', accountId: BOB });
    await go(h, {
      kind: 'scope',
      accountId: ALICE,
      scope: { kind: 'rooms' },
    });
    h.navigate.mockClear();
    const failed = {
      kind: 'failed',
      accountId: BOB,
      failure: 'account-unavailable',
    } satisfies AccountSwitchOutcome;
    h.switchActiveAccount.mockImplementationOnce((_accountId, coordination) =>
      coordination.prepare().pipe(switchMap(() => of(failed))),
    );

    await expect(firstValueFrom(delayed)).resolves.toMatchObject({
      kind: 'unavailable',
      reason: 'account-transition-failed',
    });
    expect(h.service.view()).toEqual({
      accountId: ALICE,
      scope: { kind: 'rooms' },
      roomId: null,
      pane: 'list',
      panel: null,
    });
    expect(h.navigate).toHaveBeenCalledTimes(2);
    await expect(
      firstValueFrom(
        h.service.navigate({
          kind: 'scope',
          accountId: ALICE,
          scope: { kind: 'recent' },
        }),
      ),
    ).resolves.toMatchObject({ kind: 'ready' });
  });

  it('owns Workspace coordination to completion after Account commit starts', async () => {
    const h = harness({ routeAccountId: ALICE });
    const accountOutcome = new Subject<AccountSwitchOutcome>();
    h.switchActiveAccount.mockImplementationOnce((accountId, coordination) =>
      coordination.prepare().pipe(
        tap(() => coordination.onCommitStarted?.()),
        tap(() => h.activeAccountId.set(accountId)),
        switchMap(() => accountOutcome),
      ),
    );
    const subscription = h.service
      .navigate({
        kind: 'restoration',
        accountId: BOB,
        scope: { kind: 'rooms' },
        roomId: ROOM,
        pane: 'conversation',
        panel: null,
        canonical: false,
      })
      .subscribe();

    await vi.waitFor(() => expect(h.activeAccountId()).toBe(BOB));
    subscription.unsubscribe();
    accountOutcome.next({
      kind: 'ready',
      accountId: BOB,
    });
    accountOutcome.complete();

    await vi.waitFor(() => {
      expect(h.service.view()).toEqual({
        accountId: BOB,
        scope: { kind: 'rooms' },
        roomId: ROOM,
        pane: 'conversation',
        panel: null,
      });
    });
    expect(h.conversations.focus).toHaveBeenLastCalledWith({
      accountId: BOB,
      roomId: ROOM,
    });
  });

  it('cancels during Account adapter preparation and repairs the projected URL', async () => {
    const h = harness({ routeAccountId: ALICE });
    const adapterPreparation = new Subject<void>();
    h.switchActiveAccount.mockImplementationOnce((accountId, coordination) =>
      coordination.prepare().pipe(
        switchMap(() => adapterPreparation),
        tap(() => coordination.onCommitStarted?.()),
        tap(() => h.activeAccountId.set(accountId)),
        map(() => ({
          kind: 'ready' as const,
          accountId,
        })),
      ),
    );
    const subscription = h.service
      .navigate({
        kind: 'restoration',
        accountId: BOB,
        scope: { kind: 'rooms' },
        roomId: ROOM,
        pane: 'conversation',
        panel: null,
        canonical: false,
      })
      .subscribe();

    await vi.waitFor(() => expect(h.navigate).toHaveBeenCalledOnce());
    subscription.unsubscribe();
    adapterPreparation.next();
    adapterPreparation.complete();

    await vi.waitFor(() => expect(h.navigate).toHaveBeenCalledTimes(2));
    expect(h.activeAccountId()).toBe(ALICE);
    expect(h.service.view()).toEqual({
      accountId: ALICE,
      scope: { kind: 'recent' },
      roomId: null,
      pane: 'list',
      panel: null,
    });
    expect(h.queryParamMap.value.get('account')).toBe(ALICE);
  });

  it('serializes URL repair when cancelled before Router navigation settles', async () => {
    const h = harness({ routeAccountId: ALICE });
    let resolveProjection!: (navigated: boolean) => void;
    let resolveRepair!: (navigated: boolean) => void;
    const projection = new Promise<boolean>((resolve) => {
      resolveProjection = resolve;
    });
    const repair = new Promise<boolean>((resolve) => {
      resolveRepair = resolve;
    });
    h.navigate
      .mockImplementationOnce(() => projection)
      .mockImplementationOnce((commands, extras) => {
        const segment = commands[1];
        h.paramMap.next(convertToParamMap(segment ? { roomId: segment } : {}));
        h.queryParamMap.next(convertToParamMap(extras?.queryParams ?? {}));
        return repair;
      });
    const cancelled = h.service
      .navigate({
        kind: 'restoration',
        accountId: BOB,
        scope: { kind: 'rooms' },
        roomId: ROOM,
        pane: 'conversation',
        panel: null,
        canonical: false,
      })
      .subscribe();

    expect(h.navigate).toHaveBeenCalledOnce();
    cancelled.unsubscribe();
    expect(h.navigate).toHaveBeenCalledTimes(2);
    await expect(
      firstValueFrom(
        h.service.navigate({
          kind: 'scope',
          accountId: ALICE,
          scope: { kind: 'rooms' },
        }),
      ),
    ).resolves.toEqual({
      kind: 'unavailable',
      reason: 'transition-in-progress',
    });

    resolveProjection(false);
    resolveRepair(true);
    await repair;
    await Promise.resolve();

    await expect(
      firstValueFrom(
        h.service.navigate({
          kind: 'scope',
          accountId: ALICE,
          scope: { kind: 'rooms' },
        }),
      ),
    ).resolves.toMatchObject({ kind: 'ready' });
    expect(h.activeAccountId()).toBe(ALICE);
    expect(h.queryParamMap.value.get('account')).toBe(ALICE);
  });
});
