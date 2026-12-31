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

/** What the signed-in user's profile says about their time zone. */
export interface OwnTimeZone {
  /** The shared IANA zone, or null when none is readable. */
  readonly timeZone: string | null;
  /** A time zone field exists but holds no zone this runtime knows; it is still public. */
  readonly hasUnreadableValue: boolean;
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
          this.buildProfile(userId, info.displayname, info.avatar_url || null),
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
          this.buildSummary(userId, info.displayname, info.avatar_url || null),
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
   * Whether the homeserver lets the signed-in user change the time zone field that
   * {@link shareTimeZone} writes. True unless the server says otherwise.
   */
  canChangeTimeZone(): Observable<boolean> {
    // shortcut: a zone held under the other, still deletable name is reported as unchangeable
    // although removing it would work; offer a remove-only state if a server is seen doing this.
    return defer(() =>
      timeZoneFields(this.active('lookup-time-zone').client),
    ).pipe(
      map(({ written, canChange }) => canChange(written)),
      recoverIdentityOperation('lookup-time-zone'),
    );
  }

  /**
   * The IANA time zone a user shares on their profile, or null when they share none, the
   * value is not a time zone, or the homeserver has no profile fields (no request is sent).
   */
  lookupTimeZone(userId: string): Observable<string | null> {
    return this.readTimeZone(() => userId).pipe(map((own) => own.timeZone));
  }

  /** The signed-in user's shared time zone, telling "none" apart from "one we cannot read". */
  lookupOwnTimeZone(): Observable<OwnTimeZone> {
    return this.readTimeZone((accountId) => accountId);
  }

  /**
   * Publish `timeZone` on the signed-in user's profile, where anyone can read it. The other
   * field name is then removed, so an older value under it does not stay public.
   *
   * Resolves with what the profile shows afterwards. A name the server forbids changing is
   * left alone and can keep another value public, so callers compare instead of assuming.
   */
  shareTimeZone(timeZone: string): Observable<OwnTimeZone> {
    return defer(() => {
      const { accountId, client } = this.active('set-time-zone');
      const zone = validTimeZone(timeZone);
      if (zone === null) {
        throw new RangeError('Not an IANA time zone.');
      }
      return timeZoneFields(client).pipe(
        switchMap(({ written, other, canChange }) =>
          from(client.setExtendedProfileProperty(written, zone)).pipe(
            switchMap(() =>
              canChange(other) ? deleteProfileField(client, other) : of(void 0),
            ),
            switchMap(() =>
              timeZoneAfterWrite(
                client,
                accountId,
                zone,
                [other].filter(isForbidden(canChange)),
              ),
            ),
          ),
        ),
      );
    }).pipe(recoverIdentityOperation('set-time-zone'));
  }

  /**
   * Remove the time zone from the signed-in user's profile. Both field names go, so a value
   * written before the homeserver adopted the stable name does not stay public.
   *
   * Resolves with what the profile shows afterwards, as {@link shareTimeZone} does: a name
   * the server forbids changing cannot be deleted either.
   */
  stopSharingTimeZone(): Observable<OwnTimeZone> {
    return defer(() => {
      const { accountId, client } = this.active('set-time-zone');
      return profileFieldGate(client).pipe(
        switchMap((canChange) => {
          const names = [STABLE_TIME_ZONE_FIELD, UNSTABLE_TIME_ZONE_FIELD];
          const fields = names.filter(canChange);
          const deleted = fields.length
            ? forkJoin(fields.map((field) => deleteProfileField(client, field)))
            : of([]);
          return deleted.pipe(
            switchMap(() =>
              timeZoneAfterWrite(
                client,
                accountId,
                null,
                names.filter(isForbidden(canChange)),
              ),
            ),
          );
        }),
      );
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

  removeAvatar(): Observable<void> {
    return defer(() => {
      const context = this.active('set-avatar');
      return from(context.client.setAvatarUrl('')).pipe(
        tap(() => this.patch(context.accountId, { avatarMxc: null })),
        map(() => void 0),
      );
    }).pipe(recoverIdentityOperation('set-avatar'));
  }

  private readTimeZone(
    userIdFor: (accountId: string) => string,
  ): Observable<OwnTimeZone> {
    return defer(() => {
      const { accountId, client } = this.active('lookup-time-zone');
      return readProfileTimeZone(client, userIdFor(accountId));
    }).pipe(recoverIdentityOperation('lookup-time-zone'));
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

function sharedTimeZone(fields: Record<string, unknown>): OwnTimeZone {
  const timeZone =
    validTimeZone(fields[STABLE_TIME_ZONE_FIELD]) ??
    validTimeZone(fields[UNSTABLE_TIME_ZONE_FIELD]);
  const hasField =
    STABLE_TIME_ZONE_FIELD in fields || UNSTABLE_TIME_ZONE_FIELD in fields;
  return { timeZone, hasUnreadableValue: hasField && timeZone === null };
}

/** Deleting a field that was never set is not a failure. */
function deleteProfileField(
  client: ActiveIdentityMatrix['client'],
  field: string,
): Observable<void> {
  return from(client.deleteExtendedProfileProperty(field)).pipe(
    catchError((err) =>
      isNotFound(err) ? of(undefined) : throwError(() => err),
    ),
  );
}

function readProfileTimeZone(
  client: ActiveIdentityMatrix['client'],
  userId: string,
): Observable<OwnTimeZone> {
  return readProfileFields(client, userId).pipe(map(sharedTimeZone));
}

function readProfileFields(
  client: ActiveIdentityMatrix['client'],
  userId: string,
): Observable<Record<string, unknown>> {
  return from(client.doesServerSupportExtendedProfiles()).pipe(
    switchMap((isSupported) =>
      isSupported ? from(client.getExtendedProfile(userId)) : of({}),
    ),
    catchError((err) => (isNotFound(err) ? of({}) : throwError(() => err))),
  );
}

/**
 * What the profile shows once `requested` was written (null removes the zone). When every
 * name could be changed the writes are the truth, so a failed re-read falls back to
 * `requested`. A `forbidden` name was left alone: a value it still holds that differs from
 * `requested` is reported in its place, and a failed re-read is an error, because what is
 * public is then unknown.
 */
function timeZoneAfterWrite(
  client: ActiveIdentityMatrix['client'],
  userId: string,
  requested: string | null,
  forbidden: readonly string[],
): Observable<OwnTimeZone> {
  if (forbidden.length === 0) {
    return readProfileTimeZone(client, userId).pipe(
      catchError(() => of({ timeZone: requested, hasUnreadableValue: false })),
    );
  }
  return readProfileFields(client, userId).pipe(
    map((fields) => {
      const kept = forbidden.find(
        (field) =>
          field in fields && validTimeZone(fields[field]) !== requested,
      );
      return sharedTimeZone(kept ? { [kept]: fields[kept] } : fields);
    }),
  );
}

function isForbidden(
  canChange: (field: string) => boolean,
): (field: string) => boolean {
  return (field) => !canChange(field);
}

/** The name a time zone is written under on this homeserver, the other one, and the server's rule. */
function timeZoneFields(client: ActiveIdentityMatrix['client']): Observable<{
  readonly written: string;
  readonly other: string;
  readonly canChange: (field: string) => boolean;
}> {
  return forkJoin([
    // `m.tz` entered the spec in Matrix 1.16; an older server only knows MSC4175's name.
    from(client.isVersionSupported('v1.16')),
    profileFieldGate(client),
  ]).pipe(
    map(([isStable, canChange]) => ({
      written: isStable ? STABLE_TIME_ZONE_FIELD : UNSTABLE_TIME_ZONE_FIELD,
      other: isStable ? UNSTABLE_TIME_ZONE_FIELD : STABLE_TIME_ZONE_FIELD,
      canChange,
    })),
  );
}

/**
 * Reads the `m.profile_fields` capability (Matrix 1.16; `uk.tcpip.msc4133.profile_fields`
 * before it) into "may this field be changed?". The spec treats a missing capability as
 * permission, and so does a failed or malformed read: Save then reports the server's own
 * refusal.
 */
function profileFieldGate(
  client: ActiveIdentityMatrix['client'],
): Observable<(field: string) => boolean> {
  return defer(() => from(client.getCapabilities())).pipe(
    map((capabilities: Record<string, unknown> | undefined) =>
      profileFieldRule(
        [
          capabilities?.['m.profile_fields'],
          capabilities?.['uk.tcpip.msc4133.profile_fields'],
        ].find(isRecord),
      ),
    ),
    catchError(() => of(() => true)),
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function profileFieldRule(
  capability: Record<string, unknown> | undefined,
): (field: string) => boolean {
  if (!capability) {
    return () => true;
  }
  const { enabled, allowed, disallowed } = capability;
  if (enabled === false) {
    return () => false;
  }
  // `disallowed` has no meaning when `allowed` is present.
  if (Array.isArray(allowed)) {
    return (field) => allowed.includes(field);
  }
  if (Array.isArray(disallowed)) {
    return (field) => !disallowed.includes(field);
  }
  return () => true;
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
