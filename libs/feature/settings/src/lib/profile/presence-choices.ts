import { type PresenceState } from '@trinity/util/matrix';
import { type Choice } from '../shared/choice-sheet/choice-sheet.component';
import { type SettingsTranslate } from '../shared/settings-translator';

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

export function availabilityChoices(
  text: SettingsTranslate,
): readonly Choice<PresenceState>[] {
  return PRESENCE_CHOICES.map(
    ({ state, labelKey, descriptionKey, dotClass }) => ({
      value: state,
      label: text(labelKey),
      description: text(descriptionKey),
      dotClass,
      testId: `presence-${state}`,
    }),
  );
}

/** Longest status message we send — the same 60 the composer/room prompts cap at. */
export const MAX_STATUS_LENGTH = 60;
