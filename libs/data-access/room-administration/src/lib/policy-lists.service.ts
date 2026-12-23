import { Injectable, inject, signal } from '@angular/core';
import {
  ClientEvent,
  KnownMembership,
  RoomEvent,
  RoomStateEvent,
  type MatrixClient,
  type MatrixEvent,
  type Room,
} from 'matrix-js-sdk';
import { Observable, defer, from, map, throwError } from 'rxjs';
import {
  MatrixClientService,
  projectFromClient,
} from '@trinity/data-access/matrix-client';
import {
  POLICY_LIST_NAME_MAX_LENGTH,
  POLICY_RULES_MAX_PER_LIST,
  POLICY_RULE_EVENT_TYPES,
  createPolicyMatcher,
  liveRoomState,
  policyDisplayText,
  policyRuleFromContent,
  policyRuleKindOfType,
  type PolicyMatch,
  type PolicyMatcher,
  type PolicyRule,
  type PolicyRuleKind,
} from '@trinity/util/matrix';
import {
  WATCHED_POLICY_LISTS_EVENT,
  WATCHED_POLICY_LISTS_MAX,
  policyListAddress,
  roomIdOfReference,
  watchedReferences,
  withRoomWatched,
} from './policy-lists';
import {
  recoverRoomAdministrationRequest,
  roomAdministrationInvalidInput,
  roomAdministrationNotSignedIn,
} from './room-administration-error';

/** A policy room the account watches. Its texts are safe to show as plain text. */
export interface WatchedPolicyList {
  readonly roomId: string;
  /** Null while the room has no name or is not joined. */
  readonly name: string | null;
  /** False while the account is not in the room: no rules can be read then. */
  readonly joined: boolean;
  readonly ruleCount: number;
  /** The room holds more rules than are read. */
  readonly truncated: boolean;
}

/** The room an address led to, before it is watched. */
export interface PolicyListTarget {
  readonly roomId: string;
  readonly via: readonly string[];
  /** False when watching it means joining it first. */
  readonly joined: boolean;
  readonly watched: boolean;
}

/** The rule of a watched list that names a user, with the list's name. */
export interface PolicyListMatch extends PolicyMatch {
  readonly listName: string | null;
}

/** The account data type is not in the SDK's closed map. */
interface WatchedListsAccountData {
  getAccountData(type: string): MatrixEvent | undefined;
  setAccountData(type: string, content: object): Promise<unknown>;
}

const NO_LISTS: readonly WatchedPolicyList[] = [];
const NO_RULES = createPolicyMatcher([]);
const RULE_KINDS: readonly PolicyRuleKind[] = ['user', 'server', 'room'];

/**
 * The policy lists ("ban lists") the active account watches, and who they name. A watched
 * list is a policy room the account has joined and listed in its account data. This only
 * reads: it never bans, removes or hides anyone.
 */
@Injectable({ providedIn: 'root' })
export class PolicyListsService {
  private readonly matrix = inject(MatrixClientService);
  private writes: Promise<void> = Promise.resolve();
  private watchedRoomIds: ReadonlySet<string> = new Set();
  private readonly _lists = signal(NO_LISTS);
  private readonly projected = signal<{
    readonly accountId: string | null;
    readonly matcher: PolicyMatcher;
  }>({ accountId: null, matcher: NO_RULES });

  /** The active account's watched lists while {@link runProjection} is held; empty otherwise. */
  readonly lists = this._lists.asReadonly();

  private readonly onAccountData = (event: MatrixEvent): void => {
    if (event.getType() === WATCHED_POLICY_LISTS_EVENT) {
      this.projection.schedule();
    }
  };

  // Every state event of every room passes through here, so only a rule or the name of a
  // watched room schedules a rebuild.
  private readonly onStateEvent = (event: MatrixEvent): void => {
    const type = event.getType();
    if (
      this.watchedRoomIds.has(event.getRoomId() ?? '') &&
      (type === 'm.room.name' || policyRuleKindOfType(type) !== null)
    ) {
      this.projection.schedule();
    }
  };

  private readonly onMyMembership = (room: Room): void => {
    if (this.watchedRoomIds.has(room.roomId)) this.projection.schedule();
  };

  private readonly projection = projectFromClient({
    id: 'room-administration.policy-lists',
    matrix: this.matrix,
    bind: (client) => {
      client.on(ClientEvent.AccountData, this.onAccountData);
      client.on(RoomStateEvent.Events, this.onStateEvent);
      client.on(RoomEvent.MyMembership, this.onMyMembership);
    },
    unbind: (client) => {
      client.off(ClientEvent.AccountData, this.onAccountData);
      client.off(RoomStateEvent.Events, this.onStateEvent);
      client.off(RoomEvent.MyMembership, this.onMyMembership);
    },
    rebuild: (client) => this.rebuild(client),
    reset: () => {
      this.watchedRoomIds = new Set();
      this._lists.set(NO_LISTS);
      this.projected.set({ accountId: null, matcher: NO_RULES });
    },
  });

  /** Cold projection lifetime; each surface that shows lists or marks holds it while shown. */
  runProjection(): Observable<void> {
    return this.projection.run();
  }

  /**
   * The rule of a watched list that names `userId` or their server, or null. Also null while
   * no {@link runProjection} is held, and when `accountId` is given and is not the account
   * whose lists are projected: one account's lists never mark another account's rooms.
   */
  matchUser(userId: string, accountId?: string | null): PolicyListMatch | null {
    const projected = this.projected();
    if (accountId && accountId !== projected.accountId) return null;
    const match = projected.matcher.matchUser(userId);
    if (!match) return null;
    const list = this._lists().find((entry) => entry.roomId === match.listId);
    return { ...match, listName: list?.name ?? null };
  }

  /**
   * Find the room an address names, resolving an alias, and say whether the account is in
   * it. Nothing changes. Cold — runs on subscribe.
   */
  lookUp(address: string): Observable<PolicyListTarget> {
    return defer(() => {
      const client = this.client();
      if (!client) {
        return throwError(() =>
          roomAdministrationNotSignedIn('look-up-policy-list'),
        );
      }
      const parsed = policyListAddress(address);
      if (!parsed) {
        return throwError(() =>
          roomAdministrationInvalidInput(
            'look-up-policy-list',
            'Not a room address.',
          ),
        );
      }
      return from(resolveRoom(client, parsed.roomIdOrAlias, parsed.via)).pipe(
        map(({ roomId, via }) => ({
          roomId,
          via,
          joined: isJoined(client.getRoom(roomId)),
          watched: watchedRoomIdsOf(client).includes(roomId),
        })),
        recoverRoomAdministrationRequest('look-up-policy-list'),
      );
    });
  }

  /**
   * Watch a list for the account active when this is called, joining its room first when
   * the account is not in it. Joining shows the account's user ID to everyone in that room,
   * so a screen asks before it calls this for a room that is not joined. Cold.
   */
  watch(target: Pick<PolicyListTarget, 'roomId' | 'via'>): Observable<void> {
    return this.write('watch-policy-list', async (client) => {
      if (!isJoined(client.getRoom(target.roomId))) {
        await client.joinRoom(target.roomId, { viaServers: [...target.via] });
      }
      await storeWatched(client, target.roomId, { via: target.via });
    });
  }

  /** Stop watching a list. The account stays in the list's room. Cold. */
  unwatch(roomId: string): Observable<void> {
    return this.write('unwatch-policy-list', (client) =>
      storeWatched(client, roomId, null),
    );
  }

  /**
   * The list is read-modify-write, so each write waits for the previous one and then reads
   * the newest synced content; a queued write still runs if its caller unsubscribes.
   */
  private write(
    operation: string,
    action: (client: MatrixClient) => Promise<void>,
  ): Observable<void> {
    return defer(() => {
      const client = this.client();
      if (!client) {
        return throwError(() => roomAdministrationNotSignedIn(operation));
      }
      const run = this.writes.then(() => action(client));
      this.writes = run.then(
        () => undefined,
        () => undefined,
      );
      return from(run).pipe(recoverRoomAdministrationRequest(operation));
    });
  }

  private client(): MatrixClient | null {
    return this.matrix.isInitialized ? this.matrix.instance : null;
  }

  private rebuild(client: MatrixClient): void {
    const roomIds = watchedRoomIdsOf(client);
    this.watchedRoomIds = new Set(roomIds);
    const read = roomIds.map((roomId) => readList(client, roomId));
    this._lists.set(read.map(({ list }) => list));
    this.projected.set({
      accountId: client.getUserId(),
      matcher: createPolicyMatcher(
        read.map(({ list, rules }) => ({ listId: list.roomId, rules })),
      ),
    });
  }
}

function accountData(client: MatrixClient): WatchedListsAccountData {
  return client as unknown as WatchedListsAccountData;
}

function watchedContent(client: MatrixClient): unknown {
  return accountData(client)
    .getAccountData(WATCHED_POLICY_LISTS_EVENT)
    ?.getContent();
}

/** The distinct rooms the account data names by ID, in its order and up to the cap. */
function watchedRoomIdsOf(client: MatrixClient): string[] {
  const roomIds = watchedReferences(watchedContent(client))
    .map(roomIdOfReference)
    .filter((roomId): roomId is string => roomId !== null);
  return [...new Set(roomIds)].slice(0, WATCHED_POLICY_LISTS_MAX);
}

function storeWatched(
  client: MatrixClient,
  roomId: string,
  watched: { readonly via: readonly string[] } | null,
): Promise<void> {
  return accountData(client)
    .setAccountData(
      WATCHED_POLICY_LISTS_EVENT,
      withRoomWatched(watchedContent(client), roomId, watched),
    )
    .then(() => undefined);
}

async function resolveRoom(
  client: MatrixClient,
  roomIdOrAlias: string,
  via: readonly string[],
): Promise<{ roomId: string; via: readonly string[] }> {
  if (!roomIdOrAlias.startsWith('#')) return { roomId: roomIdOrAlias, via };
  const resolved = await client.getRoomIdForAlias(roomIdOrAlias);
  return {
    roomId: resolved.room_id,
    via: via.length > 0 ? via : resolved.servers.slice(0, 3),
  };
}

function isJoined(room: Room | null): room is Room {
  return room?.getMyMembership() === KnownMembership.Join;
}

function readList(
  client: MatrixClient,
  roomId: string,
): { list: WatchedPolicyList; rules: readonly PolicyRule[] } {
  const room = client.getRoom(roomId);
  if (!isJoined(room)) {
    return {
      list: {
        roomId,
        name: null,
        joined: false,
        ruleCount: 0,
        truncated: false,
      },
      rules: [],
    };
  }
  const { rules, truncated } = readRules(room);
  return {
    list: {
      roomId,
      name: policyDisplayText(room.name, POLICY_LIST_NAME_MAX_LENGTH),
      joined: true,
      ruleCount: rules.length,
      truncated,
    },
    rules,
  };
}

/**
 * The room's ban rules. A rule's state key may hold an event under each of the three type
 * names; the newest name that has one decides, so a rule removed under the current name is
 * not brought back by a copy left under an older one.
 */
function readRules(room: Room): { rules: PolicyRule[]; truncated: boolean } {
  const state = liveRoomState(room);
  const rules: PolicyRule[] = [];
  if (!state) return { rules, truncated: false };
  for (const kind of RULE_KINDS) {
    const decided = new Set<string>();
    for (const type of POLICY_RULE_EVENT_TYPES[kind]) {
      for (const event of state.getStateEvents(type)) {
        const stateKey = event.getStateKey() ?? '';
        if (decided.has(stateKey)) continue;
        decided.add(stateKey);
        const rule = policyRuleFromContent(kind, event.getContent());
        if (!rule) continue;
        if (rules.length >= POLICY_RULES_MAX_PER_LIST) {
          return { rules, truncated: true };
        }
        rules.push(rule);
      }
    }
  }
  return { rules, truncated: false };
}
