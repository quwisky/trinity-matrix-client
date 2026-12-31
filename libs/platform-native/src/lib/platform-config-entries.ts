import { inject, type EnvironmentProviders } from '@angular/core';
import {
  DEFAULT_DATE_FORMAT,
  DEFAULT_TIME_FORMAT,
  TRINITY_DATE_FORMATS,
  TRINITY_TIME_FORMATS,
  isDateFormat,
  isTimeFormat,
} from '@trinity/util/matrix';
import { provideConfigEntries, type ConfigEntry } from './config-entry';
import {
  boundedNumberSetting,
  choiceSetting,
  flagSetting,
} from './config-validation';
import {
  DEFAULT_RIGHT_PANEL_WIDTH,
  DEFAULT_SIDEBAR_WIDTH,
  RIGHT_PANEL_WIDTH_BOUNDS,
  SIDEBAR_WIDTH_BOUNDS,
  ShellLayoutService,
} from './shell-layout.service';
import { DateTimeFormatService } from './date-time-format.service';
import {
  DEFAULT_SWIPE_ACTION,
  MessageGestureSettingsService,
  TRINITY_SWIPE_ACTIONS,
  isSwipeAction,
} from './message-gesture-settings.service';
import {
  DEFAULT_DEFER_MEDIA_WHILE_SCROLLING,
  DEFAULT_FLING_PLACEHOLDERS,
  DEFAULT_RICH_TEXT_COMPOSER,
  DEFAULT_SERVER_ADMIN,
  DEFAULT_SLIDING_SYNC,
  FeatureFlagsService,
} from './feature-flags.service';
import { PrivacySettingsService } from './privacy-settings.service';
import { KeyboardShortcutsService } from './shortcuts/keyboard-shortcuts.service';
import { shortcutOverridesEntry } from './shortcuts/shortcut-overrides-config';
import {
  DEFAULT_SHOW_MEMBERSHIP,
  DEFAULT_SHOW_PROFILE,
  DEFAULT_SHOW_ROOM_CHANGES,
  SystemLineSettingsService,
} from './system-line-settings.service';

/** The offered ids of a catalogue, for the "expected …" half of a rejection. */
function idsOf(options: readonly { readonly id: string }[]): readonly string[] {
  return options.map((option) => option.id);
}

/**
 * The settings `platform-native` owns, for the config export.
 *
 * Every `read` is a signal getter and every `reset`/`write` a public setter, so the document
 * matches what is on screen and applying one moves the app immediately — see
 * {@link ConfigEntry}. Every `validate` is built from the guard the owning service already
 * uses on the way in from storage, so a pasted value is held to exactly that standard.
 */
export function providePlatformConfigEntries(): EnvironmentProviders {
  return provideConfigEntries(() => [
    ...shellEntries(inject(ShellLayoutService)),
    ...privacyEntries(inject(PrivacySettingsService)),
    ...timelineEntries(inject(SystemLineSettingsService)),
    ...formatEntries(inject(DateTimeFormatService)),
    ...gestureEntries(inject(MessageGestureSettingsService)),
    ...flagEntries(inject(FeatureFlagsService)),
    ...shortcutEntries(inject(KeyboardShortcutsService)),
  ]);
}

/** The rooms shell's draggable pane widths. */
function shellEntries(shell: ShellLayoutService): readonly ConfigEntry[] {
  return [
    {
      path: 'shell.sidebarWidth',
      key: 'trinity.shell.sidebar-width',
      description:
        'Width of the rail and room-list column, in pixels. Drag its edge in the app.',
      read: () => shell.sidebarWidth(),
      reset: () => shell.setSidebarWidth(DEFAULT_SIDEBAR_WIDTH),
      ...boundedNumberSetting({
        ...SIDEBAR_WIDTH_BOUNDS,
        noun: `a width between ${SIDEBAR_WIDTH_BOUNDS.min} and ${SIDEBAR_WIDTH_BOUNDS.max} pixels`,
        set: (value) => shell.setSidebarWidth(value),
      }),
    },
    {
      path: 'shell.rightPanelWidth',
      key: 'trinity.shell.right-panel-width',
      description:
        'Width of the right-hand panel — threads, pinned messages, search — in pixels.',
      read: () => shell.rightPanelWidth(),
      reset: () => shell.setRightPanelWidth(DEFAULT_RIGHT_PANEL_WIDTH),
      ...boundedNumberSetting({
        ...RIGHT_PANEL_WIDTH_BOUNDS,
        noun: `a width between ${RIGHT_PANEL_WIDTH_BOUNDS.min} and ${RIGHT_PANEL_WIDTH_BOUNDS.max} pixels`,
        set: (value) => shell.setRightPanelWidth(value),
      }),
    },
  ];
}

function privacyEntries(
  privacy: PrivacySettingsService,
): readonly ConfigEntry[] {
  return [
    {
      path: 'privacy.sendReadReceipts',
      key: 'trinity.privacy.send-read-receipts',
      description: 'Whether reading a message tells the room that you read it.',
      read: () => privacy.sendReadReceipts(),
      reset: () => privacy.resetSendReadReceipts(),
      ...flagSetting((on) => privacy.setSendReadReceipts(on)),
    },
    {
      path: 'privacy.linkPreviews',
      key: 'trinity.privacy.link-previews',
      description:
        'Whether links in messages are expanded into previews fetched by your homeserver.',
      read: () => privacy.linkPreviews(),
      reset: () => privacy.resetLinkPreviews(),
      ...flagSetting((on) => privacy.setLinkPreviews(on)),
    },
    {
      path: 'privacy.linkPreviewsInEncryptedRooms',
      key: 'trinity.privacy.link-previews-encrypted',
      description:
        'Whether link previews are fetched in encrypted rooms too, where asking for one tells your homeserver a link was sent.',
      read: () => privacy.linkPreviewsInEncrypted(),
      reset: () => privacy.resetLinkPreviewsInEncrypted(),
      ...flagSetting((on) => privacy.setLinkPreviewsInEncrypted(on)),
    },
    {
      path: 'privacy.saveCapturesToGallery',
      key: 'trinity.privacy.save-captures-to-gallery',
      description:
        'Whether photos and videos you take in Trinity Chat are also saved to the gallery on this device.',
      read: () => privacy.saveCapturesToGallery(),
      reset: () => privacy.resetSaveCapturesToGallery(),
      ...flagSetting((on) => privacy.setSaveCapturesToGallery(on)),
    },
    {
      path: 'privacy.keepPhotoMetadata',
      key: 'trinity.privacy.keep-photo-metadata',
      description:
        'Whether photos and videos you send in messages keep their location, camera and other metadata. Profile and room photos never do.',
      read: () => privacy.keepPhotoMetadata(),
      reset: () => privacy.resetKeepPhotoMetadata(),
      ...flagSetting((on) => privacy.setKeepPhotoMetadata(on)),
    },
  ];
}

function timelineEntries(
  lines: SystemLineSettingsService,
): readonly ConfigEntry[] {
  return [
    {
      path: 'timeline.showMembership',
      key: 'trinity.timeline.show-membership',
      description:
        'Whether joins, leaves, invites and kicks appear as lines in the timeline.',
      read: () => lines.showMembership(),
      reset: () => lines.setShowMembership(DEFAULT_SHOW_MEMBERSHIP),
      ...flagSetting((on) => lines.setShowMembership(on)),
    },
    {
      path: 'timeline.showProfile',
      key: 'trinity.timeline.show-profile',
      description:
        'Whether display-name and avatar changes appear as lines in the timeline.',
      read: () => lines.showProfile(),
      reset: () => lines.setShowProfile(DEFAULT_SHOW_PROFILE),
      ...flagSetting((on) => lines.setShowProfile(on)),
    },
    {
      path: 'timeline.showRoomChanges',
      key: 'trinity.timeline.show-room-changes',
      description:
        'Whether room name, topic and avatar changes appear as lines in the timeline.',
      read: () => lines.showRoomChanges(),
      reset: () => lines.setShowRoomChanges(DEFAULT_SHOW_ROOM_CHANGES),
      ...flagSetting((on) => lines.setShowRoomChanges(on)),
    },
  ];
}

function formatEntries(format: DateTimeFormatService): readonly ConfigEntry[] {
  return [
    {
      path: 'format.time',
      key: 'trinity.format.time',
      description: 'How times of day are written.',
      read: () => format.timeFormat(),
      reset: () => format.setTimeFormat(DEFAULT_TIME_FORMAT),
      ...choiceSetting({
        isValid: isTimeFormat,
        options: idsOf(TRINITY_TIME_FORMATS),
        noun: 'a clock format',
        set: (value) => format.setTimeFormat(value),
      }),
    },
    {
      path: 'format.date',
      key: 'trinity.format.date',
      description: 'How dates are written.',
      read: () => format.dateFormat(),
      reset: () => format.setDateFormat(DEFAULT_DATE_FORMAT),
      ...choiceSetting({
        isValid: isDateFormat,
        options: idsOf(TRINITY_DATE_FORMATS),
        noun: 'a date format',
        set: (value) => format.setDateFormat(value),
      }),
    },
  ];
}

/** A top-level `gestures` group: how the app reads a touch, not a `composer` or `theme` setting. */
function gestureEntries(
  gestures: MessageGestureSettingsService,
): readonly ConfigEntry[] {
  return [
    {
      path: 'gestures.messageSwipe',
      key: 'trinity.message-swipe',
      description:
        'Which way a message is dragged to edit or reply to it, or off.',
      read: () => gestures.messageSwipe(),
      reset: () => gestures.setMessageSwipe(DEFAULT_SWIPE_ACTION),
      ...choiceSetting({
        isValid: isSwipeAction,
        options: idsOf(TRINITY_SWIPE_ACTIONS),
        noun: 'a swipe direction',
        set: (value) => gestures.setMessageSwipe(value),
      }),
    },
  ];
}

function flagEntries(flags: FeatureFlagsService): readonly ConfigEntry[] {
  return [
    {
      path: 'flags.deferMediaWhileScrolling',
      key: 'trinity.flags.defer-media-while-scrolling',
      description:
        'Whether images in the timeline wait to load until fast scrolling slows down, which uses less memory.',
      read: () => flags.deferMediaWhileScrolling(),
      reset: () =>
        flags.setDeferMediaWhileScrolling(DEFAULT_DEFER_MEDIA_WHILE_SCROLLING),
      ...flagSetting((on) => flags.setDeferMediaWhileScrolling(on)),
    },
    {
      path: 'flags.flingPlaceholders',
      key: 'trinity.flags.fling-placeholders',
      description:
        'Whether messages that fly past in a fast scroll show as blank rows until scrolling slows down, which uses less memory.',
      read: () => flags.flingPlaceholders(),
      reset: () => flags.setFlingPlaceholders(DEFAULT_FLING_PLACEHOLDERS),
      ...flagSetting((on) => flags.setFlingPlaceholders(on)),
    },
    {
      path: 'flags.slidingSync',
      key: 'trinity.flags.sliding-sync',
      description:
        'Whether Trinity Chat syncs with sliding sync (MSC4186) on servers that support it, from the next start.',
      read: () => flags.slidingSync(),
      reset: () => flags.setSlidingSync(DEFAULT_SLIDING_SYNC),
      ...flagSetting((on) => flags.setSlidingSync(on)),
    },
    {
      path: 'flags.richTextComposer',
      key: 'trinity.flags.rich-text-composer',
      description:
        'Whether the composer shows formatting as you write instead of as Markdown.',
      read: () => flags.richTextComposer(),
      reset: () => flags.setRichTextComposer(DEFAULT_RICH_TEXT_COMPOSER),
      ...flagSetting((on) => flags.setRichTextComposer(on)),
    },
    {
      path: 'flags.serverAdmin',
      key: 'trinity.flags.server-admin',
      description:
        'Whether Settings offers server administration for accounts that are admins on their homeserver.',
      read: () => flags.serverAdmin(),
      reset: () => flags.setServerAdmin(DEFAULT_SERVER_ADMIN),
      ...flagSetting((on) => flags.setServerAdmin(on)),
    },
  ];
}

/**
 * The shortcut overrides, whose read, checks and write live beside the service that owns
 * them. The only setting here whose value is a map the user writes freely.
 */
function shortcutEntries(
  shortcuts: KeyboardShortcutsService,
): readonly ConfigEntry[] {
  return [shortcutOverridesEntry(shortcuts)];
}
