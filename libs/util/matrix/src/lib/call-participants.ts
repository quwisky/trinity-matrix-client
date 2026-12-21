const CALL_MEMBER_TYPE = 'org.matrix.msc3401.call.member';
// The name the embedded Element Call reads; a member under the older unstable name is invisible to it.
const RTC_MEMBER_TYPE = 'm.rtc.member';
const CALL_APPLICATION = 'm.call';
const CALL_SLOT = `${CALL_APPLICATION}#ROOM`;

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
  if (
    !Array.isArray(published) ||
    !published.every(
      (transport: unknown) =>
        isRecord(transport) && typeof transport['type'] === 'string',
    )
  ) {
    return null;
  }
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
    const content: unknown = event.content;
    if (typeof content !== 'object' || content === null) continue;
    const fields = content as Record<string, unknown>;
    if (Object.keys(fields).length === 0) continue;
    const memberships = fields['memberships'];
    if (Array.isArray(memberships)) {
      count += memberships.length;
      continue;
    }
    if (
      typeof fields['device_id'] === 'string' &&
      stickyDevices.has(`${event.sender} ${fields['device_id']}`)
    ) {
      continue;
    }
    const expiresTs =
      typeof fields['expires_ts'] === 'number'
        ? fields['expires_ts']
        : typeof fields['expires'] === 'number'
          ? event.origin_server_ts + fields['expires']
          : undefined;
    if (expiresTs !== undefined && expiresTs < nowMs) continue;
    count++;
    if (expiresTs !== undefined) {
      nextExpiryMs =
        nextExpiryMs === null ? expiresTs : Math.min(nextExpiryMs, expiresTs);
    }
  }
  return { count, nextExpiryMs };
}
