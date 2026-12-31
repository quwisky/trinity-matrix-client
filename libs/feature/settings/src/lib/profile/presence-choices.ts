import { type PresenceState } from '@trinity/util/matrix';

export interface PresenceChoice {
  readonly state: PresenceState;
  readonly labelKey: string;
  readonly descriptionKey: string;
  /** The message shown when switching to this state failed. */
  readonly failedKey: string;
  /** Draws the state's dot, in the colours the avatar dot uses. */
  readonly dotClass: string;
}

/** The presence states a user can set for themselves (Matrix has no "invisible"). */
export const PRESENCE_CHOICES: readonly PresenceChoice[] = [
  {
    state: 'online',
    labelKey: 'settings.presence.state.online',
    descriptionKey: 'settings.presence.stateDescription.online',
    failedKey: 'settings.presence.switchFailed.online',
    dotClass: 'bg-success',
  },
  {
    state: 'unavailable',
    labelKey: 'settings.presence.state.unavailable',
    descriptionKey: 'settings.presence.stateDescription.unavailable',
    failedKey: 'settings.presence.switchFailed.unavailable',
    dotClass: 'bg-warning',
  },
  {
    state: 'offline',
    labelKey: 'settings.presence.state.offline',
    descriptionKey: 'settings.presence.stateDescription.offline',
    failedKey: 'settings.presence.switchFailed.offline',
    dotClass: 'border-2 border-solid border-muted-foreground',
  },
];

/** Longest status message we send — the same 60 the composer/room prompts cap at. */
export const MAX_STATUS_LENGTH = 60;
