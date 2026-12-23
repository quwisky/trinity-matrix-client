import { Injectable, computed, inject, signal } from '@angular/core';
import {
  Observable,
  catchError,
  defer,
  forkJoin,
  from,
  map,
  of,
  switchMap,
  tap,
  throwError,
} from 'rxjs';
import {
  IdentityMatrixPort,
  type ActiveIdentityMatrix,
} from '@trinity/data-access/matrix-client';
import { AvatarService } from '@trinity/data-access/media';
import {
  identityNotReady,
  recoverIdentityOperation,
  type IdentityOperation,
} from './identity-operation-error';

/** The signed-in user's profile. The avatar is the raw `mxc://`; the UI resolves it (authenticated). */
export interface IdentityProfile {
  readonly userId: string;
  readonly displayName: string;
  /** Raw `mxc://` avatar, or null when unset. */
  readonly avatarMxc: string | null;
}

/** Safe presentation data for any user; displayName always has an MXID fallback. */
export interface IdentitySummary {
  readonly userId: string;
  readonly displayName: string;
  readonly avatarMxc: string | null;
}

/**
 * Reads and updates the current user's Matrix profile (display name + avatar), wrapping the
 * SDK. Exposes the profile as a signal that edits patch optimistically.
 */
@Injectable({ providedIn: 'root' })
export class IdentityService {
  private readonly matrix = inject(IdentityMatrixPort);
  private readonly avatars = inject(AvatarService);

  private readonly _profile = signal<IdentityProfile | null>(null);
  readonly activeUserId = this.matrix.activeAccountId;
  /** Never expose one Account's profile after the Active Account has changed. */
  readonly profile = computed(() => {
    const profile = this._profile();
    return profile?.userId === this.activeUserId() ? profile : null;
  });

  /** Fetch the signed-in user's profile from the homeserver. */
  load(): Observable<IdentityProfile> {
    return defer(() => {
      const { accountId: userId, client } = this.active('load-own-profile');
      return from(client.getProfileInfo(userId)).pipe(
        map((info) =>
          this.buildProfile(userId, info.displayname, info.avatar_url ?? null),
        ),
        // A brand-new account has no profile yet (the homeserver 404s): treat it as empty.
        catchError((err) =>
          isNotFound(err)
            ? of(this.buildProfile(userId, undefined, null))
            : throwError(() => err),
        ),
        tap((profile) => {
          if (this.matrix.activeAccountId() === userId) {
            this._profile.set(profile);
          }
        }),
      );
    }).pipe(recoverIdentityOperation('load-own-profile'));
  }

  /**
   * Fetch any user's public profile from the homeserver (for a user info card). Unlike
   * {@link load} this is for an arbitrary user and does not touch the signed-in
   * {@link profile} signal. A user with no profile resolves to an empty one.
   */
  lookup(userId: string): Observable<IdentitySummary> {
    return defer(() => {
      const { client } = this.active('lookup-user');
      return from(client.getProfileInfo(userId)).pipe(
        map((info) =>
          this.buildSummary(userId, info.displayname, info.avatar_url ?? null),
        ),
        catchError((err) =>
          isNotFound(err)
            ? of(this.buildSummary(userId, undefined, null))
            : throwError(() => err),
        ),
      );
    }).pipe(recoverIdentityOperation('lookup-user'));
  }

  /** Whether the homeserver stores profile fields beyond the name and avatar. */
  supportsTimeZone(): Observable<boolean> {
    return defer(() =>
      from(
        this.active(
          'lookup-time-zone',
        ).client.doesServerSupportExtendedProfiles(),
      ),
    ).pipe(recoverIdentityOperation('lookup-time-zone'));
  }

  /**
   * The IANA time zone a user shares on their profile, or null when they share none, the
   * value is not a time zone, or the homeserver has no profile fields (no request is sent).
   */
  lookupTimeZone(userId: string): Observable<string | null> {
    return defer(() => {
      const { client } = this.active('lookup-time-zone');
      return from(client.doesServerSupportExtendedProfiles()).pipe(
        switchMap((isSupported) =>
          isSupported ? from(client.getExtendedProfile(userId)) : of({}),
        ),
        map(
          (fields: Record<string, unknown>) =>
            validTimeZone(fields[STABLE_TIME_ZONE_FIELD]) ??
            validTimeZone(fields[UNSTABLE_TIME_ZONE_FIELD]),
        ),
        catchError((err) =>
          isNotFound(err) ? of(null) : throwError(() => err),
        ),
      );
    }).pipe(recoverIdentityOperation('lookup-time-zone'));
  }

  /** Publish `timeZone` on the signed-in user's profile, where anyone can read it. */
  shareTimeZone(timeZone: string): Observable<void> {
    return defer(() => {
      const { client } = this.active('set-time-zone');
      const zone = validTimeZone(timeZone);
      if (zone === null) {
        throw new RangeError('Not an IANA time zone.');
      }
      // `m.tz` entered the spec in Matrix 1.16; an older server only knows MSC4175's name.
      return from(client.isVersionSupported('v1.16')).pipe(
        switchMap((isStable) =>
          client.setExtendedProfileProperty(
            isStable ? STABLE_TIME_ZONE_FIELD : UNSTABLE_TIME_ZONE_FIELD,
            zone,
          ),
        ),
      );
    }).pipe(recoverIdentityOperation('set-time-zone'));
  }

  /**
   * Remove the time zone from the signed-in user's profile. Both field names go, so a value
   * written before the homeserver adopted the stable name does not stay public.
   */
  stopSharingTimeZone(): Observable<void> {
    return defer(() => {
      const { client } = this.active('set-time-zone');
      const deleteField = (field: string) =>
        from(client.deleteExtendedProfileProperty(field)).pipe(
          catchError((err) =>
            isNotFound(err) ? of(undefined) : throwError(() => err),
          ),
        );
      return forkJoin([
        deleteField(STABLE_TIME_ZONE_FIELD),
        deleteField(UNSTABLE_TIME_ZONE_FIELD),
      ]).pipe(map(() => void 0));
    }).pipe(recoverIdentityOperation('set-time-zone'));
  }

  /** Set the display name (an empty name renders as the user id). */
  setDisplayName(name: string): Observable<void> {
    const trimmed = name.trim();
    return defer(() => {
      const context = this.active('set-display-name');
      return from(context.client.setDisplayName(trimmed)).pipe(
        tap(() => this.patch(context.accountId, { displayName: trimmed })),
        map(() => void 0),
      );
    }).pipe(recoverIdentityOperation('set-display-name'));
  }

  /** Upload a picked image to the media repo and set it as the avatar. */
  setAvatar(file: File): Observable<void> {
    return defer(() => {
      const context = this.active('set-avatar');
      return this.avatars.upload(file, context.accountId).pipe(
        switchMap((res) =>
          from(context.client.setAvatarUrl(res)).pipe(map(() => res)),
        ),
        tap((mxc) => this.patch(context.accountId, { avatarMxc: mxc })),
        map(() => void 0),
      );
    }).pipe(recoverIdentityOperation('set-avatar'));
  }

  private buildProfile(
    userId: string,
    displayname: string | undefined,
    avatarMxc: string | null,
  ): IdentityProfile {
    return {
      // Raw display name ('' when unset): callers render `displayName || userId`, and the
      // editor shows an empty field for a nameless user.
      userId,
      displayName: displayname ?? '',
      avatarMxc,
    };
  }

  private buildSummary(
    userId: string,
    displayName: string | undefined,
    avatarMxc: string | null,
  ): IdentitySummary {
    return {
      userId,
      displayName: displayName || userId,
      avatarMxc,
    };
  }

  private patch(accountId: string, partial: Partial<IdentityProfile>): void {
    const current = this._profile();
    if (
      current?.userId === accountId &&
      this.matrix.activeAccountId() === accountId
    ) {
      this._profile.set({ ...current, ...partial });
    }
  }

  private active(operation: IdentityOperation): ActiveIdentityMatrix {
    if (!this.matrix.isAvailable()) {
      throw identityNotReady(operation);
    }
    const context = this.matrix.active();
    if (!context.accountId) {
      throw identityNotReady(operation);
    }
    return context;
  }
}

/** Whether a getProfileInfo rejection means "no profile yet" (vs a real error). */
function isNotFound(err: unknown): boolean {
  const e = err as { httpStatus?: number; errcode?: string };
  return e?.httpStatus === 404 || e?.errcode === 'M_NOT_FOUND';
}

const STABLE_TIME_ZONE_FIELD = 'm.tz';
const UNSTABLE_TIME_ZONE_FIELD = 'us.cloke.msc4175.tz';

/** IANA names are ASCII words joined by `/`, `_`, `+` and `-`; the longest is under 40 characters. */
const TIME_ZONE_NAME = /^[A-Za-z][A-Za-z0-9_+\-/]{0,63}$/;

/**
 * A profile field is public and written by anyone, and the spec lets servers store it
 * unvalidated. Returns the runtime's own spelling of the zone, never the received string, or
 * null when the value is not a zone this runtime can format.
 */
function validTimeZone(value: unknown): string | null {
  if (typeof value !== 'string' || !TIME_ZONE_NAME.test(value)) {
    return null;
  }
  try {
    return new Intl.DateTimeFormat(undefined, {
      timeZone: value,
    }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}
