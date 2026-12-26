import { Injectable, inject } from '@angular/core';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import {
  describeMatrixRequestFailure,
  initialOf,
  isRoomEncrypted,
  liveRoomState,
  normalizeViaServers,
  type MatrixLinkTarget,
  notSignedInError,
  accountUnavailableError,
} from '@trinity/util/matrix';
import { EventType, type MatrixClient, type Room } from 'matrix-js-sdk';
import { ClientPrefix, Method } from 'matrix-js-sdk/lib/http-api';
import { Observable, defer, from, map, of, switchMap, throwError } from 'rxjs';

export type RoomLinkMembership =
  'join' | 'invite' | 'knock' | 'ban' | 'leave' | 'unknown';

export type RoomLinkJoinRule =
  | 'public'
  | 'knock'
  | 'knock_restricted'
  | 'restricted'
  | 'invite'
  | 'private'
  | 'unknown';

export type RoomLinkAction = 'open' | 'accept' | 'join' | 'knock' | 'none';

type RoomTarget = Extract<MatrixLinkTarget, { kind: 'room' }>;

interface ResolvedRoom {
  readonly roomId: string;
  readonly target: RoomTarget;
}

/** Information safe to project into the room-link preview UI. */
export interface RoomLinkPreview {
  /** Account whose Matrix client resolved this preview and must perform its action. */
  readonly accountId: string;
  readonly roomId: string;
  readonly requestedAddress: string | null;
  readonly canonicalAddress: string | null;
  readonly name: string;
  readonly initial: string;
  readonly topic: string | null;
  readonly avatarMxc: string | null;
  readonly memberCount: number | null;
  readonly encrypted: boolean | null;
  readonly joinRule: RoomLinkJoinRule;
  readonly membership: RoomLinkMembership;
  readonly action: RoomLinkAction;
  readonly isSpace: boolean;
  readonly via: readonly string[];
}

/** Error state shown by a failed room preview. */
export interface RoomLinkPreviewFailure {
  /** A `timeline` key. */
  readonly titleKey: `timeline.roomLink.error.${string}`;
  /** A `timeline` key, or null where the shared request-failure message says it. */
  readonly messageKey: `timeline.roomLink.error.${string}` | null;
  readonly retryable: boolean;
}

function membershipOf(value: unknown): RoomLinkMembership {
  return value === 'join' ||
    value === 'invite' ||
    value === 'knock' ||
    value === 'ban' ||
    value === 'leave'
    ? value
    : 'unknown';
}

function joinRuleOf(value: unknown): RoomLinkJoinRule {
  return value === 'public' ||
    value === 'knock' ||
    value === 'knock_restricted' ||
    value === 'restricted' ||
    value === 'invite' ||
    value === 'private'
    ? value
    : 'unknown';
}

function accountIdOf(client: MatrixClient): string {
  const accountId = client.getUserId();
  if (!accountId) throw accountUnavailableError();
  return accountId;
}

/** Exhaustive action mapping: never offer a membership write that cannot be justified. */
export function roomLinkAction(
  membership: RoomLinkMembership,
  joinRule: RoomLinkJoinRule,
  restrictedEligible = false,
): RoomLinkAction {
  if (membership === 'join') return 'open';
  if (membership === 'invite') return 'accept';
  if (membership !== 'leave' && membership !== 'unknown') return 'none';
  if (
    joinRule === 'public' ||
    ((joinRule === 'restricted' || joinRule === 'knock_restricted') &&
      restrictedEligible)
  ) {
    return 'join';
  }
  if (joinRule === 'knock' || joinRule === 'knock_restricted') return 'knock';
  return 'none';
}

/** Map request failures to room-specific, privacy-safe copy, as `timeline` keys. */
export function describeRoomLinkPreviewFailure(
  error: unknown,
): RoomLinkPreviewFailure {
  const failure = describeMatrixRequestFailure(error);
  if (failure.diagnostic.httpStatus === 404) {
    return {
      titleKey: 'timeline.roomLink.error.notFoundTitle',
      messageKey: 'timeline.roomLink.error.notFound',
      retryable: false,
    };
  }
  if (failure.kind === 'permission') {
    return {
      titleKey: 'timeline.roomLink.error.unavailableTitle',
      messageKey: 'timeline.roomLink.error.unavailable',
      retryable: false,
    };
  }
  if (failure.kind === 'network' || failure.kind === 'timeout') {
    return {
      titleKey: 'timeline.roomLink.error.connectionTitle',
      messageKey: null,
      retryable: true,
    };
  }
  if (failure.kind === 'server' || failure.kind === 'rate-limit') {
    return {
      titleKey: 'timeline.roomLink.error.homeserverTitle',
      messageKey: null,
      retryable: true,
    };
  }
  return {
    titleKey: 'timeline.roomLink.error.previewTitle',
    messageKey: null,
    retryable: true,
  };
}

/**
 * Resolves room links into preview data and performs the explicit membership actions.
 * Every network action is cold. Synced joined/invited/knocked/banned rooms are projected
 * locally first so a homeserver without the unstable summary endpoint cannot regress links
 * to rooms the client already knows. An address goes through the room directory before that.
 */
@Injectable({ providedIn: 'root' })
export class RoomLinkService {
  private readonly matrix = inject(MatrixClientService);

  preview(target: RoomTarget, accountId?: string): Observable<RoomLinkPreview> {
    return defer(() => {
      if (!this.matrix.isInitialized) {
        return throwError(() => notSignedInError());
      }
      // An invite row names its own account; a pasted link previews as the active one.
      const client = accountId
        ? this.matrix.clientFor(accountId)
        : this.matrix.instance;
      if (!client) return throwError(() => accountUnavailableError());
      return from(this.resolveAddress(client, target)).pipe(
        switchMap((resolved) => this.previewRoom(client, resolved)),
      );
    });
  }

  /** Join only after the preview's explicit Join action is pressed. Cold. */
  join(preview: RoomLinkPreview): Observable<string> {
    return defer(() => {
      const client = this.matrix.clientFor(preview.accountId);
      if (!client) return throwError(() => accountUnavailableError());
      return from(
        client.joinRoom(
          preview.roomId,
          preview.via.length > 0 ? { viaServers: [...preview.via] } : undefined,
        ),
      ).pipe(map((room) => room.roomId));
    });
  }

  /** Request access only after the preview's explicit knock action is pressed. Cold. */
  knock(preview: RoomLinkPreview): Observable<void> {
    return defer(() => {
      const client = this.matrix.clientFor(preview.accountId);
      if (!client) return throwError(() => accountUnavailableError());
      return from(
        client.knockRoom(
          preview.roomId,
          preview.via.length > 0 ? { viaServers: [...preview.via] } : undefined,
        ),
      ).pipe(map(() => void 0));
    });
  }

  /**
   * The room an address leads to. Only the directory can say: any room can claim any address
   * in its own state, so a synced room that lists this one proves nothing.
   */
  private async resolveAddress(
    client: MatrixClient,
    target: RoomTarget,
  ): Promise<ResolvedRoom> {
    if (!target.roomIdOrAlias.startsWith('#')) {
      return { roomId: target.roomIdOrAlias, target };
    }
    const directory = await client.getRoomIdForAlias(target.roomIdOrAlias);
    const via = [...(target.via ?? []), ...directory.servers];
    return { roomId: directory.room_id, target: { ...target, via } };
  }

  private previewRoom(
    client: MatrixClient,
    { roomId, target: requested }: ResolvedRoom,
  ): Observable<RoomLinkPreview> {
    const via = normalizeViaServers(requested.via ?? []);
    const target = { ...requested, via: via.length > 0 ? via : undefined };
    const local = client.getRoom(roomId);
    const membership = membershipOf(local?.getMyMembership());
    if (
      local &&
      (membership === 'join' ||
        membership === 'invite' ||
        membership === 'knock' ||
        membership === 'ban')
    ) {
      const encrypted =
        membership === 'join'
          ? from(isRoomEncrypted(local, client.getCrypto?.()))
          : of(local.hasEncryptionStateEvent());
      return encrypted.pipe(
        map((isEncrypted) =>
          this.fromLocal(client, local, target, membership, isEncrypted),
        ),
      );
    }
    return from(this.roomSummary(client, roomId, via)).pipe(
      map((summary) =>
        this.fromRemote(summary, target, local, membership, client),
      ),
    );
  }

  private async roomSummary(
    client: MatrixClient,
    roomId: string,
    via: readonly string[],
  ): Promise<Record<string, unknown>> {
    try {
      return await client.http.authedRequest<Record<string, unknown>>(
        Method.Get,
        `/room_summary/${encodeURIComponent(roomId)}`,
        via.length > 0 ? { via: [...via] } : undefined,
        undefined,
        { prefix: ClientPrefix.V1 },
      );
    } catch (error: unknown) {
      // matrix-js-sdk currently exposes only the pre-standard MSC3266 helper.
      // Retain it for homeservers which have not implemented the stable endpoint.
      if (
        typeof error === 'object' &&
        error !== null &&
        'errcode' in error &&
        error.errcode === 'M_UNRECOGNIZED'
      ) {
        return (await client.getRoomSummary(roomId, [
          ...via,
        ])) as unknown as Record<string, unknown>;
      }
      throw error;
    }
  }

  private fromLocal(
    client: MatrixClient,
    room: Room,
    target: RoomTarget,
    membership: RoomLinkMembership,
    encrypted: boolean,
  ): RoomLinkPreview {
    const state = liveRoomState(room);
    const topic = state
      ?.getStateEvents(EventType.RoomTopic, '')
      ?.getContent()?.['topic'];
    const joinRule = joinRuleOf(
      state?.getStateEvents(EventType.RoomJoinRules, '')?.getContent()?.[
        'join_rule'
      ],
    );
    return this.build({
      accountId: accountIdOf(client),
      roomId: room.roomId,
      target,
      canonicalAddress: room.getCanonicalAlias(),
      name: room.name || room.getCanonicalAlias() || room.roomId,
      topic: typeof topic === 'string' && topic ? topic : null,
      avatarMxc: room.getMxcAvatarUrl(),
      memberCount: room.getJoinedMemberCount(),
      encrypted,
      joinRule,
      membership,
      isSpace: room.isSpaceRoom(),
    });
  }

  private fromRemote(
    summary: Record<string, unknown>,
    target: RoomTarget,
    local: Room | null,
    localMembership: RoomLinkMembership,
    client: MatrixClient,
  ): RoomLinkPreview {
    const raw = summary;
    const canonical =
      typeof raw['canonical_alias'] === 'string'
        ? raw['canonical_alias']
        : (local?.getCanonicalAlias() ?? null);
    const membership =
      localMembership !== 'unknown'
        ? localMembership
        : membershipOf(raw['membership']);
    // Per the stable endpoint, an omitted join_rule means public.
    const joinRule =
      raw['join_rule'] === undefined ? 'public' : joinRuleOf(raw['join_rule']);
    const allowedRoomIds = Array.isArray(raw['allowed_room_ids'])
      ? raw['allowed_room_ids'].filter(
          (value): value is string =>
            typeof value === 'string' && value.startsWith('!'),
        )
      : [];
    const restrictedEligible = allowedRoomIds.some(
      (roomId) =>
        membershipOf(client.getRoom(roomId)?.getMyMembership()) === 'join',
    );
    const encryption = raw['encryption'] ?? raw['im.nheko.summary.encryption'];
    const roomId =
      typeof raw['room_id'] === 'string'
        ? raw['room_id']
        : target.roomIdOrAlias;
    const name = typeof raw['name'] === 'string' ? raw['name'] : null;
    const topic = typeof raw['topic'] === 'string' ? raw['topic'] : null;
    const avatarMxc =
      typeof raw['avatar_url'] === 'string' ? raw['avatar_url'] : null;
    const memberCount = raw['num_joined_members'];
    return this.build({
      accountId: accountIdOf(client),
      roomId,
      target,
      canonicalAddress: canonical,
      name: name || canonical || roomId,
      topic,
      avatarMxc,
      memberCount:
        typeof memberCount === 'number' && Number.isFinite(memberCount)
          ? memberCount
          : null,
      encrypted:
        typeof encryption === 'string'
          ? true
          : local
            ? local.hasEncryptionStateEvent()
            : null,
      joinRule,
      membership,
      isSpace: raw['room_type'] === 'm.space',
      restrictedEligible,
    });
  }

  private build(values: {
    accountId: string;
    roomId: string;
    target: RoomTarget;
    canonicalAddress: string | null;
    name: string;
    topic: string | null;
    avatarMxc: string | null;
    memberCount: number | null;
    encrypted: boolean | null;
    joinRule: RoomLinkJoinRule;
    membership: RoomLinkMembership;
    isSpace: boolean;
    restrictedEligible?: boolean;
  }): RoomLinkPreview {
    return {
      accountId: values.accountId,
      roomId: values.roomId,
      requestedAddress: values.target.roomIdOrAlias.startsWith('#')
        ? values.target.roomIdOrAlias
        : null,
      canonicalAddress: values.canonicalAddress,
      name: values.name,
      initial: initialOf(values.name),
      topic: values.topic,
      avatarMxc: values.avatarMxc,
      memberCount: values.memberCount,
      encrypted: values.encrypted,
      joinRule: values.joinRule,
      membership: values.membership,
      action: roomLinkAction(
        values.membership,
        values.joinRule,
        values.restrictedEligible,
      ),
      isSpace: values.isSpace,
      via: values.target.via ?? [],
    };
  }
}
