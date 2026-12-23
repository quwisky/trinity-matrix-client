import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import {
  RoomPermissionsService,
  type PermissionRowView,
  type RoomPermissionsView,
} from '@trinity/data-access/room-administration';
import { PermissionsSettingsComponent } from '../shared/permissions-settings/permissions-settings.component';
import { render, screen } from '@trinity/testing';
import {
  TrnAlertService,
  TrnDialogRef,
  TrnSurfaceService,
  TrnToastService,
} from '@trinity/components/overlay';
import {
  GuestAccess,
  HistoryVisibility,
  JoinRule,
  RoomActionPermissionsService,
  RoomAliasesService,
  RoomDirectoryService,
  RoomEncryptionService,
  RoomMembersService,
  RoomModerationService,
  RoomServerAclService,
  RoomSettingsService,
  RoomUpgradeService,
  KNOCK_RESTRICTED,
  type ActionAvailability,
  type RoomAdvancedInfo,
  type RoomBridge,
  type RoomSettingsPermissions,
  type RoomSettingsSnapshot,
  type RoomUpgradePlan,
  type RoomUpgradeResult,
} from '@trinity/data-access/room-administration';
import {
  HomeserverInfoService,
  type HomeserverCapabilities,
  type HomeserverInfo,
} from '@trinity/data-access/homeserver';
import { AccountIdentitiesService } from '@trinity/data-access/identity';
import { RoomNotificationsService } from '@trinity/data-access/notifications';
import { RoomLibraryService } from '@trinity/data-access/room-library';
import { WorkspaceBackService } from '@trinity/application/workspace';
import {
  WidgetManagementService,
  WidgetsService,
} from '@trinity/data-access/widgets';
import { ExternalBrowserService } from '@trinity/platform-native';
import { MockProvider } from 'ng-mocks';
import {
  BehaviorSubject,
  firstValueFrom,
  Subject,
  of,
  throwError,
  type Observable,
} from 'rxjs';
import { afterEach, describe, expect, it, type Mock, vi } from 'vitest';
import { RoomSettingsComponent } from './room-settings.component';

const TARGET = { accountId: '@opening:hs', roomId: '!room:hs' } as const;
const ALLOWED: ActionAvailability = { available: true, reasonKey: null };
const DENIED: ActionAvailability = {
  available: false,
  reasonKey: 'roomPermission.name',
};
const DENIED_TEXT = "Your role cannot change this room's name.";
const ALL_ALLOWED: RoomSettingsPermissions = {
  name: ALLOWED,
  topic: ALLOWED,
  avatar: ALLOWED,
  joinRule: ALLOWED,
  history: ALLOWED,
  guestAccess: ALLOWED,
  serverAcl: ALLOWED,
  aliases: ALLOWED,
  upgrade: ALLOWED,
  encryption: ALLOWED,
  directory: ALLOWED,
  imagePack: ALLOWED,
  permissions: ALLOWED,
};

const ADVANCED: RoomAdvancedInfo = {
  roomId: TARGET.roomId,
  version: '10',
  createdBy: [],
  createdAt: null,
  encrypted: false,
  encryption: null,
  federated: true,
  predecessor: null,
  successor: null,
};

const BRIDGE: RoomBridge = {
  stateKey: 'irc',
  protocol: 'IRC',
  network: 'Libera Chat',
  channel: '#trinity',
  channelUrl: null,
  channelHost: null,
  bot: '@ircbot:hs',
  botJoined: true,
  creator: null,
  sender: '@admin:hs',
};

const UPGRADE_PLAN: RoomUpgradePlan = {
  currentVersion: '10',
  targets: [{ version: '11', isDefault: true }],
  invitePrivateDefault: true,
  members: [],
  spaces: [],
  additionalCreators: [],
  additionalCreatorNames: [],
};

function roomSnapshot(
  over: Partial<
    Omit<RoomSettingsSnapshot, 'identity' | 'access' | 'permissions'>
  > & {
    identity?: Partial<RoomSettingsSnapshot['identity']>;
    access?: Partial<RoomSettingsSnapshot['access']>;
    permissions?: Partial<RoomSettingsPermissions>;
  } = {},
): RoomSettingsSnapshot {
  const { identity, access, permissions, ...snapshot } = over;
  return {
    target: TARGET,
    availability: 'available',
    openingAccountActive: true,
    ownProfile: { displayName: '', avatarMxc: null, differsFromAccount: null },
    identity: {
      name: 'Original room',
      topic: 'Original topic',
      avatarMxc: 'mxc://hs/room',
      ...identity,
    },
    access: {
      joinRule: JoinRule.Invite,
      historyVisibility: HistoryVisibility.Shared,
      guestAccess: GuestAccess.Forbidden,
      allowedSpaceIds: [],
      ...access,
    },
    permissions: { ...ALL_ALLOWED, ...permissions },
    serverAcl: {
      allow: ['*'],
      deny: [],
      allowIpLiterals: true,
      truncated: false,
    },
    encrypted: true,
    supportsRestricted: true,
    supportsKnock: false,
    supportsKnockRestricted: false,
    advanced: ADVANCED,
    bridges: { listed: [], unlistedCount: 0 },
    ...snapshot,
  };
}

const PERMISSION_VIEW: RoomPermissionsView = {
  rows: [
    {
      row: {
        id: 'invite',
        labelKey: 'roomSettings.permissions.row.invite',
        group: 'members',
        writes: [],
      },
      level: 0,
      editable: true,
      reasonKey: null,
    } satisfies PermissionRowView,
  ],
  myPower: 100,
  editable: true,
  reasonKey: null,
  powerFromDefault: false,
  permissionsLevel: 50,
};

interface BuildOptions {
  readonly capabilities?: HomeserverCapabilities;
  readonly upgradeResult?: RoomUpgradeResult;
  readonly compact?: boolean;
  readonly initialSection?: 'general' | 'for-you';
  readonly canManageWidgets?: boolean;
  readonly initial?: RoomSettingsSnapshot;
  readonly direct?: boolean;
  readonly setName?: Mock;
  readonly setTopic?: Mock;
  readonly setAvatar?: Mock;
  readonly setJoinRule?: Mock;
  readonly setHistoryVisibility?: Mock;
  readonly setGuestAccess?: Mock;
  readonly parentSpaces?: readonly {
    readonly id: string;
    readonly name: string;
  }[];
}

async function build(options: BuildOptions = {}) {
  vi.stubGlobal('innerWidth', options.compact ? 393 : 1280);
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      matches: Boolean(options.compact && query.includes('767.98px')),
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(() => true),
    })),
  );
  const initial = options.initial ?? roomSnapshot();
  const snapshots = new BehaviorSubject(initial);
  const setName = options.setName ?? vi.fn(() => of(undefined));
  const setTopic = options.setTopic ?? vi.fn(() => of(undefined));
  const setAvatar = options.setAvatar ?? vi.fn(() => of(undefined));
  const setJoinRule = options.setJoinRule ?? vi.fn(() => of(undefined));
  const setHistoryVisibility =
    options.setHistoryVisibility ?? vi.fn(() => of(undefined));
  const setGuestAccess = options.setGuestAccess ?? vi.fn(() => of(undefined));
  const close = vi.fn();
  const confirmResult = new Subject<boolean>();
  const confirm = vi.fn(() => confirmResult.asObservable());
  const toast = vi.fn();
  const viewOf = vi.fn(() => PERMISSION_VIEW);
  const widgets = signal([]);
  const canManageWidgets = signal(options.canManageWidgets ?? false);
  const connectWidgets = vi.fn();

  const { fixture, container } = await render(RoomSettingsComponent, {
    inputs: {
      initialSection: options.initialSection,
      accountId: TARGET.accountId,
      roomId: TARGET.roomId,
      roomDisplayName: 'Fallback room',
      direct: options.direct ?? false,
      parentSpaces: options.parentSpaces ?? [
        { id: '!space:hs', name: 'Design' },
      ],
    },
    providers: [
      MockProvider(RoomSettingsService, {
        snapshot: () => snapshots.value,
        observe: () => snapshots.asObservable(),
        setName,
        setTopic,
        setAvatar,
        setJoinRule,
        setHistoryVisibility,
        setGuestAccess,
      }),
      MockProvider(RoomServerAclService, {
        refusal: () => null,
        memberServersNewlyDenied: () => [],
      }),
      MockProvider(AccountIdentitiesService, {
        identityOf: () => ({
          userId: TARGET.accountId,
          displayName: 'Opening account',
          avatarMxc: 'mxc://hs/account',
        }),
      }),
      MockProvider(RoomNotificationsService, {
        readMode: () => of('mentions'),
        setMode: () => of(undefined),
      }),
      MockProvider(RoomLibraryService, {
        organisationFor: () => ({ favourite: false, lowPriority: false }),
        setFavourite: () => of(undefined),
        setLowPriority: () => of(undefined),
      }),
      MockProvider(RoomActionPermissionsService, {
        settings: () => snapshots.value.permissions,
        settingsFor: () => snapshots.value.permissions,
        unban: () => DENIED,
      }),
      MockProvider(RoomAliasesService, {
        serverName: () => 'hs',
        currentCanonical: () => null,
        localAliases: () => of([]),
        addAlias: () => of(undefined),
        removeAlias: () => of(undefined),
        setCanonicalAlias: () => of(undefined),
      }),
      MockProvider(RoomMembersService, {
        bannedView: () => ({
          availability: 'coherent',
          current: [],
          stale: null,
        }),
      }),
      MockProvider(RoomModerationService, { unban: () => of(undefined) }),
      MockProvider(HomeserverInfoService, {
        infos: signal(
          new Map<string, HomeserverInfo>(
            options.capabilities
              ? [
                  [
                    TARGET.accountId,
                    {
                      userId: TARGET.accountId,
                      serverName: 'hs',
                      baseUrl: 'https://hs',
                      discovered: false,
                      software: null,
                      specVersions: null,
                      unstableFeatures: null,
                      capabilities: options.capabilities,
                    },
                  ],
                ]
              : [],
          ),
        ).asReadonly(),
        load: () => of(undefined),
      }),
      MockProvider(RoomUpgradeService, { plan: () => UPGRADE_PLAN }),
      MockProvider(RoomEncryptionService, { turnOn: () => of(undefined) }),
      MockProvider(RoomDirectoryService, {
        serverName: () => 'hs',
        listed: () => of(false),
        setListed: () => of(undefined),
      }),
      MockProvider(WidgetsService, {
        widgetsFor: () => widgets.asReadonly(),
        canManageFor: () => canManageWidgets.asReadonly(),
        launchFor: vi.fn(),
        connect: connectWidgets,
        disconnect: vi.fn(),
      }),
      MockProvider(WidgetManagementService),
      MockProvider(ExternalBrowserService, { open: () => of(true) }),
      MockProvider(TrnSurfaceService, {
        openAndWait$: (() => of(options.upgradeResult ?? null)) as never,
      }),
      MockProvider(TrnDialogRef, { close }),
      MockProvider(TrnAlertService, { confirm$: confirm }),
      MockProvider(TrnToastService, { show: toast }),
      MockProvider(RoomPermissionsService, { view: viewOf }),
    ],
  });

  const emit = (next: RoomSettingsSnapshot): void => {
    snapshots.next(next);
    fixture.detectChanges();
  };
  return {
    cmp: fixture.componentInstance,
    fixture,
    container,
    emit,
    setName,
    setTopic,
    setAvatar,
    setJoinRule,
    setHistoryVisibility,
    setGuestAccess,
    close,
    confirm,
    confirmResult,
    toast,
    viewOf,
    connectWidgets,
  };
}

function testIds(cmp: { draft: { joinRuleOptions(): { testId: string }[] } }) {
  return cmp.draft.joinRuleOptions().map(({ testId }) => testId);
}

describe('RoomSettingsComponent', () => {
  it('selecting Permissions renders its section for this account and room', async () => {
    const { cmp, fixture, container, viewOf } = await build();
    cmp.selectSection('permissions');
    await fixture.whenStable();

    expect(
      container.querySelector(
        '[data-testid="room-settings-panel-permissions"]',
      ),
    ).not.toBeNull();
    expect(viewOf).toHaveBeenCalledWith(
      { accountId: TARGET.accountId, roomId: TARGET.roomId },
      'room',
    );
  });

  it('an unsaved permissions edit makes the hub ask before closing', async () => {
    const { cmp, fixture, close, confirm, confirmResult } = await build();
    cmp.selectSection('permissions');
    await fixture.whenStable();
    const section = fixture.debugElement.query(
      By.directive(PermissionsSettingsComponent),
    ).componentInstance as PermissionsSettingsComponent;
    section['choose'](PERMISSION_VIEW.rows[0], 100);

    cmp.close();
    expect(confirm).toHaveBeenCalledOnce();
    expect(close).not.toHaveBeenCalled();
    confirmResult.next(true);
    expect(close).toHaveBeenCalledWith(false);
  });

  it('titles the page with the open section and lists its groups as parts', async () => {
    const { cmp, fixture, container } = await build();
    cmp.selectSection('access');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const h1 = container.querySelector('h1');
    expect(h1?.textContent?.trim()).toBe('Access');
    expect(h1?.getAttribute('data-testid')).toBe(
      'room-settings-section-heading',
    );
    expect(container.querySelectorAll('h2')).toHaveLength(3);
    expect(
      [...container.querySelectorAll('[data-testid^="settings-part-"]')].map(
        (part) => part.textContent?.trim(),
      ),
    ).toEqual(['Joining', 'History', 'Servers']);
  });

  it('opens General with the exact Account identity and readable Room details', async () => {
    const { cmp, container } = await build();

    expect(cmp.selectedSection()).toBe('general');
    expect(
      container.querySelector('[data-testid="room-settings-account"]')
        ?.textContent,
    ).toContain('Opening account');
    expect(
      container.querySelector<HTMLInputElement>(
        '[data-testid="room-settings-name"]',
      )?.value,
    ).toBe('Original room');
    expect(
      container.querySelector('[data-testid="room-settings-encryption"]')
        ?.textContent,
    ).toContain('end-to-end encrypted');
    expect(cmp.sections().map(({ value }) => value)).toEqual([
      'general',
      'for-you',
      'access',
      'members',
      'permissions',
      'addresses',
      'widgets',
      'emoji',
      'advanced',
    ]);
  });

  it('offers Turn on encryption in General for an unencrypted room', async () => {
    const { container } = await build({
      initial: roomSnapshot({ encrypted: false }),
    });

    expect(
      container.querySelector('[data-testid="room-settings-encryption"]')
        ?.textContent,
    ).toContain('not end-to-end encrypted');
    expect(
      container.querySelector('[data-testid="room-settings-encryption-on"]')
        ?.textContent,
    ).toContain('Turn on encryption…');
    expect(container.textContent).not.toContain('Encryption is informational');
  });

  it('names the Name field and describes it with its hint', async () => {
    await build();

    const name = screen.getByRole('textbox', { name: 'Name' });

    expect(name).toHaveAccessibleDescription(
      'Shown in room lists and at the top of the conversation.',
    );
  });

  it('protects Close when For you has an unsaved preference', async () => {
    const { cmp, close, confirmResult } = await build();
    cmp.forYouDraft.setFavourite(true);

    cmp.close();
    confirmResult.next(false);
    expect(close).not.toHaveBeenCalled();
    expect(cmp.forYouDraft.model().favourite).toBe(true);

    cmp.close();
    confirmResult.next(true);
    expect(close).toHaveBeenCalledWith(false);
  });

  it('protects Close when the name for this room is typed but not saved', async () => {
    const { cmp, close, confirmResult, container, fixture } = await build({
      initialSection: 'for-you',
    });
    const name = container.querySelector<HTMLInputElement>(
      '[data-testid="room-own-profile-name"]',
    );
    if (!name) throw new Error('The name field is missing.');
    name.value = 'Countess';
    name.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    cmp.close();
    confirmResult.next(false);
    expect(close).not.toHaveBeenCalled();
    expect(name.value).toBe('Countess');

    cmp.close();
    confirmResult.next(true);
    expect(close).toHaveBeenCalledWith(false);
  });

  it('pins General writes to the opening Account after the draft changes', async () => {
    const { cmp, setName } = await build();
    cmp.draft.form.name().value.set('Renamed');

    cmp.draft.saveGeneral();

    expect(setName).toHaveBeenCalledWith(TARGET, 'Renamed');
  });

  it('allows clearing an optional Room name while saving the section', async () => {
    const { cmp, setName } = await build();
    cmp.draft.form.name().value.set('');

    cmp.draft.saveGeneral();

    expect(setName).toHaveBeenCalledWith(TARGET, '');
    expect(cmp.draft.form.name().invalid()).toBe(false);
  });

  it('offers browser and host Back to the canonical Workspace surface', async () => {
    const { cmp, confirm } = await build();
    cmp.draft.form.topic().value.set('Protected by Workspace Back');

    const outcome = await firstValueFrom(
      TestBed.inject(WorkspaceBackService).back(),
    );

    expect(outcome).toMatchObject({
      kind: 'blocked',
      surface: {
        layer: 'room',
        surface: { kind: 'settings', ...TARGET },
      },
    });
    expect(confirm).toHaveBeenCalledOnce();
  });

  it('protects a dirty section change until the user explicitly discards', async () => {
    const { cmp, confirm, confirmResult } = await build();
    cmp.draft.form.name().value.set('Unsaved');

    cmp.selectSection('access');

    expect(confirm).toHaveBeenCalled();
    expect(cmp.selectedSection()).toBe('general');
    confirmResult.next(false);
    expect(cmp.selectedSection()).toBe('general');

    cmp.selectSection('access');
    confirmResult.next(true);
    expect(cmp.selectedSection()).toBe('access');
    expect(cmp.draft.model().name).toBe('Original room');
  });

  it('protects Close, retains the draft on cancel, and closes on discard', async () => {
    const { cmp, close, confirmResult } = await build();
    cmp.draft.form.topic().value.set('Unfinished topic');

    cmp.close();
    confirmResult.next(false);

    expect(close).not.toHaveBeenCalled();
    expect(cmp.draft.model().topic).toBe('Unfinished topic');

    cmp.close();
    confirmResult.next(true);
    expect(close).toHaveBeenCalledWith(false);
  });

  it('opens an explicit mobile General shortcut directly', async () => {
    const { cmp } = await build({ compact: true, initialSection: 'general' });
    expect(cmp.directoryVisible()).toBe(false);
    expect(cmp.selectedSection()).toBe('general');
    expect(cmp.requestExternalDismiss()).toBe(false);
    expect(cmp.directoryVisible()).toBe(true);
  });

  it('opens the mobile directory and uses Back to return after choosing General', async () => {
    const { cmp } = await build({ compact: true });

    expect(cmp.directoryVisible()).toBe(true);
    cmp.selectSection('general');
    expect(cmp.directoryVisible()).toBe(false);
    expect(cmp.requestExternalDismiss()).toBe(false);
    expect(cmp.directoryVisible()).toBe(true);
    expect(cmp.requestExternalDismiss()).toBe(true);
  });

  it('requires discard before mobile Back can abandon a dirty section', async () => {
    const { cmp, confirmResult } = await build({ compact: true });
    cmp.selectSection('general');
    cmp.draft.form.name().value.set('Mobile draft');

    expect(cmp.requestExternalDismiss()).toBe(false);
    expect(cmp.directoryVisible()).toBe(false);

    confirmResult.next(true);
    expect(cmp.directoryVisible()).toBe(true);
    expect(cmp.draft.model().name).toBe('Original room');
  });

  it('keeps a dirty field while reconciling an untouched authoritative field', async () => {
    const { cmp, emit } = await build();
    cmp.draft.form.name().value.set('Typed locally');

    emit(
      roomSnapshot({
        identity: {
          name: 'Remote name',
          topic: 'Remote topic',
        },
      }),
    );

    expect(cmp.draft.model()).toMatchObject({
      name: 'Typed locally',
      topic: 'Remote topic',
    });
  });

  it('shows an ordinary read-only Room detail as a selectable value with its reason', async () => {
    const { container } = await build({
      initial: roomSnapshot({ permissions: { name: DENIED } }),
    });

    expect(
      container.querySelector('[data-testid="room-settings-name"]')?.tagName,
    ).toBe('P');
    expect(
      container.querySelector('[data-testid="room-settings-name"]')
        ?.textContent,
    ).toContain('Original room');
    expect(container.textContent).toContain(DENIED_TEXT);
    expect(
      container.querySelector('[data-testid="room-settings-topic"]')?.tagName,
    ).toBe('TEXTAREA');
    expect(
      container.querySelector('[data-testid="room-settings-general-actions"]'),
    ).toBeNull();
  });

  it('keeps a permission-blocked Room draft readable and discardable', async () => {
    const { cmp, container, emit, fixture } = await build();
    cmp.draft.form.name().value.set('Keep this');

    emit(
      roomSnapshot({
        permissions: { name: DENIED, topic: DENIED, avatar: DENIED },
      }),
    );

    expect(cmp.draft.model().name).toBe('Keep this');
    const name = container.querySelector<HTMLInputElement>(
      '[data-testid="room-settings-name"]',
    );
    expect(name?.readOnly).toBe(true);
    expect(name?.disabled).toBe(false);
    expect(container.textContent).toContain(
      'This unsaved Name edit is now read-only.',
    );
    expect(
      container
        .querySelector('[data-testid="room-settings-save"]')
        ?.getAttribute('aria-disabled'),
    ).toBe('true');
    container
      .querySelector<HTMLButtonElement>('[data-testid="room-settings-discard"]')
      ?.click();
    await fixture.whenStable();
    expect(cmp.draft.model().name).toBe('Original room');
    expect(
      container.querySelector('[data-testid="room-settings-general-actions"]'),
    ).toBeNull();
  });

  it('retains drafts with an explanation when the opening Account signs out', async () => {
    const { cmp, container, emit } = await build();
    cmp.draft.form.topic().value.set('Keep after sign-out');

    emit(
      roomSnapshot({
        availability: 'account-unavailable',
        openingAccountActive: false,
        identity: { name: '', topic: '', avatarMxc: null },
        encrypted: null,
        permissions: {
          name: DENIED,
          topic: DENIED,
          avatar: DENIED,
          joinRule: DENIED,
          history: DENIED,
          aliases: DENIED,
        },
      }),
    );

    expect(cmp.draft.model().topic).toBe('Keep after sign-out');
    expect(cmp.draft.snapshot()).toMatchObject({
      identity: {
        name: 'Original room',
        topic: 'Original topic',
        avatarMxc: 'mxc://hs/room',
      },
      encrypted: true,
    });
    expect(cmp.draft.permissions().name).toEqual(DENIED);
    const topic = container.querySelector<HTMLTextAreaElement>(
      '[data-testid="room-settings-topic"]',
    );
    expect(topic?.readOnly).toBe(true);
    expect(topic?.disabled).toBe(false);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      'This account is no longer available. Your unfinished edits are still here.',
    );

    emit(roomSnapshot({ availability: 'room-unavailable' }));

    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      'This room is no longer joined for this account. Your unfinished edits are still here.',
    );
  });

  it('commits successful fields, retains failures, and retries only what remains', async () => {
    const setName = vi.fn(() => of(undefined));
    const setTopic = vi
      .fn<() => Observable<void>>()
      .mockReturnValueOnce(throwError(() => new Error('rejected')))
      .mockReturnValueOnce(of(undefined));
    const { cmp } = await build({ setName, setTopic });
    cmp.draft.form.name().value.set('New name');
    cmp.draft.form.topic().value.set('New topic');

    cmp.draft.saveGeneral();

    expect(cmp.draft.generalFeedback()?.message).toContain('Topic');
    expect(cmp.draft.generalDirty()).toBe(true);

    cmp.draft.saveGeneral();

    expect(setName).toHaveBeenCalledTimes(1);
    expect(setTopic).toHaveBeenCalledTimes(2);
    expect(cmp.draft.generalDirty()).toBe(false);
  });

  it('does not erase typing entered while a save response is late', async () => {
    const completion = new Subject<void>();
    const setName = vi.fn(() => completion.asObservable());
    const { cmp } = await build({ setName });
    cmp.draft.form.name().value.set('Submitted name');

    cmp.draft.saveGeneral();
    cmp.draft.form.name().value.set('Typed after submit');
    completion.next();
    completion.complete();

    expect(cmp.draft.model().name).toBe('Typed after submit');
    expect(cmp.draft.generalDirty()).toBe(true);
  });

  it('keeps Access reachable and exact-targeted', async () => {
    const { cmp, fixture, setJoinRule } = await build();
    cmp.selectSection('access');
    fixture.detectChanges();
    await fixture.whenStable();

    cmp.draft.form.joinRule().value.set(JoinRule.Public);
    cmp.draft.saveAccess();

    expect(
      fixture.nativeElement.querySelector(
        '[data-testid="room-settings-panel-access"]',
      ),
    ).not.toBeNull();
    expect(setJoinRule).toHaveBeenCalledWith(TARGET, JoinRule.Public, []);
  });

  it('shows member policy explanations without an unusable Access footer', async () => {
    const { cmp, fixture, container } = await build({
      initial: roomSnapshot({
        access: {
          joinRule: JoinRule.Public,
          historyVisibility: HistoryVisibility.Joined,
        },
        permissions: { joinRule: DENIED, history: DENIED },
      }),
    });

    cmp.selectSection('access');
    await fixture.whenStable();

    expect(
      container.querySelector('[data-testid="room-settings-join-rule"]'),
    ).toHaveTextContent('Anyone can join');
    expect(
      container.querySelector('[data-testid="room-settings-history"]'),
    ).toHaveTextContent('Members — since they joined');
    expect(container.textContent).toContain(DENIED_TEXT);
    expect(
      container.querySelector('[data-testid="room-settings-access-actions"]'),
    ).toBeNull();
  });

  it('keeps unfamiliar Room history readable', async () => {
    const unfamiliar = 'org.example.archive' as HistoryVisibility;
    const { cmp } = await build({
      initial: roomSnapshot({
        access: { historyVisibility: unfamiliar },
      }),
    });

    expect(cmp.draft.historyOptions()).toContainEqual({
      value: unfamiliar,
      label: 'Server value (org.example.archive)',
      testId: 'history-org.example.archive',
    });
  });

  it('keeps an unfamiliar Room join rule readable without rewriting it', async () => {
    const unfamiliar = 'org.example.approval' as JoinRule;
    const { cmp, setJoinRule } = await build({
      initial: roomSnapshot({ access: { joinRule: unfamiliar } }),
    });

    expect(cmp.draft.joinRuleOptions()).toContainEqual({
      value: unfamiliar,
      label: 'Server value (org.example.approval)',
      testId: 'join-rule-org.example.approval',
    });
    cmp.draft.saveAccess();
    expect(setJoinRule).not.toHaveBeenCalled();
  });

  it('offers Anyone can ask to join from version 7', async () => {
    const { cmp } = await build({
      initial: roomSnapshot({ supportsKnock: true }),
    });
    expect(testIds(cmp)).toContain('join-rule-knock');
  });

  it('leaves Anyone can ask to join out below version 7', async () => {
    const { cmp } = await build();
    expect(testIds(cmp)).not.toContain('join-rule-knock');
  });

  it('offers Space members can join, others can ask with a parent space on version 10', async () => {
    const { cmp } = await build({
      initial: roomSnapshot({ supportsKnockRestricted: true }),
    });
    expect(testIds(cmp)).toContain('join-rule-knock_restricted');
  });

  it('leaves Space members can join, others can ask out below version 10', async () => {
    const { cmp } = await build();
    expect(testIds(cmp)).not.toContain('join-rule-knock_restricted');
  });

  it('leaves Space members can join, others can ask out without a parent space', async () => {
    const { cmp } = await build({
      initial: roomSnapshot({ supportsKnockRestricted: true }),
      parentSpaces: [],
    });
    expect(testIds(cmp)).not.toContain('join-rule-knock_restricted');
  });

  it('shows the space picker and its no-space guard for knock_restricted', async () => {
    const { cmp } = await build({
      initial: roomSnapshot({ supportsKnockRestricted: true }),
    });
    cmp.draft.form.joinRule().value.set(KNOCK_RESTRICTED);
    cmp.draft.toggleSpace('!space:hs', false);

    expect(cmp.draft.showSpaceChoices()).toBe(true);
    expect(cmp.draft.noSpaceChosen()).toBe(true);
  });

  it('saves knock_restricted with the chosen spaces', async () => {
    const { cmp, setJoinRule } = await build({
      initial: roomSnapshot({ supportsKnockRestricted: true }),
    });
    cmp.draft.form.joinRule().value.set(KNOCK_RESTRICTED);

    cmp.draft.saveAccess();

    expect(setJoinRule).toHaveBeenCalledWith(TARGET, KNOCK_RESTRICTED, [
      '!space:hs',
    ]);
  });

  it('keeps an unsupported current knock rule as the current choice', async () => {
    const { cmp } = await build({
      initial: roomSnapshot({
        access: { joinRule: JoinRule.Knock },
        supportsKnock: false,
      }),
    });
    expect(testIds(cmp)).toContain('join-rule-knock');
  });

  it('blocks a restricted rule until an allowed Space is selected', async () => {
    const { cmp, setJoinRule } = await build({ parentSpaces: [] });
    cmp.draft.form.joinRule().value.set(JoinRule.Restricted);

    cmp.draft.saveAccess();

    expect(cmp.draft.noSpaceChosen()).toBe(true);
    expect(setJoinRule).not.toHaveBeenCalled();
  });

  it('saves an authorized history change despite an unrelated invalid restricted rule', async () => {
    const { cmp, setJoinRule, setHistoryVisibility } = await build({
      initial: roomSnapshot({
        access: { joinRule: JoinRule.Restricted, allowedSpaceIds: [] },
        permissions: { joinRule: DENIED, history: ALLOWED },
      }),
    });
    cmp.draft.form
      .historyVisibility()
      .value.set(HistoryVisibility.WorldReadable);

    cmp.draft.saveAccess();

    expect(cmp.draft.noSpaceChosen()).toBe(false);
    expect(setJoinRule).not.toHaveBeenCalled();
    expect(setHistoryVisibility).toHaveBeenCalledWith(
      TARGET,
      HistoryVisibility.WorldReadable,
    );
  });

  it('preserves unlisted allowed Spaces while changing the visible selection', async () => {
    const { cmp, setJoinRule } = await build({
      initial: roomSnapshot({
        access: {
          joinRule: JoinRule.Restricted,
          allowedSpaceIds: ['!space:hs', '!unlisted:hs'],
        },
      }),
    });
    cmp.draft.toggleSpace('!space:hs', false);

    cmp.draft.saveAccess();

    expect(cmp.draft.unlistedAllowedSpaceCount()).toBe(1);
    expect(setJoinRule).toHaveBeenCalledWith(TARGET, JoinRule.Restricted, [
      '!unlisted:hs',
    ]);
  });

  it('keeps an Access draft when permission disappears live', async () => {
    const { cmp, fixture, container, emit, setJoinRule } = await build();
    cmp.selectSection('access');
    cmp.draft.form.joinRule().value.set(JoinRule.Public);

    emit(
      roomSnapshot({
        permissions: {
          joinRule: DENIED,
          history: DENIED,
          guestAccess: DENIED,
          serverAcl: DENIED,
        },
      }),
    );
    await fixture.whenStable();

    expect(cmp.draft.model().joinRule).toBe(JoinRule.Public);
    expect(cmp.draft.form.joinRule().disabled()).toBe(true);
    expect(container.textContent).toContain(DENIED_TEXT);
    expect(
      container
        .querySelector('[data-testid="room-settings-save"]')
        ?.getAttribute('aria-disabled'),
    ).toBe('true');
    cmp.draft.saveAccess();
    expect(setJoinRule).not.toHaveBeenCalled();
  });

  it('reconciles untouched Room policy without overwriting a related draft', async () => {
    const { cmp, emit, setJoinRule, setHistoryVisibility } = await build();
    cmp.draft.form.joinRule().value.set(JoinRule.Public);

    emit(
      roomSnapshot({
        access: { historyVisibility: HistoryVisibility.WorldReadable },
      }),
    );

    expect(cmp.draft.model()).toMatchObject({
      joinRule: JoinRule.Public,
      historyVisibility: HistoryVisibility.WorldReadable,
    });
    cmp.draft.saveAccess();
    expect(setJoinRule).toHaveBeenCalledWith(TARGET, JoinRule.Public, []);
    expect(setHistoryVisibility).not.toHaveBeenCalled();
  });

  it('commits one Room policy field and retries only the failed field', async () => {
    const setJoinRule = vi.fn(() => of(undefined));
    const setHistoryVisibility = vi
      .fn<() => Observable<void>>()
      .mockReturnValueOnce(throwError(() => new Error('rejected')))
      .mockReturnValueOnce(of(undefined));
    const { cmp } = await build({ setJoinRule, setHistoryVisibility });
    cmp.draft.form.joinRule().value.set(JoinRule.Public);
    cmp.draft.form
      .historyVisibility()
      .value.set(HistoryVisibility.WorldReadable);

    cmp.draft.saveAccess();
    expect(cmp.draft.accessFeedback()?.message).toContain('still unsaved');
    cmp.draft.saveAccess();

    expect(setJoinRule).toHaveBeenCalledTimes(1);
    expect(setHistoryVisibility).toHaveBeenCalledTimes(2);
    expect(cmp.draft.accessDirty()).toBe(false);
  });

  it('offers Bridges only for a room that has a bridge', async () => {
    const { cmp, fixture, container, emit } = await build();
    const tab = () =>
      container.querySelector('[data-testid="room-settings-tab-bridges"]');
    expect(tab()).toBeNull();

    emit(roomSnapshot({ bridges: { listed: [BRIDGE], unlistedCount: 0 } }));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(tab()).not.toBeNull();

    cmp.selectSection('bridges');
    await fixture.whenStable();
    expect(container.querySelector('h1')?.textContent?.trim()).toBe('Bridges');
    expect(
      container.querySelector('[data-testid="room-settings-panel-bridges"]')
        ?.textContent,
    ).toContain('Libera Chat');
  });

  it('returns to General when the last bridge is removed', async () => {
    const { cmp, fixture, container, emit } = await build({
      initial: roomSnapshot({
        bridges: { listed: [BRIDGE], unlistedCount: 0 },
      }),
    });
    cmp.selectSection('bridges');
    await fixture.whenStable();

    emit(roomSnapshot());
    await fixture.whenStable();
    fixture.detectChanges();

    expect(container.querySelector('trn-room-settings-bridges')).toBeNull();
    expect(container.querySelector('h1')?.textContent?.trim()).toBe('General');
  });

  it('offers Let guests join only while anyone can join', async () => {
    const { cmp, fixture } = await build();
    cmp.selectSection('access');
    await fixture.whenStable();

    expect(
      screen.queryByRole('checkbox', { name: 'Let guests join' }),
    ).toBeNull();

    cmp.draft.form.joinRule().value.set(JoinRule.Public);
    await fixture.whenStable();

    expect(
      screen.getByRole('checkbox', { name: 'Let guests join' }),
    ).not.toBeChecked();
  });

  it('saves a guest access change to the opening Account and Room', async () => {
    const { cmp, fixture, setGuestAccess, setJoinRule } = await build({
      initial: roomSnapshot({ access: { joinRule: JoinRule.Public } }),
    });
    cmp.selectSection('access');
    await fixture.whenStable();

    screen.getByRole('checkbox', { name: 'Let guests join' }).click();
    await fixture.whenStable();

    expect(cmp.draft.accessDirty()).toBe(true);
    cmp.draft.saveAccess();

    expect(setGuestAccess).toHaveBeenCalledWith(TARGET, GuestAccess.CanJoin);
    expect(setJoinRule).not.toHaveBeenCalled();
    expect(cmp.draft.accessDirty()).toBe(false);
    expect(cmp.draft.accessFeedback()?.message).toBe('Guest access saved.');
  });

  it('shows Let guests join as on and read-only without the permission', async () => {
    const { cmp, fixture, container, setGuestAccess } = await build({
      initial: roomSnapshot({
        access: {
          joinRule: JoinRule.Public,
          guestAccess: GuestAccess.CanJoin,
        },
        permissions: { guestAccess: DENIED },
      }),
    });
    cmp.selectSection('access');
    await fixture.whenStable();

    const guests = screen.getByRole('checkbox', { name: 'Let guests join' });
    expect(guests).toBeChecked();
    expect(guests).toBeDisabled();
    expect(guests).toHaveAccessibleDescription(DENIED_TEXT);
    expect(container.textContent).toContain(DENIED_TEXT);
    expect(setGuestAccess).not.toHaveBeenCalled();
  });

  it('discards a guest access draft', async () => {
    const { cmp } = await build({
      initial: roomSnapshot({ access: { joinRule: JoinRule.Public } }),
    });

    cmp.draft.setGuestsCanJoin(true);
    expect(cmp.draft.accessDirty()).toBe(true);
    cmp.draft.discardAccess();

    expect(cmp.draft.guestsCanJoin()).toBe(false);
    expect(cmp.draft.accessDirty()).toBe(false);
  });

  it('writes no guest access change once the room stops being open to anyone', async () => {
    const { cmp, setGuestAccess, setJoinRule } = await build({
      initial: roomSnapshot({ access: { joinRule: JoinRule.Public } }),
    });

    cmp.draft.setGuestsCanJoin(true);
    cmp.draft.form.joinRule().value.set(JoinRule.Invite);
    cmp.draft.saveAccess();

    expect(setJoinRule).toHaveBeenCalledWith(TARGET, JoinRule.Invite, []);
    expect(setGuestAccess).not.toHaveBeenCalled();
  });

  it('forgets a guest access draft that was hidden when the section was saved', async () => {
    const { cmp, emit, setGuestAccess } = await build({
      initial: roomSnapshot({ access: { joinRule: JoinRule.Public } }),
    });
    cmp.draft.setGuestsCanJoin(true);
    cmp.draft.form.joinRule().value.set(JoinRule.Invite);
    cmp.draft.saveAccess();

    emit(roomSnapshot({ access: { joinRule: JoinRule.Public } }));

    expect(cmp.draft.guestsCanJoin()).toBe(false);
    expect(cmp.draft.accessDirty()).toBe(false);
    cmp.draft.saveAccess();
    expect(setGuestAccess).not.toHaveBeenCalled();
  });

  it('keeps a guest access draft unsaved when the permission is lost', async () => {
    const { cmp, fixture, emit, setGuestAccess } = await build({
      initial: roomSnapshot({ access: { joinRule: JoinRule.Public } }),
    });
    cmp.selectSection('access');
    cmp.draft.setGuestsCanJoin(true);

    emit(
      roomSnapshot({
        access: { joinRule: JoinRule.Public },
        permissions: { guestAccess: DENIED },
      }),
    );
    await fixture.whenStable();

    const guests = screen.getByRole('checkbox', { name: 'Let guests join' });
    expect(guests).toBeChecked();
    expect(guests).toBeDisabled();
    cmp.draft.saveAccess();
    expect(setGuestAccess).not.toHaveBeenCalled();
    expect(cmp.draft.accessFeedback()?.message).toBe(
      'Guest access could not be saved with your current permissions. Your edits are still here.',
    );
  });

  it('keeps a guest access draft while an untouched policy reconciles', async () => {
    const { cmp, emit } = await build({
      initial: roomSnapshot({ access: { joinRule: JoinRule.Public } }),
    });
    cmp.draft.setGuestsCanJoin(true);

    emit(
      roomSnapshot({
        access: {
          joinRule: JoinRule.Public,
          historyVisibility: HistoryVisibility.Joined,
        },
      }),
    );

    expect(cmp.draft.guestsCanJoin()).toBe(true);
    expect(cmp.draft.model().historyVisibility).toBe(HistoryVisibility.Joined);
  });

  it("lists Emoji after Widgets for members who may change the room's emoji", async () => {
    const { cmp, fixture, container } = await build();
    const tabs = [
      ...container.querySelectorAll('[data-testid^="room-settings-tab-"]'),
    ].map((tab) => tab.getAttribute('data-testid'));
    expect(tabs.indexOf('room-settings-tab-emoji')).toBe(
      tabs.indexOf('room-settings-tab-widgets') + 1,
    );

    cmp.selectSection('emoji');
    await fixture.whenStable();
    expect(container.querySelector('h1')?.textContent?.trim()).toBe('Emoji');
    expect(container.querySelector('trn-room-settings-emoji')).not.toBeNull();
  });

  it("hides Emoji from members who may not change the room's emoji", async () => {
    const { container } = await build({
      initial: roomSnapshot({ permissions: { imagePack: DENIED } }),
    });
    expect(
      container.querySelector('[data-testid="room-settings-tab-emoji"]'),
    ).toBeNull();
  });

  it('returns to General when the power to change emoji is lost', async () => {
    const { cmp, fixture, container, emit } = await build();
    cmp.selectSection('emoji');
    await fixture.whenStable();
    const panel = container.querySelector<HTMLElement>(
      '[data-testid="room-settings-panel-emoji"]',
    )!;
    panel.tabIndex = -1;
    panel.focus();

    emit(roomSnapshot({ permissions: { imagePack: DENIED } }));
    await fixture.whenStable();
    fixture.detectChanges();

    expect(container.querySelector('trn-room-settings-emoji')).toBeNull();
    expect(container.querySelector('h1')?.textContent?.trim()).toBe('General');
    expect(document.activeElement).toBe(container.querySelector('h1'));
  });

  it('keeps the mobile directory open when the power to change emoji is lost', async () => {
    const { cmp, fixture, container, emit } = await build({ compact: true });
    cmp.selectSection('emoji');
    cmp.showDirectory();
    await fixture.whenStable();
    expect(cmp.directoryVisible()).toBe(true);
    container
      .querySelector<HTMLElement>('[data-testid="room-settings-tab-emoji"]')!
      .focus();

    emit(roomSnapshot({ permissions: { imagePack: DENIED } }));
    await fixture.whenStable();
    fixture.detectChanges();

    expect(cmp.directoryVisible()).toBe(true);
    expect(cmp.selectedSection()).toBe('general');
    expect(document.activeElement).toBe(
      container.querySelector('[data-testid="room-settings-tab-general"]'),
    );
  });

  it('keeps Room addresses reachable in their own section', async () => {
    const { cmp, fixture, container, emit } = await build();

    cmp.selectSection('addresses');
    await fixture.whenStable();

    expect(
      container.querySelector('[data-testid="room-settings-panel-addresses"]'),
    ).not.toBeNull();
    expect(container.querySelector('trn-room-aliases')).not.toBeNull();
    expect(
      container.querySelector('[data-testid="room-settings-panel-access"]'),
    ).toBeNull();

    emit(roomSnapshot({ openingAccountActive: false }));
    expect(container.querySelector('trn-room-aliases')).not.toBeNull();
  });

  it('offers the room directory listing under Addresses', async () => {
    const { cmp, fixture, container } = await build();
    cmp.selectSection('addresses');
    await fixture.whenStable();

    expect(
      container.querySelector('[data-testid="room-settings-directory-listing"]')
        ?.textContent,
    ).toContain("List in hs's room directory");
  });

  it('leaves the room directory listing out of a DM', async () => {
    const { cmp, fixture, container } = await build({ direct: true });
    cmp.selectSection('addresses');
    await fixture.whenStable();

    expect(container.querySelector('trn-room-aliases')).not.toBeNull();
    expect(
      container.querySelector(
        '[data-testid="room-settings-directory-listing"]',
      ),
    ).toBeNull();
  });

  it('shows Advanced last and hands Open room back to the opener', async () => {
    const { cmp, fixture, container, close } = await build({
      initial: roomSnapshot({
        advanced: { ...ADVANCED, successor: '!next:hs' },
      }),
    });

    cmp.selectSection('advanced');
    await fixture.whenStable();

    expect(cmp.sectionTitle()).toBe('Advanced');
    expect(
      container.querySelector('[data-testid="room-advanced-room-id"]')
        ?.textContent,
    ).toContain(TARGET.roomId);
    container
      .querySelector<HTMLButtonElement>(
        '[aria-label="Open room that replaced this"]',
      )
      ?.click();
    expect(close).toHaveBeenCalledWith({
      accountId: TARGET.accountId,
      roomId: '!next:hs',
    });
  });

  it('opens the upgraded room for the opening Account', async () => {
    const { cmp, fixture, container, close } = await build({
      capabilities: {
        defaultRoomVersion: '11',
        roomVersions: { '10': 'stable', '11': 'stable' },
        canChangePassword: null,
      },
      upgradeResult: {
        newRoomId: '!upgraded:hs',
        invited: [],
        inviteFailed: [],
        relinked: [],
        relinkFailed: [],
        skippedSpaces: [],
      },
    });

    cmp.selectSection('advanced');
    await fixture.whenStable();
    container
      .querySelector<HTMLButtonElement>('[data-testid="room-advanced-upgrade"]')
      ?.click();

    expect(close).toHaveBeenCalledWith({
      accountId: TARGET.accountId,
      roomId: '!upgraded:hs',
    });
  });

  it('keeps Widgets attached to the opening Account after the active Account changes', async () => {
    const { cmp, fixture, container, emit, connectWidgets } = await build();
    emit(roomSnapshot({ openingAccountActive: false }));

    cmp.selectSection('widgets');
    await fixture.whenStable();

    expect(container.querySelector('trn-room-widgets')).not.toBeNull();
    expect(connectWidgets).toHaveBeenCalledWith(TARGET);
  });

  it('guards section navigation that would discard an unfinished widget draft', async () => {
    const { cmp, fixture, container, confirm, confirmResult } = await build({
      canManageWidgets: true,
    });
    cmp.selectSection('widgets');
    await fixture.whenStable();
    const name = container.querySelector<HTMLInputElement>(
      '[data-testid="room-widget-create-name"]',
    );
    expect(name).not.toBeNull();
    name!.value = 'Unfinished board';
    name!.dispatchEvent(new Event('input', { bubbles: true }));
    await fixture.whenStable();

    cmp.selectSection('general');
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({ header: 'Discard room settings changes?' }),
    );
    confirmResult.next(false);
    await fixture.whenStable();
    expect(cmp.selectedSection()).toBe('widgets');
    expect(name?.value).toBe('Unfinished board');

    cmp.selectSection('general');
    confirmResult.next(true);
    await fixture.whenStable();
    expect(cmp.selectedSection()).toBe('general');
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  TestBed.resetTestingModule();
});
