import type { MatrixEvent, Room } from 'matrix-js-sdk';
import { liveRoomState } from './room-state';

const CALL_MEMBER_TYPE = 'org.matrix.msc3401.call.member';
// The name the embedded Element Call reads; a member under the older unstable name is invisible to it.
const RTC_MEMBER_TYPE = 'm.rtc.member';
const CALL_APPLICATION = 'm.call';
const CALL_SLOT = `${CALL_APPLICATION}#ROOM`;
/** matrix-js-sdk's `DEFAULT_EXPIRE_DURATION`. */
const DEFAULT_MEMBERSHIP_LIFETIME_MS = 4 * 60 * 60 * 1000;

/** The fields of a membership event that decide whether a call member is live. */
export interface CallMemberEvent {
  type: string;
  origin_server_ts: number;
  content: Record<string, unknown>;
  sender?: string;
  state_key?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isTransportList(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.every(
      (transport: unknown) =>
        isRecord(transport) && typeof transport['type'] === 'string',
    )
  );
}

/**
 * The device of a joined sticky membership of the room's call, else `null`. Follows
 * matrix-js-sdk's `checkRtcMembershipData`, which a left membership (`member.membership:
 * 'leave'`, or nothing but the slot and sticky key) fails too.
 */
function rtcMemberDevice(event: CallMemberEvent): string | null {
  const content: unknown = event.content;
  if (!isRecord(content)) return null;
  const { member, application, transports } = content;
  if (!isRecord(member) || !isRecord(application) || !isRecord(transports)) {
    return null;
  }
  if (
    application['type'] !== CALL_APPLICATION ||
    content['slot_id'] !== CALL_SLOT
  ) {
    return null;
  }
  // The SDK files an event without this key as unkeyed, where a leave never replaces it.
  if (typeof content['msc4354_sticky_key'] !== 'string') return null;
  if (event.sender === undefined || member['user_id'] !== event.sender) {
    return null;
  }
  if (member['membership'] !== undefined && member['membership'] !== 'join') {
    return null;
  }
  const { published, can_subscribe: canSubscribe } = transports;
  if (!isTransportList(published)) return null;
  if (
    !Array.isArray(canSubscribe) ||
    !canSubscribe.every((transport: unknown) => typeof transport === 'string')
  ) {
    return null;
  }
  return typeof member['id'] === 'string' &&
    typeof member['device_id'] === 'string'
    ? member['device_id']
    : null;
}

/**
 * The device and expiry of a joined `call.member` state event of the room's call, else `null`.
 * Follows matrix-js-sdk's `checkSessionsMembershipData` and `getAbsoluteExpiry`. The formats of
 * older clients (`m.calls` and `memberships` lists) fail it: a room's state keeps them for ever.
 */
function stateMember(
  event: CallMemberEvent,
): { deviceId: string; expiresTs: number } | null {
  const content: unknown = event.content;
  if (!isRecord(content)) return null;
  const {
    application,
    call_id: callId,
    device_id: deviceId,
    focus_active: focus,
    foci_preferred: preferredFoci,
    scope,
    created_ts: createdTs = event.origin_server_ts,
    expires,
  } = content;
  // State events name the room's call with an empty id.
  if (
    application !== CALL_APPLICATION ||
    (callId !== '' && callId !== 'ROOM')
  ) {
    return null;
  }
  if (!isRecord(focus) || typeof focus['type'] !== 'string') return null;
  if (preferredFoci !== undefined && !isTransportList(preferredFoci)) {
    return null;
  }
  if (scope !== undefined && typeof scope !== 'string') return null;
  if (typeof deviceId !== 'string' || typeof createdTs !== 'number') {
    return null;
  }
  const lifetimeMs =
    typeof expires === 'number' ? expires : DEFAULT_MEMBERSHIP_LIFETIME_MS;
  return { deviceId, expiresTs: createdTs + lifetimeMs };
}

/**
 * The room's call membership events, `call.member` state and sticky, without those of people who
 * left the room or were banned from it. The SDK requires a joined sender; here every other one is
 * kept. Only a joined person can send a call membership, so a sender held as invited, or not
 * loaded, is one whose join has not reached this device.
 */
export function roomCallMemberEvents(room: Room): MatrixEvent[] {
  return [
    ...(liveRoomState(room)?.getStateEvents(CALL_MEMBER_TYPE) ?? []),
    ...room._unstable_getStickyEvents(),
  ].filter((event) => {
    const sender = event.getSender();
    const membership = sender && room.getMember(sender)?.membership;
    return membership !== 'leave' && membership !== 'ban';
  });
}

/**
 * Live participants of a call and the earliest expiry, from its `call.member` state events
 * and its sticky `rtc.member` events. Sticky members carry no expiry: the SDK drops an
 * expired one from the room's sticky events.
 */
export function callParticipants(
  memberEvents: readonly CallMemberEvent[],
  nowMs: number,
): { count: number; nextExpiryMs: number | null } {
  const stickyKeys = new Set<unknown>();
  const stickyDevices = new Set<string>();
  for (const event of memberEvents) {
    if (event.type !== RTC_MEMBER_TYPE) continue;
    const content: unknown = event.content;
    if (isRecord(content)) stickyKeys.add(content['msc4354_sticky_key']);
    const device = rtcMemberDevice(event);
    if (device !== null) stickyDevices.add(`${event.sender} ${device}`);
  }
  let count = stickyDevices.size;
  let nextExpiryMs: number | null = null;
  for (const event of memberEvents) {
    if (event.type !== CALL_MEMBER_TYPE) continue;
    // As the SDK's `collectMembersEvents`: a sticky event replaces the state event of its key.
    if (event.state_key !== undefined && stickyKeys.has(event.state_key)) {
      continue;
    }
    const member = stateMember(event);
    if (member === null || member.expiresTs < nowMs) continue;
    if (stickyDevices.has(`${event.sender} ${member.deviceId}`)) continue;
    count++;
    nextExpiryMs = Math.min(nextExpiryMs ?? Infinity, member.expiresTs);
  }
  return { count, nextExpiryMs };
}
