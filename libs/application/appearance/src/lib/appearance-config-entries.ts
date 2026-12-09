import { inject, type EnvironmentProviders } from '@angular/core';
import {
  CODE_LINE_PRESENTATION_PREFERENCE,
  CODE_SIZE_PREFERENCE,
  MESSAGE_WIDTH_PREFERENCE,
  TIMELINE_AVATAR_PRESENCE_PREFERENCE,
  TimelineAvatarPresencePreference,
  TimelineMessageWidthPreference,
} from '@trinity/data-access/timeline';
import {
  choiceSetting,
  flagSetting,
  provideConfigEntries,
  type ConfigEntry,
} from '@trinity/platform-native';
import type { PreferenceDescriptor } from '@trinity/runtime/preferences';
import {
  AppearancePreferences,
  type AppearanceAxis,
} from './appearance-preferences';
import {
  DENSITY_PREFERENCE,
  MODE_PREFERENCE,
  ROOM_LIST_PREFERENCE,
  TEXT_SIZE_PREFERENCE,
  THEME_PREFERENCE,
  THEME_RENAMES,
  TRUE_BLACK_PREFERENCE,
} from './design-system-appearance-preferences';

/**
 * Register the portable Appearance preferences, all descriptor-backed. The config document is
 * not translated, so each entry carries its own English description rather than a key.
 */
export function provideAppearanceConfigEntries(): EnvironmentProviders {
  return provideConfigEntries(() => {
    const appearance = inject(AppearancePreferences);
    const avatarPresence = inject(TimelineAvatarPresencePreference);
    const messageWidth = inject(TimelineMessageWidthPreference);
    const { editor: avatarPresenceEditor } =
      TIMELINE_AVATAR_PRESENCE_PREFERENCE;
    if (avatarPresenceEditor.kind !== 'toggle') {
      throw new Error(
        `Appearance config entry ${TIMELINE_AVATAR_PRESENCE_PREFERENCE.id} is not a toggle preference`,
      );
    }
    return [
      appearanceEntry(
        'appearance.mode',
        MODE_PREFERENCE,
        appearance.axes.mode,
        {
          description:
            'Follow the system color scheme or choose light or dark.',
          noun: 'a supported mode',
        },
      ),
      appearanceEntry(
        'appearance.theme',
        THEME_PREFERENCE,
        appearance.axes.theme,
        {
          description:
            'Choose the visual token set independently from light or dark mode.',
          noun: 'a supported theme',
        },
        THEME_RENAMES,
      ),
      appearanceEntry(
        'appearance.textSize',
        TEXT_SIZE_PREFERENCE,
        appearance.axes.textSize,
        {
          description:
            'Scale application text relative to the browser or device default.',
          noun: 'a supported text size',
        },
      ),
      appearanceEntry(
        'appearance.density',
        DENSITY_PREFERENCE,
        appearance.axes.density,
        {
          description:
            'Choose comfortable, compact or spacious application spacing.',
          noun: 'a supported conversation density',
        },
      ),
      appearanceEntry(
        'appearance.roomList',
        ROOM_LIST_PREFERENCE,
        appearance.axes.roomList,
        {
          description:
            "Rich rows show each room's last message; compact rows fit more rooms.",
          noun: 'a supported room list',
        },
      ),
      appearanceEntry(
        'appearance.codeSize',
        CODE_SIZE_PREFERENCE,
        appearance.axes.codeSize,
        {
          description:
            'Scale code inside rendered messages independently from the application text size.',
          noun: 'a supported code size',
        },
      ),
      appearanceEntry(
        'appearance.codeLinePresentation',
        CODE_LINE_PRESENTATION_PREFERENCE,
        appearance.axes.codeLinePresentation,
        {
          description:
            'Choose when rendered code blocks show a line-number gutter.',
          noun: 'a supported code line numbers',
        },
      ),
      {
        path: 'appearance.trueBlack',
        key: TRUE_BLACK_PREFERENCE.persistence.key,
        description: 'Pure black in dark mode saves battery on OLED screens.',
        read: appearance.axes.trueBlack.value,
        reset: () =>
          appearance.axes.trueBlack.set(TRUE_BLACK_PREFERENCE.defaultValue),
        ...flagSetting((on) => appearance.axes.trueBlack.set(on)),
      },
      {
        path: 'timeline.avatarPresence',
        key: TIMELINE_AVATAR_PRESENCE_PREFERENCE.persistence.key,
        description:
          'Show whether the sender is online or away on their avatar in the timeline.',
        read: avatarPresence.enabled,
        reset: () =>
          avatarPresence.set(TIMELINE_AVATAR_PRESENCE_PREFERENCE.defaultValue),
        ...flagSetting((on) => avatarPresence.set(on)),
      },
      appearanceEntry(
        'timeline.messageWidth',
        MESSAGE_WIDTH_PREFERENCE,
        {
          value: messageWidth.value,
          set: (value) => messageWidth.set(value),
        },
        {
          description:
            'Let message text, code and tables use more of a wide window.',
          noun: 'a supported message width',
        },
      ),
    ];
  });
}

function appearanceEntry<T extends string>(
  path: string,
  descriptor: PreferenceDescriptor<T>,
  axis: Pick<AppearanceAxis<T>, 'value' | 'set'>,
  text: { readonly description: string; readonly noun: string },
  renames: Readonly<Record<string, string>> = {},
): ConfigEntry {
  if (descriptor.export !== 'portable' || descriptor.editor.kind !== 'select') {
    throw new Error(
      `Appearance config entry ${descriptor.id} is not a portable select preference`,
    );
  }
  const choices = descriptor.editor.options.map(({ value }) => value);
  const accepts = (value: string): value is T =>
    descriptor.validate(value).kind === 'accepted';
  const choice = choiceSetting({
    isValid: accepts,
    options: choices,
    noun: text.noun,
    set: axis.set,
  });
  return {
    path,
    key: descriptor.persistence.key,
    description: text.description,
    read: axis.value,
    reset: () => axis.set(descriptor.defaultValue),
    ...choice,
    validate: (value) =>
      choice.validate(
        typeof value === 'string' && Object.hasOwn(renames, value)
          ? renames[value]
          : value,
      ),
  };
}
