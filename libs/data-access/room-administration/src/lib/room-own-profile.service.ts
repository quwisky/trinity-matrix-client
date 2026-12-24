import { Injectable, inject } from '@angular/core';
import {
  EventType,
  KnownMembership,
  type MatrixClient,
  type Room,
} from 'matrix-js-sdk';
import type { RoomMemberEventContent } from 'matrix-js-sdk/lib/@types/state_events';
import {
  Observable,
  Subject,
  defer,
  from,
  map,
  of,
  switchMap,
  tap,
  throwError,
} from 'rxjs';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { liveRoomState } from '@trinity/util/matrix';
import {
  recoverRoomAdministrationRequest,
  roomAdministrationInvalidInput,
  roomAdministrationNotSignedIn,
} from './room-administration-error';
import { uploadImage } from './room-image-upload';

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

/** Synapse refuses a longer display name; other homeservers accept at least this much. */
export const MAX_OWN_ROOM_DISPLAY_NAME_LENGTH = 256;

/** The Account and Room whose own profile a command changes. */
export interface OwnRoomProfileTarget {
  readonly accountId: string;
  readonly roomId: string;
}

/**
 * Reads and writes the name and picture an account shows in one room. Writes are cold
 * Observables; the synced client reflects the change through its state listeners.
 */
@Injectable({ providedIn: 'root' })
export class RoomOwnProfileService {
  private readonly matrix = inject(MatrixClientService);
  /** Per client: the account's own profile as the homeserver last reported it. */
  private readonly accountProfiles = new WeakMap<
    MatrixClient,
    AccountProfile
  >();
  private readonly accountProfileRead = new Subject<MatrixClient>();
  /**
   * Per client and room: the own member content last sent, with the room's content it was
   * built on. Room state only changes on the next sync, so a second write made before then
   * builds on what was sent instead of undoing it.
   */
  private readonly sentOwnMembers = new WeakMap<
    MatrixClient,
    Map<string, { readonly builtOn: string; readonly sent: MemberContent }>
  >();

  /** Emits the client whose account profile was just read from the homeserver. */
  readonly accountProfileRead$ = this.accountProfileRead.asObservable();

  /**
   * Change the name or picture this account shows in one room, leaving the account's profile
   * and its other rooms alone. Cold: uploads a new picture on subscribe, then writes the
   * member event.
   */
  setOwnRoomProfile(
    target: OwnRoomProfileTarget,
    change: OwnRoomProfileChange,
  ): Observable<void> {
    return defer(() => {
      const client = this.matrix.clientFor(target.accountId);
      if (!client) {
        return throwError(() =>
          roomAdministrationNotSignedIn('set-own-room-profile'),
        );
      }
      const avatarUrl$: Observable<string | undefined> = change.avatar
        ? uploadImage(client, change.avatar).pipe(map((res) => res.content_uri))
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

  /** Put the account's own name and picture back in one room, or only its name. Cold. */
  resetOwnRoomProfile(
    target: OwnRoomProfileTarget,
    part: 'name-and-picture' | 'name' = 'name-and-picture',
  ): Observable<void> {
    return defer(() => {
      const client = this.matrix.clientFor(target.accountId);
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
              avatarUrl:
                part === 'name' ? undefined : (account.avatarMxc ?? ''),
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

  /** Read the account's profile from the homeserver and announce it on {@link accountProfileRead$}. */
  readAccountProfile(client: MatrixClient): Observable<AccountProfile> {
    return from(client.getProfileInfo(client.getSafeUserId())).pipe(
      map((info) => ({
        displayName: info.displayname ?? '',
        avatarMxc: info.avatar_url || null,
      })),
      tap((profile) => {
        this.accountProfiles.set(client, profile);
        this.accountProfileRead.next(client);
      }),
    );
  }

  /** The name and picture `client`'s account shows in `room`. */
  ownProfileFor(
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
