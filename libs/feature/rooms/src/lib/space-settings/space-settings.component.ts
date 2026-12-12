import {
  ChangeDetectionStrategy,
  Component,
  OnInit,
  computed,
  inject,
  input,
  viewChild,
} from '@angular/core';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { AccountIdentitiesService } from '@trinity/data-access/identity';
import type { SpaceContentsTarget } from '@trinity/data-access/room-library';
import { TrnSettingsGroupComponent } from '@trinity/components/overlay';
import { MembersSettingsComponent } from '../members-settings/members-settings.component';
import { RoomAliasesComponent } from '../room-aliases/room-aliases.component';
import {
  SettingsHubComponent,
  type SettingsHubSection,
} from '../shared/settings-hub/settings-hub.component';
import { injectRoomsTranslate } from '../shared/rooms-translator';
import { SettingsHubController } from '../shared/settings-hub/settings-hub.controller';
import { SpaceSettingsAccessComponent } from './space-settings-access.component';
import { SpaceSettingsContentsComponent } from './space-settings-contents.component';
import { SpaceSettingsDraftService } from './space-settings-draft.service';
import { SpaceSettingsForYouDraftService } from './space-settings-for-you/space-settings-for-you-draft.service';
import { SpaceSettingsForYouComponent } from './space-settings-for-you/space-settings-for-you.component';
import { PermissionsSettingsComponent } from '../shared/permissions-settings/permissions-settings.component';
import { PlaceGeneralSettingsComponent } from '../shared/place-general-settings/place-general-settings.component';

type SpaceSettingsSection =
  | 'general'
  | 'for-you'
  | 'access'
  | 'contents'
  | 'members'
  | 'permissions'
  | 'addresses';

/** Account-bound Space settings destinations, including authoritative child curation. */
const SECTIONS: readonly (SettingsHubSection & {
  readonly value: SpaceSettingsSection;
})[] = [
  {
    value: 'general',
    icon: 'settings',
    groupKey: 'roomSettings.hub.groupOverview',
    labelKey: 'roomSettings.space.sectionGeneral',
    descriptionKey: 'roomSettings.space.sectionGeneralDescription',
  },
  {
    value: 'for-you',
    icon: 'user',
    groupKey: 'roomSettings.hub.groupPersonal',
    labelKey: 'roomSettings.space.sectionForYou',
    descriptionKey: 'roomSettings.space.sectionForYouDescription',
  },
  {
    value: 'access',
    icon: 'lock',
    groupKey: 'roomSettings.hub.groupManage',
    labelKey: 'roomSettings.space.sectionAccess',
    descriptionKey: 'roomSettings.space.sectionAccessDescription',
  },
  {
    value: 'contents',
    icon: 'layers',
    groupKey: 'roomSettings.hub.groupManage',
    labelKey: 'roomSettings.space.sectionContents',
    descriptionKey: 'roomSettings.space.sectionContentsDescription',
  },
  {
    value: 'members',
    icon: 'users',
    groupKey: 'roomSettings.hub.groupManage',
    labelKey: 'roomSettings.space.sectionMembers',
    descriptionKey: 'roomSettings.space.sectionMembersDescription',
  },
  {
    value: 'permissions',
    icon: 'shield',
    groupKey: 'roomSettings.hub.groupManage',
    labelKey: 'roomSettings.space.sectionPermissions',
    descriptionKey: 'roomSettings.space.sectionPermissionsDescription',
  },
  {
    value: 'addresses',
    icon: 'link',
    groupKey: 'roomSettings.hub.groupManage',
    labelKey: 'roomSettings.space.sectionAddresses',
    descriptionKey: 'roomSettings.space.sectionAddressesDescription',
  },
];

/** Responsive settings hub pinned to one opening Account and Space. */
@Component({
  selector: 'trn-space-settings',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [
    provideTranslocoScope('roomSettings'),
    SpaceSettingsDraftService,
    SpaceSettingsForYouDraftService,
  ],
  imports: [
    TranslocoDirective,
    MembersSettingsComponent,
    PermissionsSettingsComponent,
    RoomAliasesComponent,
    SettingsHubComponent,
    TrnSettingsGroupComponent,
    SpaceSettingsAccessComponent,
    SpaceSettingsContentsComponent,
    SpaceSettingsForYouComponent,
    PlaceGeneralSettingsComponent,
  ],
  templateUrl: './space-settings.component.html',
  styleUrl: './space-settings.component.scss',
})
export class SpaceSettingsComponent implements OnInit {
  private readonly identities = inject(AccountIdentitiesService);
  private readonly translate = injectRoomsTranslate();
  private readonly membersSection = viewChild(MembersSettingsComponent);
  private readonly permissionsSection = viewChild(PermissionsSettingsComponent);

  readonly accountId = input.required<string>();
  readonly spaceId = input.required<string>();
  readonly spaceDisplayName = input(
    this.translate('roomSettings.space.fallbackName'),
  );
  readonly initialSection = input<SpaceSettingsSection>();
  readonly draft = inject(SpaceSettingsDraftService);
  readonly forYou = inject(SpaceSettingsForYouDraftService);
  readonly hub = new SettingsHubController({
    sections: SECTIONS,
    noun: 'Space',
    testIdPrefix: 'space-settings',
    accountId: () => this.accountId(),
    targetId: () => this.spaceId(),
    dirty: () =>
      this.draft.dirty() ||
      this.forYou.dirty() ||
      (this.permissionsSection()?.dirty() ?? false),
    discard: () => {
      this.draft.discardGeneral();
      this.draft.discardAccess();
      this.forYou.discard();
      this.permissionsSection()?.discard();
    },
  });
  readonly sections = SECTIONS;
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
  readonly contentsTarget = computed<SpaceContentsTarget>(() => ({
    accountId: this.accountId(),
    spaceId: this.spaceId(),
  }));
  readonly sectionTitle = computed(() =>
    this.translate(
      SECTIONS.find(({ value }) => value === this.selectedSection())
        ?.labelKey ?? 'roomSettings.space.sectionGeneral',
    ),
  );
  ngOnInit(): void {
    this.draft.start({
      accountId: this.accountId(),
      roomId: this.spaceId(),
    });
    this.forYou.start({
      accountId: this.accountId(),
      spaceId: this.spaceId(),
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
}
