import type { BugReportConfig } from '@trinity/platform-native';
import type { Type } from '@angular/core';
import type { TrnIconName } from '@trinity/components/foundations';
import type { SettingsTranslate } from './shared/settings-translator';
import { AboutSectionComponent } from './about/about-section.component';
import { AccountSectionComponent } from './account/account-section.component';
import { AdvancedSettingsComponent } from './advanced/advanced-settings.component';
import { AppearanceSettingsComponent } from './appearance/appearance-settings.component';
import { DevicesSectionComponent } from './devices/devices-section.component';
import { ExperimentalSettingsComponent } from './experimental/experimental-settings.component';
import { GifsSectionComponent } from './gifs/gifs-section.component';
import { ImagePacksSectionComponent } from './image-packs/image-packs-section.component';
import { NotificationsSectionComponent } from './notifications/notifications-section.component';
import { PrivacySettingsComponent } from './privacy/privacy-settings.component';
import { ProfileSettingsComponent } from './profile/profile-settings.component';
import { SecuritySectionComponent } from './security/security-section.component';
import { ServerSectionComponent } from './server/server-section.component';
import { ShortcutsSectionComponent } from './shortcuts/shortcuts-section.component';

export type SettingsSectionGroup =
  | 'settings.sections.group.account'
  | 'settings.sections.group.preferences'
  | 'settings.sections.group.app'
  | 'settings.sections.group.developer';

/** A named group of one section, in page order; it is what search and the nav list. */
export interface SettingsSectionPart {
  readonly id: string;
  /** The key of the group title the part names. */
  readonly labelKey: string;
}

export interface SettingsSectionDefinition {
  readonly path: string;
  readonly labelKey: string;
  readonly icon: TrnIconName;
  readonly groupKey: SettingsSectionGroup;
  readonly component: Type<unknown>;
  /**
   * The groups the section renders, in order; none for a section whose whole page is one
   * untitled group. `settings-sections.parts.spec.ts` keeps it equal to what renders; a part
   * only sometimes shown (Window, on desktop) is declared anyway.
   */
  readonly parts: readonly SettingsSectionPart[];
  /** False on a page short enough to do without chips for its parts on a phone. */
  readonly chips?: false;
}

/** One search hit: a section, or one part of a section. */
export interface SettingsSearchResult {
  readonly section: SettingsSectionDefinition;
  readonly part?: SettingsSectionPart;
}

/** The one ordered registry consumed by both routed and modal settings shells. */
export const SETTINGS_SECTIONS: readonly SettingsSectionDefinition[] = [
  {
    path: 'profile',
    labelKey: 'settings.sections.label.profile',
    icon: 'user',
    groupKey: 'settings.sections.group.account',
    component: ProfileSettingsComponent,
    parts: [{ id: 'presence', labelKey: 'settings.presence.title' }],
  },
  {
    path: 'devices',
    labelKey: 'settings.sections.label.devices',
    icon: 'monitor-smartphone',
    groupKey: 'settings.sections.group.account',
    component: DevicesSectionComponent,
    // Each renders only while it has a device.
    parts: [
      { id: 'this-device', labelKey: 'settings.devices.thisDevice' },
      { id: 'check-devices', labelKey: 'settings.devices.checkTitle' },
      { id: 'other-devices', labelKey: 'settings.devices.otherTitle' },
    ],
    chips: false,
  },
  {
    path: 'account',
    labelKey: 'settings.sections.label.account',
    icon: 'key-round',
    groupKey: 'settings.sections.group.account',
    component: AccountSectionComponent,
    parts: [
      {
        id: 'change-password',
        labelKey: 'settings.account.password.change',
      },
      { id: 'email-addresses', labelKey: 'settings.account.emails.title' },
      { id: 'phone-numbers', labelKey: 'settings.account.phones.title' },
      { id: 'identity-server', labelKey: 'settings.account.emails.findingYou' },
      { id: 'delete-account', labelKey: 'settings.account.delete.title' },
    ],
    chips: false,
  },
  {
    path: 'security',
    labelKey: 'settings.sections.label.security',
    icon: 'lock',
    groupKey: 'settings.sections.group.account',
    component: SecuritySectionComponent,
    parts: [
      {
        id: 'this-session',
        labelKey: 'settings.security.verificationAndBackup',
      },
      { id: 'app-lock', labelKey: 'settings.security.appLock.title' },
      { id: 'encrypted-key-export', labelKey: 'settings.security.keyExport' },
    ],
    chips: false,
  },
  {
    path: 'appearance',
    labelKey: 'settings.sections.label.appearance',
    icon: 'palette',
    groupKey: 'settings.sections.group.preferences',
    component: AppearanceSettingsComponent,
    parts: [
      { id: 'mode-and-theme', labelKey: 'settings.appearance.modeTheme.title' },
      { id: 'layout', labelKey: 'settings.appearance.layout.title' },
      { id: 'code-blocks', labelKey: 'settings.appearance.codeBlocks.title' },
      { id: 'date-and-time', labelKey: 'settings.appearance.dateTime.title' },
      { id: 'room-lists', labelKey: 'settings.appearance.roomLists.title' },
      { id: 'space-rail', labelKey: 'settings.appearance.spaceRail.title' },
      { id: 'timeline', labelKey: 'settings.appearance.timeline.title' },
      {
        id: 'message-gestures',
        labelKey: 'settings.appearance.gestures.title',
      },
      { id: 'window', labelKey: 'settings.appearance.window.title' },
    ],
  },
  {
    path: 'notifications',
    labelKey: 'settings.sections.label.notifications',
    icon: 'bell',
    groupKey: 'settings.sections.group.preferences',
    component: NotificationsSectionComponent,
    parts: [
      { id: 'keywords', labelKey: 'settings.notifications.keywords.title' },
      { id: 'inbox', labelKey: 'settings.notifications.inbox.title' },
    ],
  },
  {
    path: 'privacy',
    labelKey: 'settings.sections.label.privacy',
    icon: 'shield',
    groupKey: 'settings.sections.group.preferences',
    component: PrivacySettingsComponent,
    // Invites renders only where the server enforces invite blocking.
    parts: [
      { id: 'general', labelKey: 'settings.privacy.general' },
      { id: 'invites', labelKey: 'settings.privacy.invites.title' },
      { id: 'blocked-users', labelKey: 'settings.privacy.blocked.title' },
      { id: 'ban-lists', labelKey: 'settings.privacy.banLists.title' },
    ],
  },
  {
    path: 'server',
    labelKey: 'settings.sections.label.server',
    icon: 'server',
    groupKey: 'settings.sections.group.app',
    component: ServerSectionComponent,
    parts: [],
  },
  {
    path: 'gifs',
    labelKey: 'settings.sections.label.gifs',
    icon: 'image',
    groupKey: 'settings.sections.group.app',
    component: GifsSectionComponent,
    parts: [],
  },
  {
    path: 'stickers',
    labelKey: 'settings.sections.label.stickers',
    icon: 'smile',
    groupKey: 'settings.sections.group.app',
    component: ImagePacksSectionComponent,
    parts: [
      {
        id: 'install-from-a-room',
        labelKey: 'settings.imagePacks.install.title',
      },
    ],
  },
  {
    path: 'shortcuts',
    labelKey: 'settings.sections.label.shortcuts',
    icon: 'keyboard',
    groupKey: 'settings.sections.group.app',
    component: ShortcutsSectionComponent,
    parts: [],
  },
  {
    path: 'about',
    labelKey: 'settings.sections.label.about',
    icon: 'info',
    groupKey: 'settings.sections.group.app',
    component: AboutSectionComponent,
    parts: [
      { id: 'trinity', labelKey: 'settings.about.trinity' },
      {
        id: 'third-party-licences',
        labelKey: 'settings.about.thirdParty.title',
      },
    ],
  },
  {
    path: 'experimental',
    labelKey: 'settings.sections.label.experimental',
    icon: 'flask-conical',
    groupKey: 'settings.sections.group.developer',
    component: ExperimentalSettingsComponent,
    parts: [],
  },
  {
    path: 'advanced',
    labelKey: 'settings.sections.label.advanced',
    icon: 'braces',
    groupKey: 'settings.sections.group.developer',
    component: AdvancedSettingsComponent,
    parts: [
      {
        id: 'what-this-document-leaves-out',
        labelKey: 'settings.advanced.leavesOut.title',
      },
      {
        id: 'reset-to-defaults',
        labelKey: 'settings.advanced.reset.title',
      },
      {
        id: 'report-a-problem',
        labelKey: 'settings.advanced.report.title',
      },
    ],
  },
];

/** The parts a build leaves out: Report a problem, without a repository to file in. */
export function hiddenSettingsParts(
  config: BugReportConfig,
): readonly string[] {
  return config.issueRepositoryUrl === null ? ['report-a-problem'] : [];
}

/**
 * Search only directory metadata, in the language `text` translates to. A section matches by
 * its label or group; a part matches by its title and follows its section's own result.
 * `hiddenParts` are never offered.
 */
export function matchingSettingsSections(
  query: string,
  text: SettingsTranslate,
  hiddenParts: readonly string[] = [],
): readonly SettingsSearchResult[] {
  const term = query.trim().toLowerCase();
  const results: SettingsSearchResult[] = [];
  for (const section of SETTINGS_SECTIONS) {
    if (
      text(section.labelKey).toLowerCase().includes(term) ||
      text(section.groupKey).toLowerCase().includes(term)
    ) {
      results.push({ section });
    }
    for (const part of section.parts) {
      const label = text(part.labelKey).toLowerCase();
      if (term && label.includes(term) && !hiddenParts.includes(part.id)) {
        results.push({ section, part });
      }
    }
  }
  return results;
}

/** The sections a result list touches, once each, in registry order. */
export function sectionsOfResults(
  results: readonly SettingsSearchResult[],
): readonly SettingsSectionDefinition[] {
  return [...new Set(results.map(({ section }) => section))];
}
