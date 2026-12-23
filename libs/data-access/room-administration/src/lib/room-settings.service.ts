import { Injectable, inject } from '@angular/core';
import { toObservable } from '@angular/core/rxjs-interop';
import {
  EventType,
  ClientEvent,
  GuestAccess,
  HistoryVisibility,
  JoinRule,
  KnownMembership,
  RoomStateEvent,
  type MatrixClient,
  type MatrixEvent,
  type Room,
  type RoomState,
} from 'matrix-js-sdk';

// Re-exported because they appear in the public surface; components must never import
// matrix-js-sdk themselves, and need the enum values to build choice lists.
export {
  GuestAccess,
  HistoryVisibility,
  JoinRule,
  RestrictedAllowType,
} from 'matrix-js-sdk';
import {
  Observable,
  Subject,
  defer,
  filter,
  from,
  map,
  merge,
  of,
  switchMap,
  tap,
  throwError,
} from 'rxjs';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { withoutImageMetadata } from '@trinity/data-access/media';
import type {
  RoomJoinRulesEventContent,
  RoomMemberEventContent,
} from 'matrix-js-sdk/lib/@types/state_events';
import { isRoomEncrypted, liveRoomState } from '@trinity/util/matrix';
import {
  RoomActionPermissionsService,
  type RoomSettingsPermissions,
} from './room-action-permissions.service';
import {
  recoverRoomAdministrationRequest,
  roomAdministrationInvalidInput,
  roomAdministrationNotSignedIn,
} from './room-administration-error';
import {
  allowedSpaceIdsOf,
  invalidAllowedSpaceId,
  restrictedAllowEntriesForWrite,
} from './room-access-policy';
import { roomAdvancedInfo, type RoomAdvancedInfo } from './room-advanced-info';
import { roomBridges, type RoomBridges } from './room-bridges';
import type { CurrentRoomServerAcl } from './room-server-acl';
import { roomServerAcl } from './room-server-acl.service';

/** Which room-settings fields the current user may edit (from the room's power levels). */
export interface EditableRoomFields {
  name: boolean;
  topic: boolean;
  avatar: boolean;
  joinRule: boolean;
  history: boolean;
  guestAccess: boolean;
  serverAcl: boolean;
}

/** A room's identity fields, for seeding a settings dialog. */
export interface RoomIdentity {
  name: string;
  topic: string;
  avatarMxc: string | null;
}

/** A room's access controls: who can join and how far back history is visible. */
export interface RoomAccess {
  joinRule: JoinRule;
  historyVisibility: HistoryVisibility;
  /** Whether guest accounts may join; only meaningful where anyone can join. */
  guestAccess: GuestAccess;
  /**
   * The spaces whose members may join, from the `allow` list of a `restricted` join rule
   * (MSC3083). Empty for every other rule. An empty list under `restricted` is a room nobody
   * can join, so {@link RoomSettingsService.setJoinRule} refuses to write one.
   */
  allowedSpaceIds: string[];
}

/**
 * The name and picture a person shows in one room: the `displayname` and `avatar_url` of their
 * own `m.room.member` event. The homeserver rewrites that event in every room when the account's
 * profile changes, which replaces these values.
 */
export interface OwnRoomProfile {
  /** Empty when the member event carries no name. */
  readonly displayName: string;
  readonly avatarMxc: string | null;
  /** Null until the account's profile has been read from the homeserver. */
  readonly differsFromAccount: boolean | null;
}

/** The parts of {@link OwnRoomProfile} to change; an omitted part keeps its value. */
export interface OwnRoomProfileChange {
  /** Trimmed before it is sent; an empty name removes the name from the room. */
  readonly displayName?: string;
  /** An image to upload and show as the picture. */
  readonly avatar?: File;
}

type MemberContent = Record<string, unknown>;

interface AccountProfile {
  readonly displayName: string;
  readonly avatarMxc: string | null;
}

/** Immutable ownership carried by the Room settings lifetime and every command it creates. */
export interface RoomSettingsTarget {
  readonly accountId: string;
  readonly roomId: string;
}

export type RoomSettingsAvailability =
  'available' | 'account-unavailable' | 'room-unavailable';

/** SDK-authoritative view for one exact Room settings target. */
export interface RoomSettingsSnapshot {
  readonly target: RoomSettingsTarget;
  readonly availability: RoomSettingsAvailability;
  readonly openingAccountActive: boolean;
  readonly identity: RoomIdentity;
  readonly access: RoomAccess;
  readonly ownProfile: OwnRoomProfile;
  readonly serverAcl: CurrentRoomServerAcl;
  readonly permissions: RoomSettingsPermissions;
  readonly encrypted: boolean | null;
  readonly supportsRestricted: boolean;
  readonly supportsKnock: boolean;
  readonly supportsKnockRestricted: boolean;
  /** Technical details for Room settings › Advanced; never throws on partial state. */
  readonly advanced: RoomAdvancedInfo;
  /** The bridges the room's state names; none listed for a room that is not bridged. */
  readonly bridges: RoomBridges;
}

/** One current state event, for the read-only room state viewer. */
export interface RoomStateEntry {
  readonly type: string;
  readonly stateKey: string;
  /** The event as stored (state events are not end-to-end encrypted). A shallow copy: treat it as read-only, nested content is shared with the SDK. */
  readonly event: Readonly<Record<string, unknown>>;
}

type RoomSettingsTargetInput = RoomSettingsTarget | string;

/** A room with no join-rules state defaults to invite-only, per the Matrix spec. */
const DEFAULT_JOIN_RULE = JoinRule.Invite;
/** A room with no history-visibility state defaults to `shared`, per the spec. */
const DEFAULT_HISTORY_VISIBILITY = HistoryVisibility.Shared;

/** MSC3787 join rule; matrix-js-sdk's `JoinRule` enum has no member for it. */
export const KNOCK_RESTRICTED = 'knock_restricted' as JoinRule;

/** Whether the rule carries an `allow` list of spaces. */
export function takesAllowList(rule: JoinRule): boolean {
  return rule === JoinRule.Restricted || rule === KNOCK_RESTRICTED;
}

/**
 * Writes a room's editable metadata — display name (`m.room.name`) and topic
 * (`m.room.topic`) — and reports which the current user may change, from the room's
 * power levels. Writes are cold Observables (fire on subscribe); the synced client
 * reflects the change through its state listeners, so no manual refresh is needed.
 */
@Injectable({ providedIn: 'root' })
export class RoomSettingsService {
  private readonly matrix = inject(MatrixClientService);
  private readonly permissions = inject(RoomActionPermissionsService);
  // Created once: a `toObservable` made per call would outlive its subscriber until this
  // root service is destroyed.
  private readonly accountIds$ = toObservable(this.matrix.accountIds);
  private readonly activeAccount$ = toObservable(this.matrix.activeUserId);
  /** Per client and room: the shared room-encrypted check's latest answer. */
  private readonly encryptionAnswers = new WeakMap<
    MatrixClient,
    Map<string, boolean>
  >();
  /** Per client: the account's own profile as the homeserver last reported it. */
  private readonly accountProfiles = new WeakMap<
    MatrixClient,
    AccountProfile
  >();
  private readonly accountProfileRead$ = new Subject<MatrixClient>();
  /**
   * Per client and room: the own member content last sent, with the room's content it was
   * built on. Room state only changes on the next sync, so a second write made before then
   * builds on what was sent instead of undoing it.
   */
  private readonly sentOwnMembers = new WeakMap<
    MatrixClient,
    Map<string, { readonly builtOn: string; readonly sent: MemberContent }>
  >();

  /** Rename the room (`m.room.name`). Cold — runs on subscribe. */
  setName(target: RoomSettingsTargetInput, name: string): Observable<void> {
    return defer(() => {
      const context = this.commandContext(target);
      if (!context) {
        return throwError(() => roomAdministrationNotSignedIn('set-name'));
      }
      this.permissions.assert(context.permissions.name);
      return from(context.client.setRoomName(context.roomId, name.trim())).pipe(
        map(() => void 0),
        recoverRoomAdministrationRequest('set-name'),
      );
    });
  }

  /** Set the room topic (`m.room.topic`); an empty string clears it. Cold. */
  setTopic(target: RoomSettingsTargetInput, topic: string): Observable<void> {
    return defer(() => {
      const context = this.commandContext(target);
      if (!context) {
        return throwError(() => roomAdministrationNotSignedIn('set-topic'));
      }
      this.permissions.assert(context.permissions.topic);
      return from(
        context.client.setRoomTopic(context.roomId, topic.trim()),
      ).pipe(
        map(() => void 0),
        recoverRoomAdministrationRequest('set-topic'),
      );
    });
  }

  /**
   * Upload a picked image and set it as the room avatar (`m.room.avatar`). Cold —
   * uploads on subscribe, then writes the state event pointing at the new mxc.
   */
  setAvatar(target: RoomSettingsTargetInput, file: File): Observable<void> {
    return defer(() => {
      const context = this.commandContext(target);
      if (!context) {
        return throwError(() => roomAdministrationNotSignedIn('set-avatar'));
      }
      this.permissions.assert(context.permissions.avatar);
      const { client, roomId } = context;
      // A room photo is visible to everyone who can see the room, so it leaves without
      // its location, camera and capture time, like any other photo.
      return this.uploadImage(client, file).pipe(
        switchMap((res) =>
          defer(() => {
            if (this.clientFor(target) !== client) {
              throw new Error(
                'The originating account became unavailable before the photo uploaded.',
              );
            }
            this.permissions.assert(this.permissionsFor(target).avatar);
            return from(
              client.sendStateEvent(
                roomId,
                EventType.RoomAvatar,
                { url: res.content_uri },
                '',
              ),
            );
          }).pipe(
            recoverRoomAdministrationRequest('set-avatar', {
              completedStep: 'media-upload',
            }),
          ),
        ),
        map(() => void 0),
        recoverRoomAdministrationRequest('upload-avatar'),
      );
    });
  }

  private uploadImage(
    client: MatrixClient,
    file: File,
  ): Observable<{ content_uri: string }> {
    return from(withoutImageMetadata(file)).pipe(
      switchMap((upload) =>
        client.uploadContent(upload, {
          name: file.name,
          type: file.type || 'application/octet-stream',
        }),
      ),
    );
  }

  /**
   * Change the name or picture this account shows in one room, leaving the account's profile
   * and its other rooms alone. Cold: uploads a new picture on subscribe, then writes the
   * member event.
   */
  setOwnRoomProfile(
    target: RoomSettingsTarget,
    change: OwnRoomProfileChange,
  ): Observable<void> {
    return defer(() => {
      const client = this.clientFor(target);
      if (!client) {
        return throwError(() =>
          roomAdministrationNotSignedIn('set-own-room-profile'),
        );
      }
      const avatarUrl$: Observable<string | undefined> = change.avatar
        ? this.uploadImage(client, change.avatar).pipe(
            map((res) => res.content_uri),
          )
        : of(undefined);
      return avatarUrl$.pipe(
        switchMap((avatarUrl) =>
          this.writeOwnMemberProfile(
            'set-own-room-profile',
            client,
            target.roomId,
            { displayName: change.displayName?.trim(), avatarUrl },
          ),
        ),
        recoverRoomAdministrationRequest('set-own-room-profile'),
      );
    });
  }

  /** Put the account's own name and picture back in one room. Cold. */
  resetOwnRoomProfile(target: RoomSettingsTarget): Observable<void> {
    return defer(() => {
      const client = this.clientFor(target);
      if (!client) {
        return throwError(() =>
          roomAdministrationNotSignedIn('reset-own-room-profile'),
        );
      }
      return this.readAccountProfile(client).pipe(
        switchMap((account) =>
          this.writeOwnMemberProfile(
            'reset-own-room-profile',
            client,
            target.roomId,
            {
              displayName: account.displayName,
              avatarUrl: account.avatarMxc ?? '',
            },
          ),
        ),
        recoverRoomAdministrationRequest('reset-own-room-profile'),
      );
    });
  }

  /**
   * Re-send the account's member event with only the given profile keys changed; `undefined`
   * keeps a key and an empty value removes it. The event replaces the whole content, so the
   * other keys (such as `is_direct`) go back as they were, with one exception.
   *
   * `join_authorised_via_users_server` is left out. From room version 8 a member event that
   * carries it is rejected unless the named user's homeserver signed it, which only happens
   * for the join itself; a member who is already joined needs no authorising server.
   */
  private writeOwnMemberProfile(
    operation: string,
    client: MatrixClient,
    roomId: string,
    change: { readonly displayName?: string; readonly avatarUrl?: string },
  ): Observable<void> {
    return defer(() => {
      const inRoom = ownMemberContent(client, client.getRoom(roomId));
      const builtOn = JSON.stringify(inRoom);
      const sentByRoom = this.sentOwnMembers.get(client) ?? new Map();
      const lastSent = sentByRoom.get(roomId);
      const current = lastSent?.builtOn === builtOn ? lastSent.sent : inRoom;
      if (current?.['membership'] !== KnownMembership.Join) {
        throw roomAdministrationInvalidInput(
          operation,
          'Only a joined member has a name and picture in the room.',
        );
      }
      const content: MemberContent = { ...current };
      delete content['join_authorised_via_users_server'];
      setOrRemove(content, 'displayname', change.displayName);
      setOrRemove(content, 'avatar_url', change.avatarUrl);
      return from(
        client.sendStateEvent(
          roomId,
          EventType.RoomMember,
          content as unknown as RoomMemberEventContent,
          client.getSafeUserId(),
        ),
      ).pipe(
        tap(() => {
          sentByRoom.set(roomId, { builtOn, sent: content });
          this.sentOwnMembers.set(client, sentByRoom);
        }),
        map(() => void 0),
      );
    });
  }

  private readAccountProfile(client: MatrixClient): Observable<AccountProfile> {
    return from(client.getProfileInfo(client.getSafeUserId())).pipe(
      map((info) => ({
        displayName: info.displayname ?? '',
        avatarMxc: info.avatar_url || null,
      })),
      tap((profile) => {
        this.accountProfiles.set(client, profile);
        this.accountProfileRead$.next(client);
      }),
    );
  }

  private ownProfileFor(
    client: MatrixClient | null,
    room: Room | null,
  ): OwnRoomProfile {
    const content = client ? ownMemberContent(client, room) : undefined;
    const name = content?.['displayname'];
    const avatar = content?.['avatar_url'];
    const displayName = typeof name === 'string' ? name : '';
    const avatarMxc = typeof avatar === 'string' && avatar ? avatar : null;
    const account = client ? this.accountProfiles.get(client) : undefined;
    return {
      displayName,
      avatarMxc,
      differsFromAccount: account
        ? displayName !== account.displayName || avatarMxc !== account.avatarMxc
        : null,
    };
  }

  /**
   * Set who may join the room (`m.room.join_rules`) — e.g. public vs invite-only.
   * Cold — runs on subscribe.
   */
  setJoinRule(
    target: RoomSettingsTargetInput,
    joinRule: JoinRule,
    allowedSpaceIds: readonly string[] = [],
  ): Observable<void> {
    return defer(() => {
      const context = this.commandContext(target);
      if (!context) {
        return throwError(() => roomAdministrationNotSignedIn('set-join-rule'));
      }
      this.permissions.assert(context.permissions.joinRule);
      const { client, roomId } = context;
      const restricted = takesAllowList(joinRule);
      // A `restricted` rule with no `allow` entries can never be joined, even by members of
      // the gating space, and only an admin could undo it. Refused here, the one place every
      // join-rule write passes through.
      if (restricted && allowedSpaceIds.length === 0) {
        return throwError(() =>
          roomAdministrationInvalidInput(
            'set-join-rule',
            'A restricted join rule needs at least one space to allow in.',
          ),
        );
      }
      const invalidAllowedSpace = invalidAllowedSpaceId(allowedSpaceIds);
      if (restricted && invalidAllowedSpace) {
        return throwError(() =>
          roomAdministrationInvalidInput(
            'set-join-rule',
            'Every allowed Space must have a valid Matrix Room ID.',
          ),
        );
      }
      const content: RoomJoinRulesEventContent = { join_rule: joinRule };
      if (restricted) {
        const room = client.getRoom(roomId);
        const currentAllow = room
          ? liveRoomState(room)
              ?.getStateEvents(EventType.RoomJoinRules, '')
              ?.getContent()?.['allow']
          : undefined;
        content.allow = restrictedAllowEntriesForWrite(
          allowedSpaceIds,
          currentAllow,
        );
      }
      return from(
        client.sendStateEvent(roomId, EventType.RoomJoinRules, content, ''),
      ).pipe(
        map(() => void 0),
        recoverRoomAdministrationRequest('set-join-rule'),
      );
    });
  }

  /**
   * Whether `roomId` can carry a `restricted` join rule at all. MSC3083 landed in room
   * version 8; an older room accepts the rule as an unrecognised string and enforces nothing,
   * so it silently stays as open as it was. False when the version is missing or unparseable.
   */
  supportsRestricted(target: RoomSettingsTargetInput): boolean {
    return this.roomVersionAtLeast(target, 8);
  }

  /** Whether the room can carry a `knock` join rule (room version 7+). */
  supportsKnock(target: RoomSettingsTargetInput): boolean {
    return this.roomVersionAtLeast(target, 7);
  }

  /** Whether the room can carry a `knock_restricted` join rule (room version 10+). */
  supportsKnockRestricted(target: RoomSettingsTargetInput): boolean {
    return this.roomVersionAtLeast(target, 10);
  }

  private roomVersionAtLeast(
    target: RoomSettingsTargetInput,
    minimum: number,
  ): boolean {
    const room = this.roomFor(target);
    if (!room) return false;
    const version = Number.parseInt(room.getVersion() ?? '', 10);
    return Number.isFinite(version) && version >= minimum;
  }

  /**
   * Set how far back new members can read history (`m.room.history_visibility`).
   * Cold — runs on subscribe.
   */
  setHistoryVisibility(
    target: RoomSettingsTargetInput,
    historyVisibility: HistoryVisibility,
  ): Observable<void> {
    return defer(() => {
      const context = this.commandContext(target);
      if (!context) {
        return throwError(() =>
          roomAdministrationNotSignedIn('set-history-visibility'),
        );
      }
      this.permissions.assert(context.permissions.history);
      const { client, roomId } = context;
      return from(
        client.sendStateEvent(
          roomId,
          EventType.RoomHistoryVisibility,
          { history_visibility: historyVisibility },
          '',
        ),
      ).pipe(
        map(() => void 0),
        recoverRoomAdministrationRequest('set-history-visibility'),
      );
    });
  }

  /**
   * Set whether guest accounts may join (`m.room.guest_access`). Cold — runs on subscribe.
   *
   * Sends the state event itself: the SDK's `setGuestAccess` can also write
   * `m.room.history_visibility` in the same call.
   */
  setGuestAccess(
    target: RoomSettingsTargetInput,
    guestAccess: GuestAccess,
  ): Observable<void> {
    return defer(() => {
      const context = this.commandContext(target);
      if (!context) {
        return throwError(() =>
          roomAdministrationNotSignedIn('set-guest-access'),
        );
      }
      this.permissions.assert(context.permissions.guestAccess);
      const { client, roomId } = context;
      return from(
        client.sendStateEvent(
          roomId,
          EventType.RoomGuestAccess,
          { guest_access: guestAccess },
          '',
        ),
      ).pipe(
        map(() => void 0),
        recoverRoomAdministrationRequest('set-guest-access'),
      );
    });
  }

  /**
   * The room's current name, topic and avatar, straight from state, for seeding a settings
   * dialog.
   *
   * Reads the raw `m.room.name` event, NOT `Room.name`: the SDK's is a computed display name
   * that invents one from the member list for a nameless room, which would make the dialog's
   * "did this field change?" compare against something nobody typed and write it back.
   */
  currentIdentity(target: RoomSettingsTargetInput): RoomIdentity {
    const blank: RoomIdentity = { name: '', topic: '', avatarMxc: null };
    const room = this.roomFor(target);
    if (!room) return blank;
    const state = liveRoomState(room);
    const read = (type: EventType, key: string): unknown =>
      state?.getStateEvents(type, '')?.getContent()?.[key];
    const name = read(EventType.RoomName, 'name');
    const topic = read(EventType.RoomTopic, 'topic');
    const avatar = read(EventType.RoomAvatar, 'url');
    return {
      name: typeof name === 'string' ? name : '',
      topic: typeof topic === 'string' ? topic : '',
      avatarMxc: typeof avatar === 'string' && avatar ? avatar : null,
    };
  }

  /** The room's current join rule, history visibility and guest access, falling back to the spec defaults. */
  currentAccess(target: RoomSettingsTargetInput): RoomAccess {
    const fallback: RoomAccess = {
      joinRule: DEFAULT_JOIN_RULE,
      historyVisibility: DEFAULT_HISTORY_VISIBILITY,
      guestAccess: GuestAccess.Forbidden,
      allowedSpaceIds: [],
    };
    const room = this.roomFor(target);
    if (!room) return fallback;
    const state = liveRoomState(room);
    const joinRule = state
      ?.getStateEvents(EventType.RoomJoinRules, '')
      ?.getContent()?.['join_rule'];
    const historyVisibility = state
      ?.getStateEvents(EventType.RoomHistoryVisibility, '')
      ?.getContent()?.['history_visibility'];
    const guestAccess = state
      ?.getStateEvents(EventType.RoomGuestAccess, '')
      ?.getContent()?.['guest_access'];
    const rule = (joinRule as JoinRule) ?? DEFAULT_JOIN_RULE;
    // Only `restricted` and `knock_restricted` have an allow list; a leftover `allow` under another rule is
    // inert and would make a dialog see (and write) an access change that isn't there.
    const allow = takesAllowList(rule)
      ? state?.getStateEvents(EventType.RoomJoinRules, '')?.getContent()?.[
          'allow'
        ]
      : undefined;
    return {
      joinRule: rule,
      historyVisibility:
        (historyVisibility as HistoryVisibility) ?? DEFAULT_HISTORY_VISIBILITY,
      // Guests are kept out unless the room says `can_join`, per the Matrix spec.
      guestAccess:
        guestAccess === GuestAccess.CanJoin
          ? GuestAccess.CanJoin
          : GuestAccess.Forbidden,
      allowedSpaceIds: allowedSpaceIdsOf(allow),
    };
  }

  /** Which fields the current user's power level lets them edit in `roomId`. */
  editableFields(target: RoomSettingsTargetInput): EditableRoomFields {
    const permissions = this.permissionsFor(target);
    return {
      name: permissions.name.available,
      topic: permissions.topic.available,
      avatar: permissions.avatar.available,
      joinRule: permissions.joinRule.available,
      history: permissions.history.available,
      guestAccess: permissions.guestAccess.available,
      serverAcl: permissions.serverAcl.available,
    };
  }

  /** Read the complete current view for one Account-and-Room target. */
  snapshot(target: RoomSettingsTarget): RoomSettingsSnapshot {
    const client = this.matrix.clientFor(target.accountId);
    const room = client?.getRoom(target.roomId) ?? null;
    const joined = room?.getMyMembership() === KnownMembership.Join;
    // Unknown (null) until the crypto store has answered, so Turn on is never offered for a
    // room it may know is encrypted.
    const encrypted =
      client && room
        ? room.hasEncryptionStateEvent() ||
          (this.encryptionAnswersFor(client).get(room.roomId) ?? null)
        : null;
    const availability: RoomSettingsAvailability = !client
      ? 'account-unavailable'
      : !room || !joined
        ? 'room-unavailable'
        : 'available';
    return {
      target,
      availability,
      openingAccountActive: this.matrix.activeUserId() === target.accountId,
      identity: this.currentIdentity(target),
      access: this.currentAccess(target),
      ownProfile: this.ownProfileFor(client ?? null, room),
      serverAcl: roomServerAcl(room),
      permissions: this.permissions.settingsFor(target),
      encrypted,
      supportsRestricted: this.supportsRestricted(target),
      supportsKnock: this.supportsKnock(target),
      supportsKnockRestricted: this.supportsKnockRestricted(target),
      advanced: {
        ...roomAdvancedInfo(
          target.roomId,
          room ? liveRoomState(room) : undefined,
        ),
        encrypted: encrypted === true,
      },
      bridges: roomBridges(room ? liveRoomState(room) : undefined),
    };
  }

  private encryptionAnswersFor(client: MatrixClient): Map<string, boolean> {
    let answers = this.encryptionAnswers.get(client);
    if (!answers) {
      answers = new Map();
      this.encryptionAnswers.set(client, answers);
    }
    return answers;
  }

  /**
   * Every current state event of one exact target, read once for the state viewer. Unsorted:
   * presentation order belongs to the viewer. Empty when the Account or Room is unavailable.
   */
  stateEvents(target: RoomSettingsTarget): readonly RoomStateEntry[] {
    const room = this.roomFor(target);
    const state = room ? liveRoomState(room) : undefined;
    if (!state) return [];
    return [...state.events].flatMap(([type, byKey]) =>
      [...byKey].map(([stateKey, event]) => ({
        type,
        stateKey,
        event: { ...event.event },
      })),
    );
  }

  /**
   * Observe state for one immutable target. Subscription owns one filtered listener on that
   * Account's client and follows Account removal/replacement without ever retargeting.
   * `withAccountProfile` also reads the account's profile from the homeserver, which
   * `ownProfile.differsFromAccount` needs; without it that stays as last known.
   */
  observe(
    target: RoomSettingsTarget,
    options: { readonly withAccountProfile?: boolean } = {},
  ): Observable<RoomSettingsSnapshot> {
    return merge(of(null), this.accountIds$, this.activeAccount$).pipe(
      switchMap(() =>
        this.observeCurrentClient(target, options.withAccountProfile ?? false),
      ),
    );
  }

  private observeCurrentClient(
    target: RoomSettingsTarget,
    withAccountProfile: boolean,
  ): Observable<RoomSettingsSnapshot> {
    const client = this.matrix.clientFor(target.accountId);
    if (!client) return of(this.snapshot(target));
    return new Observable((subscriber) => {
      const publish = (): void => subscriber.next(this.snapshot(target));
      const onState = (event: MatrixEvent, state?: RoomState): void => {
        if (
          event.getRoomId() === target.roomId ||
          state?.roomId === target.roomId
        ) {
          publish();
        }
      };
      client.on(RoomStateEvent.Events, onState);
      client.on(ClientEvent.Sync, publish);
      publish();
      const room = client.getRoom(target.roomId);
      if (room) {
        void isRoomEncrypted(room, client.getCrypto?.()).then((encrypted) => {
          this.encryptionAnswersFor(client).set(target.roomId, encrypted);
          if (!subscriber.closed) publish();
        });
      }
      // Also fires for a reset's own read, which may be all that changes: a reset that finds
      // the room already matching writes identical content and no state event follows.
      const accountProfile = this.accountProfileRead$
        .pipe(filter((read) => read === client))
        .subscribe(publish);
      if (withAccountProfile) {
        // A failed read leaves the comparison unknown; a reset reads the profile again.
        accountProfile.add(
          this.readAccountProfile(client).subscribe({ error: () => undefined }),
        );
      }
      return () => {
        accountProfile.unsubscribe();
        client.off(RoomStateEvent.Events, onState);
        client.off(ClientEvent.Sync, publish);
      };
    });
  }

  private commandContext(target: RoomSettingsTargetInput): {
    readonly client: MatrixClient;
    readonly roomId: string;
    readonly permissions: RoomSettingsPermissions;
  } | null {
    const client = this.clientFor(target);
    if (!client) return null;
    return {
      client,
      roomId: typeof target === 'string' ? target : target.roomId,
      permissions: this.permissionsFor(target),
    };
  }

  private permissionsFor(
    target: RoomSettingsTargetInput,
  ): RoomSettingsPermissions {
    return typeof target === 'string'
      ? this.permissions.settings(target)
      : this.permissions.settingsFor(target);
  }

  private roomFor(target: RoomSettingsTargetInput): Room | null {
    const client = this.clientFor(target);
    return (
      client?.getRoom(typeof target === 'string' ? target : target.roomId) ??
      null
    );
  }

  private clientFor(target: RoomSettingsTargetInput): MatrixClient | null {
    if (typeof target !== 'string') {
      return this.matrix.clientFor(target.accountId);
    }
    return this.matrix.isInitialized ? this.matrix.instance : null;
  }
}

function ownMemberContent(
  client: MatrixClient,
  room: Room | null,
): Record<string, unknown> | undefined {
  const userId = client.getUserId();
  if (!room || !userId) return undefined;
  return liveRoomState(room)
    ?.getStateEvents(EventType.RoomMember, userId)
    ?.getContent();
}

function setOrRemove(
  content: Record<string, unknown>,
  key: string,
  value: string | undefined,
): void {
  if (value === undefined) return;
  if (value) content[key] = value;
  else delete content[key];
}
