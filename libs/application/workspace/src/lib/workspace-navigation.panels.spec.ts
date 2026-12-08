import { TestBed } from '@angular/core/testing';
import { convertToParamMap } from '@angular/router';
import { Subject, firstValueFrom, map, of, switchMap, tap } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { encodeRoomSegment } from '@trinity/util/matrix';
import { WorkspaceTransitionWorkflow } from './workspace-transition.workflow';
import {
  ALICE,
  BOB,
  ROOM,
  go,
  harness,
  settle,
  type HarnessOptions,
} from './workspace-navigation.spec-harness';

afterEach(() => TestBed.resetTestingModule());

describe('room panels', () => {
  const members = { kind: 'members' } as const;
  const threads = { kind: 'threads' } as const;
  const thread = { kind: 'thread', root: '$root:example.org' } as const;
  const roomCommands = ['/rooms', encodeRoomSegment(ROOM)];

  async function inRoom(options: HarnessOptions = {}) {
    const h = harness({ routeAccountId: ALICE, routeRoomId: ROOM, ...options });
    await settle();
    h.navigate.mockClear();
    h.media.releaseAll.mockClear();
    h.conversations.focus.mockClear();
    return h;
  }

  it('pushes an opened panel without refocusing the Room', async () => {
    const h = await inRoom();

    h.service.openPanel(members);
    await settle();

    expect(h.service.panel()).toEqual(members);
    expect(h.service.view()).toMatchObject({
      roomId: ROOM,
      pane: 'conversation',
      panel: members,
    });
    expect(h.projections.at(-1)).toEqual({
      history: 'push',
      overList: false,
      withinRoom: true,
    });
    expect(h.navigate).toHaveBeenCalledExactlyOnceWith(roomCommands, {
      queryParams: { account: ALICE, panel: 'members' },
      replaceUrl: false,
    });
    expect(h.media.releaseAll).not.toHaveBeenCalled();
    expect(h.conversations.focus).not.toHaveBeenCalled();
  });

  it('treats opening the open panel again as a no-op', async () => {
    const h = await inRoom();
    h.service.openPanel(thread);
    await settle();
    h.navigate.mockClear();

    h.service.openPanel({ kind: 'thread', root: thread.root });
    await settle();

    expect(h.navigate).not.toHaveBeenCalled();
  });

  it('replaces one panel with another, but pushes a thread from the threads list', async () => {
    const h = await inRoom();
    h.service.openPanel({ kind: 'pinned' });
    await settle();

    h.service.openPanel(threads);
    await settle();
    expect(h.projections.at(-1)?.history).toBe('replace');

    h.service.openPanel(thread);
    await settle();
    expect(h.projections.at(-1)?.history).toBe('push');
    expect(h.navigate).toHaveBeenLastCalledWith(roomCommands, {
      queryParams: { account: ALICE, panel: 'thread', root: thread.root },
      replaceUrl: false,
    });
  });

  it('closes a panel pushed over its Room by popping history', async () => {
    const h = await inRoom();
    h.service.openPanel(members);
    await settle();
    h.panelBelow.set(true);
    h.navigate.mockClear();

    h.service.closePanel();
    await settle();

    expect(h.projections.at(-1)).toEqual({
      history: 'back',
      overList: false,
      withinRoom: true,
    });
    expect(h.popHistory).toHaveBeenCalledOnce();
    expect(h.navigate).not.toHaveBeenCalled();
    expect(h.service.panel()).toBeNull();
  });

  it("steps a page back one entry, and counts the Room's restoration as its own", async () => {
    const h = await inRoom();
    h.service.openPanel(threads);
    await settle();
    h.service.openPanel(thread);
    await settle();
    h.panelBelow.set(true);
    h.navigate.mockClear();
    const before = h.projections.length;

    h.service.stepBackPanel();
    expect(h.back).toHaveBeenCalledOnce();
    expect(h.projections).toHaveLength(before);
    // The popstate lands on the threads list below.
    h.queryParamMap.next(
      convertToParamMap({ account: ALICE, panel: 'threads' }),
    );
    await settle();
    expect(h.service.panel()).toEqual(threads);
    expect(h.service.committedInApp).toBe(true);
    expect(h.navigate).not.toHaveBeenCalled();

    // A platform Back is not the app's own.
    h.queryParamMap.next(convertToParamMap({ account: ALICE }));
    await settle();
    expect(h.service.panel()).toBeNull();
    expect(h.service.committedInApp).toBe(false);
  });

  it('drops a second Back that arrives before the first step lands', async () => {
    const h = await inRoom();
    h.service.openPanel(threads);
    await settle();
    h.panelBelow.set(true);

    h.service.stepBackPanel();
    h.service.stepBackPanel();
    expect(h.back).toHaveBeenCalledOnce();

    // Once the step lands, the next Back steps again.
    h.queryParamMap.next(convertToParamMap({ account: ALICE }));
    await settle();
    h.service.openPanel(threads);
    await settle();
    h.service.stepBackPanel();
    expect(h.back).toHaveBeenCalledTimes(2);
  });

  it("ends a step whose navigation is cancelled, so a platform Back is not the app's", async () => {
    const h = await inRoom();
    h.service.openPanel(threads);
    await settle();
    h.panelBelow.set(true);
    h.back.mockResolvedValueOnce(false);

    h.service.stepBackPanel();
    await settle();
    h.queryParamMap.next(convertToParamMap({ account: ALICE }));
    await settle();
    expect(h.service.panel()).toBeNull();
    expect(h.service.committedInApp).toBe(false);
    // And the cancelled step does not hold the next one off.
    h.service.openPanel(threads);
    await settle();
    h.service.stepBackPanel();
    expect(h.back).toHaveBeenCalledTimes(2);
  });

  it('closes a page with no entry below in place', async () => {
    const h = await inRoom({ routePanel: 'threads' });
    h.service.stepBackPanel();
    await settle();
    expect(h.back).not.toHaveBeenCalled();
    expect(h.service.panel()).toBeNull();
    expect(h.projections.at(-1)?.history).toBe('replace');
  });

  it('steps back to the roster below a panel opened over it', async () => {
    const h = await inRoom();
    h.service.openPanel(members);
    await settle();
    h.service.openPanel(threads);
    await settle();
    expect(h.projections.at(-1)?.history).toBe('push');
    h.panelBelow.set(true);
    h.membersBelow.set(true);

    h.service.openPanel(members);
    await settle();

    expect(h.projections.at(-1)).toMatchObject({ history: 'back' });
    expect(h.popHistory).toHaveBeenCalledOnce();
  });

  it('closes a panel with nothing below it, such as after a reload, in place', async () => {
    const h = await inRoom({ routePanel: 'members' });
    expect(h.service.panel()).toEqual(members);

    h.service.closePanel();
    await settle();

    expect(h.popHistory).not.toHaveBeenCalled();
    expect(h.navigate).toHaveBeenCalledExactlyOnceWith(roomCommands, {
      queryParams: { account: ALICE },
      replaceUrl: true,
    });
    expect(h.service.panel()).toBeNull();
  });

  it('lands a history step off a panel without writing the URL again', async () => {
    const h = await inRoom();
    h.service.openPanel(members);
    await settle();
    h.navigate.mockClear();

    // Browser Back: the Router has already landed on the Room's own entry.
    h.queryParamMap.next(convertToParamMap({ account: ALICE }));
    await settle();

    expect(h.service.panel()).toBeNull();
    expect(h.service.committedInApp).toBe(false);
    expect(h.navigate).not.toHaveBeenCalled();
    expect(h.media.releaseAll).not.toHaveBeenCalled();
  });

  it('restores a panel a reload or deep link names', async () => {
    const h = await inRoom({ routePanel: 'members' });

    expect(h.service.view()).toMatchObject({
      roomId: ROOM,
      panel: members,
    });
    expect(h.navigate).not.toHaveBeenCalled();
  });

  it('carries the roster to another Room, and drops other panels and any on an Account change', async () => {
    const other = '!other:example.org';
    const h = await inRoom({
      rooms: { [ALICE]: [ROOM, other], [BOB]: [ROOM] },
    });
    h.service.openPanel(members);
    await settle();

    await go(h, {
      kind: 'room',
      accountId: ALICE,
      roomId: other,
      origin: 'room-list',
    });
    expect(h.service.panel()).toEqual(members);

    h.service.openPanel(threads);
    await settle();
    await go(h, {
      kind: 'room',
      accountId: ALICE,
      roomId: ROOM,
      origin: 'room-list',
    });
    expect(h.service.panel()).toBeNull();

    await go(h, {
      kind: 'room',
      accountId: ALICE,
      roomId: ROOM,
      origin: 'room-list',
    });
    h.service.openPanel(members);
    await settle();
    await go(h, { kind: 'account', accountId: BOB });
    expect(h.service.view()).toMatchObject({ accountId: BOB, panel: null });
  });

  it('applies a close tapped while the open is still being written', async () => {
    const h = await inRoom();
    let finishOpen!: (navigated: boolean) => void;
    h.navigate.mockImplementationOnce((commands, extras) => {
      h.paramMap.next(convertToParamMap({ roomId: commands[1] }));
      h.queryParamMap.next(convertToParamMap(extras?.queryParams ?? {}));
      return new Promise<boolean>((resolve) => (finishOpen = resolve));
    });

    h.service.openPanel(thread);
    h.service.closePanel();
    await settle();
    expect(h.navigate).toHaveBeenCalledOnce();

    finishOpen(true);
    await settle();

    expect(h.navigate).toHaveBeenCalledTimes(2);
    expect(h.navigate).toHaveBeenLastCalledWith(roomCommands, {
      queryParams: { account: ALICE },
      replaceUrl: true,
    });
    expect(h.service.panel()).toBeNull();
  });

  it('lets the last of several quick panel taps win', async () => {
    const h = await inRoom();
    let finishOpen!: (navigated: boolean) => void;
    h.navigate.mockImplementationOnce((commands, extras) => {
      h.paramMap.next(convertToParamMap({ roomId: commands[1] }));
      h.queryParamMap.next(convertToParamMap(extras?.queryParams ?? {}));
      return new Promise<boolean>((resolve) => (finishOpen = resolve));
    });

    h.service.openPanel(threads);
    h.service.openPanel(members);
    h.service.openPanel({ kind: 'pinned' });
    finishOpen(true);
    await settle();

    expect(h.navigate).toHaveBeenCalledTimes(2);
    expect(h.navigate).toHaveBeenLastCalledWith(roomCommands, {
      queryParams: { account: ALICE, panel: 'pinned' },
      replaceUrl: true,
    });
    expect(h.service.panel()).toEqual({ kind: 'pinned' });
  });

  it('applies a panel tapped during another transition once it settles, in the same Room', async () => {
    const h = await inRoom({ routeView: 'rooms' });
    let finishScope!: (navigated: boolean) => void;
    h.navigate.mockImplementationOnce((commands, extras) => {
      h.paramMap.next(convertToParamMap({ roomId: commands[1] }));
      h.queryParamMap.next(convertToParamMap(extras?.queryParams ?? {}));
      return new Promise<boolean>((resolve) => (finishScope = resolve));
    });
    const scope = firstValueFrom(
      h.service.navigate({
        kind: 'scope',
        accountId: ALICE,
        scope: { kind: 'home' },
      }),
    );

    h.service.openPanel(members);
    await settle();
    finishScope(true);
    await scope;
    await settle();

    expect(h.service.view()).toMatchObject({
      scope: { kind: 'home' },
      roomId: ROOM,
      panel: members,
    });
  });

  describe('a panel tap during another transition', () => {
    async function holdScope(h: Awaited<ReturnType<typeof inRoom>>) {
      let finish!: (navigated: boolean) => void;
      h.navigate.mockImplementationOnce((commands, extras) => {
        h.paramMap.next(convertToParamMap({ roomId: commands[1] }));
        h.queryParamMap.next(convertToParamMap(extras?.queryParams ?? {}));
        return new Promise<boolean>((resolve) => (finish = resolve));
      });
      const done = firstValueFrom(
        h.service.navigate({
          kind: 'scope',
          accountId: ALICE,
          scope: { kind: 'home' },
        }),
      );
      await settle();
      return async () => {
        finish(true);
        await done;
        await settle();
      };
    }

    it('applies only the newest of taps made while waiting', async () => {
      const h = await inRoom({ routeView: 'rooms' });
      const release = await holdScope(h);

      h.service.openPanel(members);
      await settle();
      h.service.openPanel(threads);
      await release();

      const panels = h.navigate.mock.calls.map(
        ([, extras]) =>
          (extras?.queryParams as Record<string, string>)?.['panel'],
      );
      expect(panels).toEqual([undefined, 'threads']);
      expect(h.service.panel()).toEqual(threads);
    });

    it('closes the panel the settled view holds, so a close is never lost', async () => {
      const h = await inRoom({ routeView: 'rooms' });
      h.service.openPanel(members);
      await settle();
      h.navigate.mockClear();
      const release = await holdScope(h);

      // Tapped before the scope commits; that view keeps the panel, which the close closes.
      h.service.closePanel();
      await release();

      expect(h.navigate).toHaveBeenCalledTimes(2);
      expect(h.navigate).toHaveBeenLastCalledWith(roomCommands, {
        queryParams: { account: ALICE, view: 'home' },
        replaceUrl: true,
      });
      expect(h.service.view()).toMatchObject({
        scope: { kind: 'home' },
        panel: null,
      });
    });

    it('lets a close cancel an open made while waiting, writing no panel', async () => {
      const h = await inRoom({ routeView: 'rooms' });
      const release = await holdScope(h);

      h.service.openPanel(members);
      h.service.closePanel();
      await release();

      expect(h.navigate).toHaveBeenCalledOnce();
      expect(h.service.panel()).toBeNull();
    });
  });

  it('drops a panel tap whose transition reports another in progress when none holds Workspace', async () => {
    const h = await inRoom();
    const workflow = TestBed.inject(WorkspaceTransitionWorkflow);
    const run = vi
      .spyOn(workflow, 'run')
      .mockImplementationOnce((destination) =>
        of({ kind: 'transition-in-progress', destination } as const),
      );

    h.service.openPanel(members);
    await settle();

    expect(workflow.busy()).toBe(false);
    expect(run).toHaveBeenCalledOnce();
    expect(h.service.panel()).toBeNull();

    // The queue is free again: the next tap applies.
    run.mockRestore();
    h.service.openPanel(members);
    await settle();
    expect(h.service.panel()).toEqual(members);
  });

  it('keeps choosing the open Room again a no-op while a panel is open', async () => {
    const h = await inRoom();
    h.service.openPanel(members);
    await settle();
    h.navigate.mockClear();

    await expect(
      go(h, {
        kind: 'room',
        accountId: ALICE,
        roomId: ROOM,
        origin: 'room-list',
      }),
    ).resolves.toEqual({ kind: 'ready', change: 'unchanged' });

    expect(h.navigate).not.toHaveBeenCalled();
    expect(h.service.panel()).toEqual(members);
  });

  it('ignores a panel with no Room open', async () => {
    const h = harness({ routeAccountId: ALICE });
    await settle();
    h.navigate.mockClear();

    h.service.openPanel(members);
    await settle();

    expect(h.navigate).not.toHaveBeenCalled();
    expect(h.service.panel()).toBeNull();
  });

  it('rolls a cancelled transition back to the URL with its panel', async () => {
    const h = await inRoom();
    h.service.openPanel(members);
    await settle();
    const adapterPreparation = new Subject<void>();
    h.switchActiveAccount.mockImplementationOnce((accountId, coordination) =>
      coordination.prepare().pipe(
        switchMap(() => adapterPreparation),
        tap(() => coordination.onCommitStarted?.()),
        tap(() => h.activeAccountId.set(accountId)),
        map(() => ({ kind: 'ready' as const, accountId })),
      ),
    );
    h.navigate.mockClear();
    const subscription = h.service
      .navigate({ kind: 'account', accountId: BOB })
      .subscribe();
    await vi.waitFor(() => expect(h.navigate).toHaveBeenCalledOnce());

    subscription.unsubscribe();
    adapterPreparation.next();
    adapterPreparation.complete();

    await vi.waitFor(() => expect(h.navigate).toHaveBeenCalledTimes(2));
    expect(h.navigate).toHaveBeenLastCalledWith(roomCommands, {
      queryParams: { account: ALICE, panel: 'members' },
      replaceUrl: true,
    });
    expect(h.service.view()).toMatchObject({
      accountId: ALICE,
      panel: members,
    });
  });
});
