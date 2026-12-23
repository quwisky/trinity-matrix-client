import type { RoomWidget } from './widget.model';

/** How a member can reach the conference a room's Jitsi widget declares. */
export type JitsiJoin =
  | {
      readonly kind: 'open';
      /** Built by Trinity from the validated host and conference id. */
      readonly url: string;
      readonly host: string;
      readonly audioOnly: boolean;
    }
  /** The conference wants a token from the homeserver that Trinity cannot supply. */
  | { readonly kind: 'sign-in-required' };

const JITSI_WIDGET_TYPES = new Set(['jitsi', 'm.jitsi']);
/** Element's `auth` value for a conference that takes a JWT made from an OpenID token. */
const OPENID_JWT_AUTH = 'openidtoken-jwt';
/** Element hosts every legacy widget that names no domain here, whatever the client's settings. */
const LEGACY_DOMAIN = 'meet.element.io';
const HOST_LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const BARE_HOST = new RegExp(
  `^${HOST_LABEL}(?:\\.${HOST_LABEL})*(?::[0-9]{1,5})?$`,
  'i',
);
const MAX_HOST_LENGTH = 253;
/**
 * Element generates `Jitsi` plus 24 letters, or unpadded base32 of the room id. Anything that
 * could add a path segment, a query or a fragment to the address is outside this set.
 */
const CONFERENCE_ID = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * The join target of a Jitsi widget, or null when the widget offers none Trinity will open.
 *
 * Whoever may add widgets to the room writes this content, so nothing in it is opened as
 * given: the address is built here from a bare hostname and a single path segment, and the
 * parsed result must still be HTTPS, without credentials, on exactly that host and path.
 */
export function resolveJitsiJoin(widget: RoomWidget): JitsiJoin | null {
  if (!JITSI_WIDGET_TYPES.has(widget.type.trim().toLowerCase())) {
    return null;
  }
  const auth = widget.data['auth'];
  if (auth === OPENID_JWT_AUTH) {
    return { kind: 'sign-in-required' };
  }
  if (auth !== undefined) {
    return null;
  }
  const domain = widget.data['domain'] ?? legacyDomain(widget);
  const conferenceId =
    widget.data['conferenceId'] ?? legacyConferenceId(widget);
  if (!isBareHost(domain) || !isConferenceId(conferenceId)) {
    return null;
  }
  const url = conferenceUrl(domain, conferenceId);
  if (!url) {
    return null;
  }
  const audioOnly = widget.data['isAudioOnly'] === true;
  if (audioOnly) {
    // Jitsi Meet reads config overrides from the fragment; its allowed keys include this one
    // and not `startAudioOnly`.
    url.hash = 'config.startWithVideoMuted=true';
  }
  return { kind: 'open', url: url.href, host: url.host, audioOnly };
}

/** A widget from before `data.domain` existed has a conference on Element's own server. */
function legacyDomain(widget: RoomWidget): string | null {
  return 'domain' in widget.data ? null : LEGACY_DOMAIN;
}

/** A widget from before `data.conferenceId` existed names it in its URL's `confId`. */
function legacyConferenceId(widget: RoomWidget): string | null {
  if ('conferenceId' in widget.data) {
    return null;
  }
  try {
    return new URL(widget.rawUrl).searchParams.get('confId');
  } catch {
    return null;
  }
}

function isBareHost(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= MAX_HOST_LENGTH &&
    BARE_HOST.test(value)
  );
}

function isConferenceId(value: unknown): value is string {
  return typeof value === 'string' && CONFERENCE_ID.test(value);
}

/** Null when the parser read the two parts as anything other than that host and that path. */
function conferenceUrl(host: string, conferenceId: string): URL | null {
  let url: URL;
  try {
    url = new URL(`https://${host}/${encodeURIComponent(conferenceId)}`);
  } catch {
    return null;
  }
  const isExactlyTheConference =
    url.protocol === 'https:' &&
    url.username === '' &&
    url.password === '' &&
    url.host === host.toLowerCase() &&
    url.pathname === `/${conferenceId}` &&
    url.search === '' &&
    url.hash === '';
  return isExactlyTheConference ? url : null;
}
