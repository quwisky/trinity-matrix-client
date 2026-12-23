import {
  ChangeDetectionStrategy,
  Component,
  OnInit,
  computed,
  effect,
  inject,
  input,
  viewChild,
} from '@angular/core';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import {
  TrnDialogRef,
  TrnSettingsGroupComponent,
} from '@trinity/components/overlay';
import { AccountIdentitiesService } from '@trinity/data-access/identity';
import type { RoomWidgetTarget } from '@trinity/data-access/widgets';
import { MembersSettingsComponent } from '../members-settings/members-settings.component';
import { RoomAliasesComponent } from '../room-aliases/room-aliases.component';
import {
  SettingsHubComponent,
  type SettingsHubSection,
} from '../shared/settings-hub/settings-hub.component';
import { PermissionsSettingsComponent } from '../shared/permissions-settings/permissions-settings.component';
import { PlaceGeneralSettingsComponent } from '../shared/place-general-settings/place-general-settings.component';
import { injectRoomsTranslate } from '../shared/rooms-translator';
import { SettingsHubController } from '../shared/settings-hub/settings-hub.controller';
import { RoomSettingsAccessComponent } from './room-settings-access.component';
import { RoomSettingsAdvancedComponent } from './room-settings-advanced.component';
import { RoomSettingsBridgesComponent } from './room-settings-bridges.component';
import { RoomSettingsDirectoryComponent } from './room-settings-directory/room-settings-directory.component';
import { RoomSettingsDraftService } from './room-settings-draft.service';
import { RoomSettingsServerAclDraftService } from './room-settings-server-acl-draft.service';
import { RoomSettingsEmojiComponent } from './room-settings-emoji/room-settings-emoji.component';
import { RoomSettingsEncryptionComponent } from './room-settings-encryption/room-settings-encryption.component';
import { RoomSettingsForYouComponent } from './room-settings-for-you/room-settings-for-you.component';
import { RoomSettingsForYouDraftService } from './room-settings-for-you/room-settings-for-you-draft.service';
import type { ParentSpace, RoomSettingsResult } from './room-settings.models';
import { RoomWidgetsComponent } from './room-widgets.component';

export type RoomSettingsSection =
  | 'general'
  | 'for-you'
  | 'access'
  | 'members'
  | 'permissions'
  | 'addresses'
  | 'widgets'
  | 'emoji'
  | 'bridges'
  | 'advanced';

const SECTIONS: readonly (SettingsHubSection & {
  readonly value: RoomSettingsSection;
})[] = [
  {
    value: 'general',
    icon: 'settings',
    groupKey: 'roomSettings.hub.groupOverview',
    labelKey: 'roomSettings.room.sectionGeneral',
    descriptionKey: 'roomSettings.room.sectionGeneralDescription',
  },
  {
    value: 'for-you',
    icon: 'user',
    groupKey: 'roomSettings.hub.groupPersonal',
    labelKey: 'roomSettings.room.sectionForYou',
    descriptionKey: 'roomSettings.room.sectionForYouDescription',
  },
  {
    value: 'access',
    icon: 'lock',
    groupKey: 'roomSettings.hub.groupManage',
    labelKey: 'roomSettings.room.sectionAccess',
    descriptionKey: 'roomSettings.room.sectionAccessDescription',
  },
  {
    value: 'members',
    icon: 'users',
    groupKey: 'roomSettings.hub.groupManage',
    labelKey: 'roomSettings.room.sectionMembers',
    descriptionKey: 'roomSettings.room.sectionMembersDescription',
  },
  {
    value: 'permissions',
    icon: 'shield',
    groupKey: 'roomSettings.hub.groupManage',
    labelKey: 'roomSettings.room.sectionPermissions',
    descriptionKey: 'roomSettings.room.sectionPermissionsDescription',
  },
  {
    value: 'addresses',
    icon: 'link',
    groupKey: 'roomSettings.hub.groupManage',
    labelKey: 'roomSettings.room.sectionAddresses',
    descriptionKey: 'roomSettings.room.sectionAddressesDescription',
  },
  {
    value: 'widgets',
    icon: 'square-code',
    groupKey: 'roomSettings.hub.groupManage',
    labelKey: 'roomSettings.room.sectionWidgets',
    descriptionKey: 'roomSettings.room.sectionWidgetsDescription',
  },
  {
    value: 'emoji',
    icon: 'smile',
    groupKey: 'roomSettings.hub.groupManage',
    labelKey: 'roomSettings.room.sectionEmoji',
    descriptionKey: 'roomSettings.room.sectionEmojiDescription',
  },
  {
    value: 'bridges',
    icon: 'server',
    groupKey: 'roomSettings.hub.groupManage',
    labelKey: 'roomSettings.room.sectionBridges',
    descriptionKey: 'roomSettings.room.sectionBridgesDescription',
  },
  {
    value: 'advanced',
    icon: 'braces',
    groupKey: 'roomSettings.hub.groupDeveloper',
    labelKey: 'roomSettings.room.sectionAdvanced',
    descriptionKey: 'roomSettings.room.sectionAdvancedDescription',
  },
];

/** Responsive, exact-Account Room settings hub. */
@Component({
  selector: 'trn-room-settings',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [
    provideTranslocoScope('roomSettings'),
    RoomSettingsServerAclDraftService,
    RoomSettingsDraftService,
    RoomSettingsForYouDraftService,
  ],
  imports: [
    TranslocoDirective,
    MembersSettingsComponent,
    PermissionsSettingsComponent,
    PlaceGeneralSettingsComponent,
    RoomAliasesComponent,
    RoomSettingsAccessComponent,
    RoomSettingsAdvancedComponent,
    RoomSettingsBridgesComponent,
    RoomSettingsDirectoryComponent,
    RoomSettingsEmojiComponent,
    RoomSettingsEncryptionComponent,
    RoomSettingsForYouComponent,
    RoomWidgetsComponent,
    SettingsHubComponent,
    TrnSettingsGroupComponent,
  ],
  templateUrl: './room-settings.component.html',
  styleUrl: './room-settings.component.scss',
})
export class RoomSettingsComponent implements OnInit {
  private readonly identities = inject(AccountIdentitiesService);
  private readonly translate = injectRoomsTranslate();
  private readonly membersSection = viewChild(MembersSettingsComponent);
  private readonly widgetsSection = viewChild(RoomWidgetsComponent);
  private readonly permissionsSection = viewChild(PermissionsSettingsComponent);
  private readonly forYouSection = viewChild(RoomSettingsForYouComponent);
  private readonly dialogRef =
    inject<TrnDialogRef<RoomSettingsResult>>(TrnDialogRef);
  private readonly hasBridges = computed(
    () => (this.draft.snapshot()?.bridges.listed.length ?? 0) > 0,
  );

  readonly accountId = input.required<string>();
  readonly roomId = input.required<string>();
  readonly roomDisplayName = input(
    this.translate('roomSettings.room.fallbackName'),
  );
  readonly parentSpaces = input<readonly ParentSpace[]>([]);
  readonly direct = input(false);
  readonly initialSection = input<RoomSettingsSection>();

  readonly draft = inject(RoomSettingsDraftService);
  readonly forYouDraft = inject(RoomSettingsForYouDraftService);
  readonly hub = new SettingsHubController({
    sections: SECTIONS,
    noun: 'Room',
    testIdPrefix: 'room-settings',
    accountId: () => this.accountId(),
    targetId: () => this.roomId(),
    dirty: () =>
      this.draft.dirty() ||
      this.forYouDraft.dirty() ||
      (this.forYouSection()?.ownProfileDirty() ?? false) ||
      (this.widgetsSection()?.hasCreationDraft() ?? false) ||
      (this.permissionsSection()?.dirty() ?? false),
    discard: () => {
      this.draft.discardGeneral();
      this.draft.discardAccess();
      this.forYouDraft.discard();
      this.forYouSection()?.discardOwnProfile();
      this.widgetsSection()?.discardCreationDraft();
      this.permissionsSection()?.discard();
    },
  });
  /** Emoji only for members who may change the room's pack; Bridges only for a bridged room. */
  readonly sections = computed(() => {
    const canChangeEmoji = this.draft.permissions().imagePack.available;
    const hasBridges = this.hasBridges();
    return SECTIONS.filter(
      ({ value }) =>
        (value !== 'emoji' || canChangeEmoji) &&
        (value !== 'bridges' || hasBridges),
    );
  });
  readonly selectedSection = this.hub.selectedSection;
  readonly directoryVisible = this.hub.directoryVisible;
  readonly compactNavigation = this.hub.compactNavigation;
  readonly account = computed(() =>
    this.identities.identityOf(this.accountId()),
  );

  readonly accountLabel = computed(() => {
    const { displayName, userId } = this.account();
    return displayName === userId ? userId : `${displayName} (${userId})`;
  });
  readonly widgetTarget = computed<RoomWidgetTarget>(() => ({
    accountId: this.accountId(),
    roomId: this.roomId(),
  }));
  readonly sectionTitle = computed(() =>
    this.translate(
      SECTIONS.find(({ value }) => value === this.selectedSection())
        ?.labelKey ?? 'roomSettings.room.sectionGeneral',
    ),
  );
  constructor() {
    effect(() => {
      if (
        this.selectedSection() === 'emoji' &&
        !this.draft.permissions().imagePack.available
      ) {
        this.hub.fallBackTo('general');
      }
    });
    effect(() => {
      if (this.selectedSection() === 'bridges' && !this.hasBridges()) {
        this.hub.fallBackTo('general');
      }
    });
  }

  ngOnInit(): void {
    this.draft.start(
      { accountId: this.accountId(), roomId: this.roomId() },
      this.parentSpaces(),
    );
    this.forYouDraft.start({
      accountId: this.accountId(),
      roomId: this.roomId(),
    });
    const initialSection = this.initialSection();
    if (initialSection) this.hub.selectSection(initialSection);
    this.hub.activate();
  }

  selectSection(value: string): void {
    this.hub.selectSection(value);
  }

  showDirectory(): void {
    this.hub.showDirectory();
  }

  requestExternalDismiss(): boolean {
    if (this.membersSection()?.dismissNestedSurface()) return false;
    return this.hub.requestExternalDismiss();
  }

  close(): void {
    this.hub.close();
  }

  /**
   * Advanced › Open room: close and hand the room to the opener, which joins and opens it
   * for this exact Account. Advanced holds no draft — entering it already passed the
   * unsaved-changes guard — so closing with a result loses nothing.
   */
  openRoom(roomId: string): void {
    this.dialogRef.close({ accountId: this.accountId(), roomId });
  }
}
