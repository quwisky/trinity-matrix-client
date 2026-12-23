import {
  KnownMembership,
  type MatrixEvent,
  type RoomState,
} from 'matrix-js-sdk';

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
  /** The remote channel's link; only ever an `http:` or `https:` URL. */
  readonly channelUrl: string | null;
  /** The user ID the event names as the bridge bot. */
  readonly bot: string | null;
  /** Whether `bot` is a joined member of the room; false when no bot is named. */
  readonly botJoined: boolean;
  /** The user ID the event names as the one who asked for the bridge. */
  readonly creator: string | null;
  /** Who sent the state event: the one fact here the homeserver vouches for. */
  readonly sender: string | null;
}

/** The stable event type first: it wins when both describe one state key. */
const BRIDGE_EVENT_TYPES = ['m.bridge', 'uk.half-shot.bridge'] as const;

/** Longer than any real network or channel name; keeps a hostile event from filling the panel. */
const MAX_TEXT_LENGTH = 100;
/** The longest user ID the Matrix spec allows. */
const MAX_USER_ID_LENGTH = 255;

/**
 * Project a room's current bridge state events into one {@link RoomBridge} per state key.
 * Total: malformed content yields null fields, never an exception.
 */
export function roomBridges(
  state: RoomState | undefined,
): readonly RoomBridge[] {
  const bridges = new Map<string, RoomBridge>();
  for (const type of BRIDGE_EVENT_TYPES) {
    for (const event of state?.getStateEvents(type) ?? []) {
      const stateKey = event.getStateKey() ?? '';
      // A bridge is removed by sending its event again with empty content.
      if (bridges.has(stateKey) || isEmpty(event.getContent())) continue;
      bridges.set(stateKey, bridgeOf(stateKey, event, state));
    }
  }
  return [...bridges.values()];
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
  const bot = text(content['bridgebot'], MAX_USER_ID_LENGTH);
  return {
    stateKey,
    protocol: text(protocol?.['displayname']) ?? text(protocol?.['id']),
    network: text(network?.['displayname']),
    channel: text(channel?.['displayname']) ?? text(channel?.['id']),
    channelUrl: webUrl(channel?.['external_url']),
    bot,
    botJoined:
      bot !== null &&
      state?.getMember(bot)?.membership === KnownMembership.Join,
    creator: text(content['creator'], MAX_USER_ID_LENGTH),
    sender: event.getSender() ?? null,
  };
}

function isEmpty(content: object): boolean {
  return Object.keys(content).length === 0;
}

/**
 * The value as a normalised `http:` or `https:` URL, or null. Anything else (`javascript:`,
 * `data:`, a custom scheme, a relative path) must never become a link the reader can follow.
 */
function webUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:'
      ? url.href
      : null;
  } catch {
    return null;
  }
}

/** A non-blank string cut to `maxLength`, or null. */
function text(value: unknown, maxLength = MAX_TEXT_LENGTH): string | null {
  return typeof value === 'string' && value.trim()
    ? value.trim().slice(0, maxLength)
    : null;
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : null;
}
