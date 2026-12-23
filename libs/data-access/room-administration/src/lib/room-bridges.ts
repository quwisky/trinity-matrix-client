import {
  KnownMembership,
  type MatrixEvent,
  type RoomState,
} from 'matrix-js-sdk';
import { displayText, isValidUserId } from '@trinity/util/matrix';

/**
 * One bridge a room says it is connected to (MSC2346), for Room settings › Bridges.
 *
 * Everything here except `sender` and `botJoined` is a claim: any member allowed to send
 * state can write a bridge event, so a null field means the event did not say, and the
 * text fields are for plain-text display only.
 */
export interface RoomBridge {
  readonly stateKey: string;
  /** The protocol's display name, or its ID; e.g. "IRC". */
  readonly protocol: string | null;
  readonly network: string | null;
  /** The remote channel's display name, or its ID. */
  readonly channel: string | null;
  /** The remote channel's link; only ever an `http:` or `https:` URL without credentials. */
  readonly channelUrl: string | null;
  /** The host `channelUrl` leads to, in punycode, so a lookalike name cannot pass for another. */
  readonly channelHost: string | null;
  /** The user ID the event names as the bridge bot; null unless it has the shape of one. */
  readonly bot: string | null;
  /** Whether `bot` is a joined member of the room; false when no bot is named. */
  readonly botJoined: boolean;
  /** The user ID the event names as the one who asked for the bridge; null unless it has the shape of one. */
  readonly creator: string | null;
  /** Who sent the state event: the one fact here the homeserver vouches for. */
  readonly sender: string | null;
}

/** A room's bridges, cut to a number a hostile room cannot use to stall Room settings. */
export interface RoomBridges {
  readonly listed: readonly RoomBridge[];
  /** How many more bridges the room's state names beyond `listed`. */
  readonly unlistedCount: number;
}

/** The stable event type first: it wins when both describe one state key. */
const BRIDGE_EVENT_TYPES = ['m.bridge', 'uk.half-shot.bridge'] as const;

/** Far more than a real room has; any member allowed to send state can add thousands. */
const MAX_LISTED_BRIDGES = 50;
/** Longer than any real network or channel name; keeps a hostile event from filling the panel. */
const MAX_TEXT_LENGTH = 100;
/** The longest user ID the Matrix spec allows. */
const MAX_USER_ID_LENGTH = 255;
/** The longest URL browsers agree on; a longer one is not a link anyone can read. */
const MAX_URL_LENGTH = 2048;

/**
 * Project a room's current bridge state events into one {@link RoomBridge} per state key.
 * Total: malformed content yields null fields, never an exception.
 */
export function roomBridges(state: RoomState | undefined): RoomBridges {
  const listed = new Map<string, RoomBridge>();
  const unlisted = new Set<string>();
  for (const type of BRIDGE_EVENT_TYPES) {
    for (const event of state?.getStateEvents(type) ?? []) {
      const stateKey = event.getStateKey() ?? '';
      if (listed.has(stateKey) || unlisted.has(stateKey)) continue;
      // A bridge is removed by sending its event again with empty content. An emptied
      // `m.bridge` therefore leaves a legacy event with content standing: hiding a bridge
      // that may still relay the room is the worse mistake.
      if (isEmpty(event.getContent())) continue;
      if (listed.size < MAX_LISTED_BRIDGES) {
        listed.set(stateKey, bridgeOf(stateKey, event, state));
      } else {
        unlisted.add(stateKey);
      }
    }
  }
  return { listed: [...listed.values()], unlistedCount: unlisted.size };
}

function bridgeOf(
  stateKey: string,
  event: MatrixEvent,
  state: RoomState | undefined,
): RoomBridge {
  const content: Record<string, unknown> = event.getContent();
  const protocol = record(content['protocol']);
  const network = record(content['network']);
  const channel = record(content['channel']);
  const channelUrl = webUrl(channel?.['external_url']);
  const bot = userId(content['bridgebot']);
  return {
    stateKey,
    protocol: text(protocol?.['displayname']) ?? text(protocol?.['id']),
    network: text(network?.['displayname']),
    channel: text(channel?.['displayname']) ?? text(channel?.['id']),
    channelUrl: channelUrl?.href ?? null,
    channelHost: channelUrl?.host ?? null,
    bot,
    botJoined:
      bot !== null &&
      state?.getMember(bot)?.membership === KnownMembership.Join,
    creator: userId(content['creator']),
    sender: event.getSender() ?? null,
  };
}

function isEmpty(content: object): boolean {
  return Object.keys(content).length === 0;
}

/**
 * The value as an `http:` or `https:` URL, or null. Anything else (`javascript:`, `data:`, a
 * custom scheme, a relative path) must never become a link the reader can follow. Neither
 * must a URL with credentials: in `https://accounts.example.com@evil.tld/` the part before
 * the `@` is a user name, there only to make the real host look like a path.
 */
function webUrl(value: unknown): URL | null {
  if (typeof value !== 'string' || value.length > MAX_URL_LENGTH) return null;
  try {
    const url = new URL(value);
    const isWeb = url.protocol === 'http:' || url.protocol === 'https:';
    const hasCredentials = url.username !== '' || url.password !== '';
    return isWeb && !hasCredentials ? url : null;
  } catch {
    return null;
  }
}

/**
 * A claimed user ID, or null unless it has the shape of one and no invisible characters.
 * Without this an event could name `@admin:hs ✔ verified by server` as its creator, or hide
 * a bidi override inside an ID so that it reads as someone else's.
 */
function userId(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > MAX_USER_ID_LENGTH) {
    return null;
  }
  return displayText(value) === value && isValidUserId(value) ? value : null;
}

/** Displayable text cut to `MAX_TEXT_LENGTH` code points, or null. */
function text(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const shown = displayText(value);
  // By code point: a UTF-16 slice could cut a surrogate pair in half.
  return shown ? [...shown].slice(0, MAX_TEXT_LENGTH).join('') : null;
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : null;
}
