import { Location } from '@angular/common';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  DefaultUrlSerializer,
  NavigationEnd,
  Router,
  type UrlTree,
} from '@angular/router';
import { Subject, firstValueFrom } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BACKGROUND_NAVIGATION_INFO } from '@trinity/util/ui';
import { WorkspaceLocationAdapter } from './workspace-location.adapter';
import { workspaceUrlOf } from './workspace-url';

const ALICE = '@alice:example.org';

const ROOM = '!room:example.org';

function setup(initialUrl: string) {
  let url = initialUrl;
  let state: unknown = null;
  const events = new Subject<NavigationEnd>();
  const serializer = new DefaultUrlSerializer();
  const navigate = vi.fn(() => Promise.resolve(true));
  const currentNavigation = signal<object | null>(null);
  const location = {
    getState: () => state,
    replaceState: vi.fn((next: string) => {
      url = next;
    }),
    back: vi.fn(),
  };
  TestBed.configureTestingModule({
    providers: [
      WorkspaceLocationAdapter,
      { provide: Location, useValue: location },
      {
        provide: Router,
        useValue: {
          get url() {
            return url;
          },
          events,
          navigate,
          currentNavigation: currentNavigation.asReadonly(),
          parseUrl: (value: string) => serializer.parse(value),
          createUrlTree: (
            commands: readonly string[],
            extras: { readonly queryParams?: Record<string, string> },
          ): UrlTree =>
            serializer.parse(
              `${commands.join('/')}?${new URLSearchParams(extras.queryParams ?? {})}`,
            ),
          serializeUrl: (tree: UrlTree) => serializer.serialize(tree),
        },
      },
    ],
  });
  return {
    adapter: TestBed.inject(WorkspaceLocationAdapter),
    navigate,
    location,
    currentNavigation,
    url: () => url,
    moveTo(next: string, nextState: unknown = null) {
      url = next;
      state = nextState;
      events.next(new NavigationEnd(1, next, next));
    },
  };
}

const conversation = {
  accountId: ALICE,
  scope: { kind: 'recent' },
  roomId: ROOM,
  pane: 'conversation',
  panel: null,
} as const;

afterEach(() => TestBed.resetTestingModule());

describe('WorkspaceLocationAdapter', () => {
  it('parses Workspace coordinates and distinguishes other routes', () => {
    const test = setup(`/rooms?account=${encodeURIComponent(ALICE)}`);

    expect(test.adapter.current(null)).toMatchObject({
      kind: 'workspace',
      parsed: {
        destination: { accountId: ALICE, roomId: null, pane: 'list' },
        canonical: true,
      },
    });
    test.moveTo('/settings');
    expect(test.adapter.current(ALICE)).toEqual({ kind: 'outside' });
  });

  it('observes the current location immediately and after navigation', () => {
    const test = setup('/settings');
    const seen: string[] = [];
    const subscription = test.adapter
      .changes(() => ALICE)
      .subscribe((location) => seen.push(location.kind));

    test.moveTo(`/rooms?account=${encodeURIComponent(ALICE)}`);

    expect(seen).toEqual(['outside', 'workspace']);
    subscription.unsubscribe();
  });

  it('keeps projection cold and hides Router commands behind the adapter', async () => {
    const test = setup('/settings');
    const command = test.adapter.project(
      {
        accountId: ALICE,
        scope: { kind: 'recent' },
        roomId: null,
        pane: 'list',
        panel: null,
      },
      { history: 'replace' },
    );

    expect(test.navigate).not.toHaveBeenCalled();
    await expect(firstValueFrom(command)).resolves.toBe(true);
    expect(test.navigate).toHaveBeenCalledWith(['/rooms'], {
      queryParams: { account: ALICE },
      replaceUrl: true,
    });
    expect(test.adapter.projecting).toBe(false);
  });

  it('reports a Router navigation in flight, whoever started it', () => {
    const test = setup(`/rooms?account=${encodeURIComponent(ALICE)}`);
    expect(test.adapter.navigating()).toBe(false);

    test.currentNavigation.set({ id: 3 });
    expect(test.adapter.navigating()).toBe(true);

    test.currentNavigation.set(null);
    expect(test.adapter.navigating()).toBe(false);
  });

  it('marks a background projection with Router info, so focus stays where it is', async () => {
    const test = setup(`/rooms?account=${encodeURIComponent(ALICE)}`);

    await firstValueFrom(
      test.adapter.project(conversation, {
        history: 'replace',
        background: true,
      }),
    );

    expect(test.navigate).toHaveBeenCalledWith(['/rooms', expect.any(String)], {
      queryParams: { account: ALICE },
      replaceUrl: true,
      info: BACKGROUND_NAVIGATION_INFO,
    });
  });

  it('rewrites the list it leaves and marks a Conversation pushed over it (#1113)', async () => {
    const test = setup(`/rooms?account=${encodeURIComponent(ALICE)}`);

    await firstValueFrom(
      test.adapter.project(conversation, { history: 'push', overList: true }),
    );

    // The entry below now names the list Back returns to, with this Room selected.
    expect(test.location.replaceState).toHaveBeenCalledOnce();
    expect(test.adapter.current(ALICE)).toMatchObject({
      kind: 'workspace',
      parsed: {
        destination: { accountId: ALICE, roomId: ROOM, pane: 'list' },
      },
    });
    expect(test.navigate).toHaveBeenCalledWith(
      expect.any(Array),
      expect.objectContaining({
        replaceUrl: false,
        state: { trinityListBelow: true },
      }),
    );
  });

  it('leaves the entry below alone when the push does not start from the list', async () => {
    const test = setup('/settings');

    await firstValueFrom(
      test.adapter.project(conversation, { history: 'push', overList: true }),
    );

    expect(test.location.replaceState).not.toHaveBeenCalled();
    expect(test.navigate).toHaveBeenCalledWith(
      expect.any(Array),
      expect.not.objectContaining({ state: expect.anything() }),
    );
  });

  // A notification opens its chat on the list, even from another chat or Account.
  const urlOf = (destination: Parameters<typeof workspaceUrlOf>[0]) => {
    const router = TestBed.inject(Router);
    const projection = workspaceUrlOf(destination);
    return router.serializeUrl(
      router.createUrlTree([...projection.commands], {
        queryParams: { ...projection.queryParams },
      }),
    );
  };
  it('rewrites another chat it leaves into the list, and marks the one pushed over it', async () => {
    const test = setup('/');
    test.moveTo(urlOf({ ...conversation, roomId: '!other:example.org' }));

    await firstValueFrom(
      test.adapter.project(conversation, { history: 'push', overList: true }),
    );

    expect(test.location.replaceState).toHaveBeenCalledOnce();
    expect(test.adapter.current(ALICE)).toMatchObject({
      parsed: { destination: { roomId: ROOM, pane: 'list' } },
    });
    expect(test.navigate).toHaveBeenCalledWith(
      expect.any(Array),
      expect.objectContaining({ state: { trinityListBelow: true } }),
    );
  });

  it('drops the marks of the entry it rewrites into the list', async () => {
    const test = setup('/');
    test.moveTo(
      urlOf({
        ...conversation,
        roomId: '!other:example.org',
        panel: { kind: 'members' },
      }),
      { trinityPanelBelow: true, trinityMembersBelow: true, keep: 1 },
    );

    await firstValueFrom(
      test.adapter.project(conversation, { history: 'push', overList: true }),
    );

    expect(test.location.replaceState).toHaveBeenCalledWith(
      expect.any(String),
      '',
      { keep: 1 },
    );
  });

  it("rewrites another Account's list it leaves into this Account's", async () => {
    const BOB = '@bob:example.org';
    const test = setup('/');
    test.moveTo(
      urlOf({ ...conversation, accountId: BOB, roomId: null, pane: 'list' }),
    );

    await firstValueFrom(
      test.adapter.project(conversation, { history: 'push', overList: true }),
    );

    expect(test.adapter.current(ALICE)).toMatchObject({
      parsed: { destination: { accountId: ALICE, roomId: ROOM, pane: 'list' } },
    });
    expect(test.navigate).toHaveBeenCalledWith(
      expect.any(Array),
      expect.objectContaining({ state: { trinityListBelow: true } }),
    );
  });

  it('replaces a chat that sits on the list with another, keeping the list mark', async () => {
    const test = setup('/');
    test.moveTo(urlOf({ ...conversation, roomId: '!other:example.org' }), {
      trinityListBelow: true,
    });

    await firstValueFrom(
      test.adapter.project(conversation, {
        history: 'replace',
        overList: true,
      }),
    );

    expect(test.location.replaceState).not.toHaveBeenCalled();
    expect(test.navigate).toHaveBeenCalledWith(
      expect.any(Array),
      expect.objectContaining({
        replaceUrl: true,
        state: { trinityListBelow: true },
      }),
    );
  });

  it('pops back onto the list below without writing history', async () => {
    const test = setup('/rooms');
    const list = { ...conversation, pane: 'list' } as const;
    const settled = firstValueFrom(
      test.adapter.project(list, { history: 'back' }),
    );
    expect(test.adapter.projecting).toBe(true);
    expect(test.location.back).toHaveBeenCalledOnce();

    const router = TestBed.inject(Router);
    const projection = workspaceUrlOf(list);
    test.moveTo(
      router.serializeUrl(
        router.createUrlTree([...projection.commands], {
          queryParams: { ...projection.queryParams },
        }),
      ),
    );

    await expect(settled).resolves.toBe(true);
    expect(test.navigate).not.toHaveBeenCalled();
    expect(test.adapter.projecting).toBe(false);
  });

  it('writes the list in place when the pop lands somewhere else', async () => {
    const test = setup('/rooms');
    const list = { ...conversation, pane: 'list' } as const;
    const settled = firstValueFrom(
      test.adapter.project(list, { history: 'back' }),
    );
    test.moveTo('/settings');

    await expect(settled).resolves.toBe(true);
    expect(test.navigate).toHaveBeenCalledWith(
      expect.any(Array),
      expect.objectContaining({ replaceUrl: true }),
    );
  });

  describe('room panels', () => {
    const members = { ...conversation, panel: { kind: 'members' } } as const;
    const roomUrl = (destination: Parameters<typeof workspaceUrlOf>[0]) => {
      const router = TestBed.inject(Router);
      const projection = workspaceUrlOf(destination);
      return router.serializeUrl(
        router.createUrlTree([...projection.commands], {
          queryParams: { ...projection.queryParams },
        }),
      );
    };

    it('marks a panel pushed over its Room, keeping the list mark below the Room', async () => {
      const test = setup('/rooms');
      test.moveTo(roomUrl(conversation), { trinityListBelow: true });

      await firstValueFrom(
        test.adapter.project(members, { history: 'push', withinRoom: true }),
      );

      expect(test.navigate).toHaveBeenCalledWith(
        expect.any(Array),
        expect.objectContaining({
          replaceUrl: false,
          state: { trinityListBelow: true, trinityPanelBelow: true },
        }),
      );
    });

    it('keeps both marks when one panel replaces another', async () => {
      const test = setup('/rooms');
      test.moveTo(roomUrl(members), {
        trinityListBelow: true,
        trinityPanelBelow: true,
      });

      await firstValueFrom(
        test.adapter.project(
          { ...conversation, panel: { kind: 'pinned' } },
          { history: 'replace', withinRoom: true },
        ),
      );

      expect(test.navigate).toHaveBeenCalledWith(
        expect.any(Array),
        expect.objectContaining({
          replaceUrl: true,
          state: { trinityListBelow: true, trinityPanelBelow: true },
        }),
      );
    });

    it('keeps the list mark when a panel with nothing below closes in place', async () => {
      const test = setup('/rooms');
      test.moveTo(roomUrl(members), { trinityListBelow: true });

      await firstValueFrom(
        test.adapter.project(conversation, {
          history: 'replace',
          withinRoom: true,
        }),
      );

      expect(test.navigate).toHaveBeenCalledWith(
        expect.any(Array),
        expect.objectContaining({
          replaceUrl: true,
          state: { trinityListBelow: true },
        }),
      );
    });

    it('marks a panel pushed over the roster, and keeps that mark through a switch', async () => {
      const test = setup('/rooms');
      const threads = { ...conversation, panel: { kind: 'threads' } } as const;
      test.moveTo(roomUrl(members), { trinityPanelBelow: true });

      await firstValueFrom(
        test.adapter.project(threads, { history: 'push', withinRoom: true }),
      );
      expect(test.navigate).toHaveBeenLastCalledWith(
        expect.any(Array),
        expect.objectContaining({
          state: { trinityPanelBelow: true, trinityMembersBelow: true },
        }),
      );

      test.moveTo(roomUrl(threads), {
        trinityPanelBelow: true,
        trinityMembersBelow: true,
      });
      expect(test.adapter.membersBelow()).toBe(true);
      await firstValueFrom(
        test.adapter.project(
          { ...conversation, panel: { kind: 'pinned' } },
          { history: 'replace', withinRoom: true },
        ),
      );
      expect(test.navigate).toHaveBeenLastCalledWith(
        expect.any(Array),
        expect.objectContaining({
          replaceUrl: true,
          state: { trinityPanelBelow: true, trinityMembersBelow: true },
        }),
      );
    });

    it('follows the panel-below mark of the current history entry', () => {
      const test = setup('/rooms');
      expect(test.adapter.panelBelow()).toBe(false);
      test.moveTo(roomUrl(members), { trinityPanelBelow: true });
      expect(test.adapter.panelBelow()).toBe(true);
      test.moveTo(roomUrl(conversation), { trinityListBelow: true });
      expect(test.adapter.panelBelow()).toBe(false);
    });

    it('pops a thread opened from the threads list back past that list to its Room', async () => {
      const test = setup('/rooms');
      const threads = { ...conversation, panel: { kind: 'threads' } } as const;
      const thread = {
        ...conversation,
        panel: { kind: 'thread', root: '$root:example.org' },
      } as const;
      test.moveTo(roomUrl(thread), { trinityPanelBelow: true });
      test.location.back
        .mockImplementationOnce(() =>
          queueMicrotask(() =>
            test.moveTo(roomUrl(threads), { trinityPanelBelow: true }),
          ),
        )
        .mockImplementationOnce(() =>
          queueMicrotask(() =>
            test.moveTo(roomUrl(conversation), { trinityListBelow: true }),
          ),
        );

      await expect(
        firstValueFrom(test.adapter.project(conversation, { history: 'back' })),
      ).resolves.toBe(true);
      expect(test.location.back).toHaveBeenCalledTimes(2);
      expect(test.navigate).not.toHaveBeenCalled();
    });

    it('stops on an unmarked panel below, such as a deep-linked threads list, and writes the Room there', async () => {
      const test = setup('/rooms');
      const threads = { ...conversation, panel: { kind: 'threads' } } as const;
      const thread = {
        ...conversation,
        panel: { kind: 'thread', root: '$root:example.org' },
      } as const;
      test.moveTo(roomUrl(thread), { trinityPanelBelow: true });
      test.location.back.mockImplementationOnce(() =>
        queueMicrotask(() =>
          test.moveTo(roomUrl(threads), { navigationId: 2 }),
        ),
      );

      await firstValueFrom(
        test.adapter.project(conversation, { history: 'back' }),
      );

      expect(test.location.back).toHaveBeenCalledOnce();
      expect(test.navigate).toHaveBeenCalledWith(
        expect.any(Array),
        expect.objectContaining({ replaceUrl: true }),
      );
      expect(test.navigate).toHaveBeenCalledWith(
        expect.any(Array),
        expect.not.objectContaining({ state: expect.anything() }),
      );
    });

    it('does not pop a Room off to the list unless the Room is marked over it', async () => {
      const test = setup('/rooms');
      const list = { ...conversation, pane: 'list' } as const;
      test.moveTo(roomUrl(members), { trinityPanelBelow: true });
      test.location.back.mockImplementationOnce(() =>
        queueMicrotask(() => test.moveTo(roomUrl(conversation))),
      );

      await firstValueFrom(test.adapter.project(list, { history: 'back' }));

      expect(test.location.back).toHaveBeenCalledOnce();
      expect(test.navigate).toHaveBeenCalledWith(
        expect.any(Array),
        expect.objectContaining({ replaceUrl: true }),
      );
    });

    it('keeps both marks when a repair replaces a panel entry', async () => {
      const test = setup('/rooms');
      test.moveTo(roomUrl(members), {
        trinityListBelow: true,
        trinityPanelBelow: true,
      });

      await firstValueFrom(
        test.adapter.project(members, { history: 'replace', background: true }),
      );

      expect(test.navigate).toHaveBeenCalledWith(
        expect.any(Array),
        expect.objectContaining({
          replaceUrl: true,
          state: { trinityListBelow: true, trinityPanelBelow: true },
        }),
      );
    });

    it('pops a panel and its Room to the list below them', async () => {
      const test = setup('/rooms');
      const list = { ...conversation, pane: 'list' } as const;
      test.moveTo(roomUrl(members), {
        trinityPanelBelow: true,
        trinityListBelow: true,
      });
      test.location.back
        .mockImplementationOnce(() =>
          queueMicrotask(() =>
            test.moveTo(roomUrl(conversation), { trinityListBelow: true }),
          ),
        )
        .mockImplementationOnce(() =>
          queueMicrotask(() => test.moveTo(roomUrl(list))),
        );

      await firstValueFrom(test.adapter.project(list, { history: 'back' }));

      expect(test.location.back).toHaveBeenCalledTimes(2);
      expect(test.navigate).not.toHaveBeenCalled();
    });

    it('stops at the Room below a panel, writing it in place with its list mark', async () => {
      const test = setup('/rooms');
      test.moveTo(roomUrl(members), { trinityPanelBelow: true });
      test.location.back.mockImplementationOnce(() =>
        queueMicrotask(() =>
          test.moveTo(`${roomUrl(conversation)}&event=%24old`, {
            trinityListBelow: true,
          }),
        ),
      );

      await firstValueFrom(
        test.adapter.project(conversation, { history: 'back' }),
      );

      expect(test.location.back).toHaveBeenCalledOnce();
      expect(test.navigate).toHaveBeenCalledWith(
        expect.any(Array),
        expect.objectContaining({
          replaceUrl: true,
          state: { trinityListBelow: true },
        }),
      );
    });
  });

  it('follows the list-below mark of the current history entry', () => {
    const test = setup('/rooms');
    expect(test.adapter.listBelow()).toBe(false);
    test.moveTo('/rooms/x', { trinityListBelow: true });
    expect(test.adapter.listBelow()).toBe(true);
    test.moveTo('/rooms', { navigationId: 3 });
    expect(test.adapter.listBelow()).toBe(false);
  });
});
