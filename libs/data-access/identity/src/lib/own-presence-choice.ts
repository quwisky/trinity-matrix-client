import type { PresenceState } from '@trinity/util/matrix';

/**
 * Global account data holding the status a user chose, shared by all their devices. The name
 * and shape are MSC4532's unstable `m.presence.persistent`, so the event can become
 * cross-client if the proposal lands.
 */
export const OWN_PRESENCE_CHOICE_EVENT =
  'org.continuwuity.presence_v2.msc4532.presence.persistent';

const IDLE_OVERRIDE = 'org.continuwuity.presence_v2.msc4532.idle';

export interface OwnPresenceChoice {
  readonly presence: PresenceState;
  readonly statusMessage: string;
}

/** Reads untrusted event content; anything unrecognised is online with no message. */
export function parseOwnPresenceChoice(content: unknown): OwnPresenceChoice {
  const { state_override: override, status } = (
    content && typeof content === 'object' ? content : {}
  ) as Record<string, unknown>;
  const message =
    status && typeof status === 'object'
      ? (status as Record<string, unknown>)['msg']
      : undefined;
  return {
    presence:
      override === IDLE_OVERRIDE
        ? 'unavailable'
        : override === 'offline'
          ? 'offline'
          : 'online',
    statusMessage: typeof message === 'string' ? message.trim() : '',
  };
}

export function ownPresenceChoiceContent(
  choice: OwnPresenceChoice,
): Record<string, unknown> {
  return {
    ...(choice.presence === 'unavailable'
      ? { state_override: IDLE_OVERRIDE }
      : choice.presence === 'offline'
        ? { state_override: 'offline' }
        : {}),
    status: { msg: choice.statusMessage.trim() },
  };
}
