import {
  DestroyRef,
  Injectable,
  computed,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { disabled, form } from '@angular/forms/signals';
import { TrnToastService } from '@trinity/components/overlay';
import {
  GuestAccess,
  HistoryVisibility,
  JoinRule,
  KNOCK_RESTRICTED,
  RoomSettingsService,
  type RoomSettingsSnapshot,
  type RoomSettingsTarget,
  takesAllowList,
} from '@trinity/data-access/room-administration';
import { DateTimeFormatService } from '@trinity/platform-native';
import {
  sectionSaver,
  type FieldWrite,
  type SettingsFeedback,
} from '../shared/save-fields';
import { applyRoomBasicsGates } from '../shared/room-basics-form';
import { roomsTranslator } from '../shared/rooms-translator';
import {
  type AccessBaseline,
  deniedRoomSettings,
  type GeneralBaseline,
  JOIN_RULE_OPTIONS,
  type KeyedOption,
  ROOM_HISTORY_OPTIONS,
  type RoomSettingsModel,
  sameMembers,
  withCurrentHistory,
  withCurrentRule,
} from './room-settings-draft.models';
import { RoomSettingsServerAclDraftService } from './room-settings-server-acl-draft.service';
import type { ParentSpace } from './room-settings.models';

/** Owns Room-settings drafts independently of Workspace and authoritative sync updates. */
@Injectable()
export class RoomSettingsDraftService {
  private readonly settings = inject(RoomSettingsService);
  private readonly toast = inject(TrnToastService);
  private readonly dateTime = inject(DateTimeFormatService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly translate = roomsTranslator('roomSettings');
  private readonly target = signal<RoomSettingsTarget | null>(null);
  private readonly parentSpaces = signal<readonly ParentSpace[]>([]);
  private readonly generalBaseline = signal<GeneralBaseline>({
    name: '',
    topic: '',
  });
  private readonly accessBaseline = signal<AccessBaseline>({
    joinRule: JoinRule.Invite,
    historyVisibility: HistoryVisibility.Shared,
    guestAccess: GuestAccess.Forbidden,
    allowedSpaceIds: [],
  });
  private readonly checkedSpaces = signal<ReadonlySet<string>>(new Set());
  private started = false;

  private readonly snapshotState = signal<RoomSettingsSnapshot | null>(null);
  private readonly modelState = signal<RoomSettingsModel>({
    name: '',
    topic: '',
    joinRule: JoinRule.Invite,
    historyVisibility: HistoryVisibility.Shared,
    guestAccess: GuestAccess.Forbidden,
  });
  private readonly savingState = signal<'general' | 'access' | null>(null);
  private readonly generalFeedbackState = signal<SettingsFeedback | null>(null);
  private readonly accessFeedbackState = signal<SettingsFeedback | null>(null);
  private readonly saveSection = sectionSaver({
    emptyLabelKey: 'roomSettings.fields.roomDetails',
    translate: (key, params) => this.translate()(key, params),
    destroyRef: this.destroyRef,
    locales: () => this.dateTime.prefs().locales,
    toast: this.toast,
    saving: this.savingState,
    feedback: {
      general: this.generalFeedbackState,
      access: this.accessFeedbackState,
    },
  });

  readonly serverAcl = inject(RoomSettingsServerAclDraftService);
  readonly snapshot = this.snapshotState.asReadonly();
  readonly model = this.modelState.asReadonly();
  readonly saving = this.savingState.asReadonly();
  readonly generalFeedback = this.generalFeedbackState.asReadonly();
  readonly accessFeedback = this.accessFeedbackState.asReadonly();

  readonly permissions = computed(
    () =>
      this.snapshot()?.permissions ??
      deniedRoomSettings('roomPermission.roomSettingsUnavailable'),
  );
  readonly targetAvailable = computed(
    () => this.snapshot()?.availability === 'available',
  );
  readonly targetUnavailableReason = computed(() => {
    const availability = this.snapshot()?.availability;
    if (availability === 'account-unavailable') {
      return this.translate()('roomSettings.room.accountUnavailable');
    }
    if (availability === 'room-unavailable') {
      return this.translate()('roomSettings.room.notJoined');
    }
    return null;
  });
  readonly openingAccountActive = computed(
    () => this.snapshot()?.openingAccountActive ?? false,
  );
  readonly mayEditName = computed(
    () => this.targetAvailable() && this.permissions().name.available,
  );
  readonly mayEditTopic = computed(
    () => this.targetAvailable() && this.permissions().topic.available,
  );
  readonly mayEditAvatar = computed(
    () => this.targetAvailable() && this.permissions().avatar.available,
  );
  readonly mayEditJoinRule = computed(
    () => this.targetAvailable() && this.permissions().joinRule.available,
  );
  readonly mayEditHistory = computed(
    () => this.targetAvailable() && this.permissions().history.available,
  );
  readonly mayEditGuestAccess = computed(
    () => this.targetAvailable() && this.permissions().guestAccess.available,
  );
  readonly mayEditAccess = computed(
    () =>
      this.mayEditJoinRule() ||
      this.mayEditHistory() ||
      this.mayEditGuestAccess() ||
      this.serverAcl.mayEdit(),
  );
  /** Guest access only matters where anyone can join, so it is offered only there. */
  readonly showGuestAccess = computed(
    () => this.model().joinRule === JoinRule.Public,
  );
  readonly guestsCanJoin = computed(
    () => this.model().guestAccess === GuestAccess.CanJoin,
  );

  readonly form = form(this.modelState, (path) => {
    applyRoomBasicsGates(path, {
      canEditName: this.mayEditName,
      canEditTopic: this.mayEditTopic,
      canEditJoinRule: this.mayEditJoinRule,
    });
    disabled(path.historyVisibility, { when: () => !this.mayEditHistory() });
  });
  readonly generalDirty = computed(() => {
    const model = this.model();
    const baseline = this.generalBaseline();
    return (
      model.name.trim() !== baseline.name ||
      model.topic.trim() !== baseline.topic
    );
  });
  readonly nameHasPermissionBlockedEdit = computed(
    () =>
      !this.mayEditName() &&
      this.model().name.trim() !== this.generalBaseline().name,
  );
  readonly topicHasPermissionBlockedEdit = computed(
    () =>
      !this.mayEditTopic() &&
      this.model().topic.trim() !== this.generalBaseline().topic,
  );
  readonly accessDirty = computed(() => {
    const model = this.model();
    const baseline = this.accessBaseline();
    return (
      this.joinRuleChanged() ||
      model.historyVisibility !== baseline.historyVisibility ||
      this.guestAccessChanged() ||
      this.serverAcl.dirty()
    );
  });
  readonly dirty = computed(() => this.generalDirty() || this.accessDirty());
  readonly generalHasWritableChanges = computed(() => {
    const model = this.model();
    const baseline = this.generalBaseline();
    return (
      (this.mayEditName() && model.name.trim() !== baseline.name) ||
      (this.mayEditTopic() && model.topic.trim() !== baseline.topic)
    );
  });
  readonly accessHasWritableChanges = computed(() => {
    const model = this.model();
    const baseline = this.accessBaseline();
    return (
      (this.mayEditJoinRule() && this.joinRuleChanged()) ||
      (this.mayEditHistory() &&
        model.historyVisibility !== baseline.historyVisibility) ||
      (this.mayEditGuestAccess() && this.guestAccessChanged()) ||
      (this.serverAcl.mayEdit() && this.serverAcl.dirty())
    );
  });

  readonly generalSaveUnavailableReason = computed(() => {
    if (this.targetUnavailableReason()) return this.targetUnavailableReason();
    if (!this.mayEditName() && !this.mayEditTopic()) {
      return this.translate()('roomSettings.room.roleCannotChangeDetails');
    }
    return null;
  });
  readonly accessSaveUnavailableReason = computed(() => {
    if (this.targetUnavailableReason()) return this.targetUnavailableReason();
    if (!this.mayEditAccess()) {
      return this.translate()('roomSettings.room.roleCannotChangeAccess');
    }
    return null;
  });

  readonly joinRuleOptions = computed(() => {
    const spaces = this.parentSpaces();
    const translate = this.translate();
    const options: KeyedOption<JoinRule>[] = [...JOIN_RULE_OPTIONS];
    if (this.snapshot()?.supportsKnock) {
      options.splice(1, 0, {
        value: JoinRule.Knock,
        labelKey: 'roomSettings.access.anyoneCanAsk',
      });
    }
    if (spaces.length > 0 && this.snapshot()?.supportsRestricted) {
      options.push({
        value: JoinRule.Restricted,
        labelKey: 'roomSettings.access.spaceMembersCanJoin',
      });
    }
    if (spaces.length > 0 && this.snapshot()?.supportsKnockRestricted) {
      options.push({
        value: KNOCK_RESTRICTED,
        labelKey: 'roomSettings.access.spaceMembersOrAsk',
      });
    }
    return withCurrentRule(options, this.model().joinRule).map(
      ({ value, labelKey, labelParams }) => ({
        value,
        label: translate(labelKey, labelParams),
        testId: `join-rule-${value}`,
      }),
    );
  });
  readonly historyOptions = computed(() => {
    const translate = this.translate();
    return withCurrentHistory(
      ROOM_HISTORY_OPTIONS,
      this.model().historyVisibility,
    ).map(({ value, labelKey, labelParams, testId }) => ({
      value,
      label: translate(labelKey, labelParams),
      testId,
    }));
  });
  readonly showSpaceChoices = computed(
    () =>
      takesAllowList(this.model().joinRule) && this.parentSpaces().length > 0,
  );
  readonly noSpaceChosen = computed(
    () =>
      this.mayEditJoinRule() &&
      this.joinRuleChanged() &&
      takesAllowList(this.model().joinRule) &&
      this.allowToWrite().length === 0,
  );
  readonly unlistedAllowedSpaceCount = computed(() => {
    if (!takesAllowList(this.model().joinRule)) return 0;
    const parentIds = new Set(this.parentSpaces().map(({ id }) => id));
    return this.accessBaseline().allowedSpaceIds.filter(
      (id) => !parentIds.has(id),
    ).length;
  });

  /** False while the checkbox is hidden, so a change nobody can see is never written. */
  private guestAccessChanged(): boolean {
    return (
      this.showGuestAccess() &&
      this.model().guestAccess !== this.accessBaseline().guestAccess
    );
  }

  private joinRuleChanged(): boolean {
    const model = this.model();
    const baseline = this.accessBaseline();
    const allow = takesAllowList(model.joinRule) ? this.allowToWrite() : [];
    return (
      model.joinRule !== baseline.joinRule ||
      !sameMembers(allow, baseline.allowedSpaceIds)
    );
  }

  start(
    target: RoomSettingsTarget,
    parentSpaces: readonly ParentSpace[],
  ): void {
    if (this.started) return;
    this.started = true;
    this.target.set(target);
    this.parentSpaces.set(parentSpaces);
    this.reconcile(this.settings.snapshot(target));
    this.settings
      .observe(target, { withAccountProfile: true })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((snapshot) => this.reconcile(snapshot));
  }

  isSpaceChecked(spaceId: string): boolean {
    return this.checkedSpaces().has(spaceId);
  }

  toggleSpace(spaceId: string, checked: boolean): void {
    this.checkedSpaces.update((current) => {
      const next = new Set(current);
      if (checked) next.add(spaceId);
      else next.delete(spaceId);
      return next;
    });
    this.accessFeedbackState.set(null);
  }

  setGuestsCanJoin(canJoin: boolean): void {
    this.modelState.update((current) => ({
      ...current,
      guestAccess: canJoin ? GuestAccess.CanJoin : GuestAccess.Forbidden,
    }));
    this.accessFeedbackState.set(null);
  }

  discardGeneral(): void {
    const baseline = this.generalBaseline();
    this.modelState.update((current) => ({ ...current, ...baseline }));
    this.generalFeedbackState.set(null);
    this.form().reset();
  }

  discardAccess(): void {
    const baseline = this.accessBaseline();
    this.modelState.update((current) => ({
      ...current,
      joinRule: baseline.joinRule,
      historyVisibility: baseline.historyVisibility,
      guestAccess: baseline.guestAccess,
    }));
    this.seedCheckedSpaces(baseline);
    this.serverAcl.discard();
    this.accessFeedbackState.set(null);
  }

  saveGeneral(): void {
    const target = this.target();
    if (!target || !this.generalDirty()) return;
    const candidate = {
      name: this.model().name.trim(),
      topic: this.model().topic.trim(),
    };
    const baseline = this.generalBaseline();
    const blocked: string[] = [];
    const writes: FieldWrite[] = [];
    if (candidate.name !== baseline.name) {
      if (this.mayEditName()) {
        writes.push({
          field: 'name',
          op: this.settings.setName(target, candidate.name),
        });
      } else {
        blocked.push('name');
      }
    }
    if (candidate.topic !== baseline.topic) {
      if (this.mayEditTopic()) {
        writes.push({
          field: 'topic',
          op: this.settings.setTopic(target, candidate.topic),
        });
      } else {
        blocked.push('topic');
      }
    }
    this.saveSection('general', writes, blocked, (saved) => {
      this.commitGeneral(saved, candidate);
    });
  }

  saveAccess(): void {
    const target = this.target();
    if (!target || !this.accessDirty() || this.noSpaceChosen()) return;
    this.serverAcl.refreshAffectedServers();
    if (this.serverAcl.saveBlocked()) return;
    const model = this.model();
    const baseline = this.accessBaseline();
    const allow = takesAllowList(model.joinRule) ? this.allowToWrite() : [];
    const blocked: string[] = [];
    const writes: FieldWrite[] = [];
    if (
      model.joinRule !== baseline.joinRule ||
      !sameMembers(allow, baseline.allowedSpaceIds)
    ) {
      if (this.mayEditJoinRule()) {
        writes.push({
          field: 'join rule',
          op: this.settings.setJoinRule(target, model.joinRule, allow),
        });
      } else {
        blocked.push('join rule');
      }
    }
    if (model.historyVisibility !== baseline.historyVisibility) {
      if (this.mayEditHistory()) {
        writes.push({
          field: 'history visibility',
          op: this.settings.setHistoryVisibility(
            target,
            model.historyVisibility,
          ),
        });
      } else {
        blocked.push('history visibility');
      }
    }
    if (this.guestAccessChanged()) {
      if (this.mayEditGuestAccess()) {
        writes.push({
          field: 'guest access',
          op: this.settings.setGuestAccess(target, model.guestAccess),
        });
      } else {
        blocked.push('guest access');
      }
    }
    const serverAcl = this.serverAcl.draft();
    const serverAclWrite = this.serverAcl.write(target);
    if (serverAclWrite) writes.push(serverAclWrite);
    else if (this.serverAcl.dirty()) blocked.push('server acl');
    this.saveSection('access', writes, blocked, (saved) => {
      this.commitAccess(saved, model, allow);
      if (saved.has('server acl')) this.serverAcl.commit(serverAcl);
    });
  }

  private commitGeneral(
    saved: ReadonlySet<string>,
    candidate: GeneralBaseline,
  ): void {
    const previous = this.generalBaseline();
    this.generalBaseline.set({
      name: saved.has('name') ? candidate.name : previous.name,
      topic: saved.has('topic') ? candidate.topic : previous.topic,
    });
    this.modelState.update((current) => ({
      ...current,
      name:
        saved.has('name') && current.name.trim() === candidate.name
          ? candidate.name
          : current.name,
      topic:
        saved.has('topic') && current.topic.trim() === candidate.topic
          ? candidate.topic
          : current.topic,
    }));
  }

  private commitAccess(
    saved: ReadonlySet<string>,
    candidate: Pick<
      RoomSettingsModel,
      'joinRule' | 'historyVisibility' | 'guestAccess'
    >,
    allow: readonly string[],
  ): void {
    const previous = this.accessBaseline();
    this.accessBaseline.set({
      joinRule: saved.has('join rule') ? candidate.joinRule : previous.joinRule,
      historyVisibility: saved.has('history visibility')
        ? candidate.historyVisibility
        : previous.historyVisibility,
      guestAccess: saved.has('guest access')
        ? candidate.guestAccess
        : previous.guestAccess,
      allowedSpaceIds: saved.has('join rule')
        ? [...allow]
        : previous.allowedSpaceIds,
    });
  }

  private reconcile(snapshot: RoomSettingsSnapshot): void {
    const hadSnapshot = this.snapshot() !== null;
    const previousGeneral = this.generalBaseline();
    const previousAccess = this.accessBaseline();
    const current = this.model();
    const nameWasDirty = current.name.trim() !== previousGeneral.name;
    const topicWasDirty = current.topic.trim() !== previousGeneral.topic;
    const joinRuleWasDirty =
      current.joinRule !== previousAccess.joinRule ||
      !sameMembers(
        takesAllowList(current.joinRule) ? this.allowToWrite() : [],
        previousAccess.allowedSpaceIds,
      );
    const historyWasDirty =
      current.historyVisibility !== previousAccess.historyVisibility;
    const guestAccessWasDirty = this.guestAccessChanged();
    const previousSnapshot = this.snapshot();
    this.snapshotState.set(
      snapshot.availability !== 'available' && previousSnapshot
        ? {
            ...snapshot,
            identity: previousSnapshot.identity,
            encrypted: previousSnapshot.encrypted,
          }
        : snapshot,
    );
    this.serverAcl.reconcile(snapshot);
    if (snapshot.availability !== 'available') return;

    const nextGeneral: GeneralBaseline = {
      name: snapshot.identity.name,
      topic: snapshot.identity.topic,
    };
    const nextAccess: AccessBaseline = {
      joinRule: snapshot.access.joinRule,
      historyVisibility: snapshot.access.historyVisibility,
      guestAccess: snapshot.access.guestAccess,
      allowedSpaceIds: snapshot.access.allowedSpaceIds,
    };
    this.modelState.set({
      name: hadSnapshot && nameWasDirty ? current.name : nextGeneral.name,
      topic: hadSnapshot && topicWasDirty ? current.topic : nextGeneral.topic,
      joinRule:
        hadSnapshot && joinRuleWasDirty
          ? current.joinRule
          : nextAccess.joinRule,
      historyVisibility:
        hadSnapshot && historyWasDirty
          ? current.historyVisibility
          : nextAccess.historyVisibility,
      guestAccess:
        hadSnapshot && guestAccessWasDirty
          ? current.guestAccess
          : nextAccess.guestAccess,
    });
    this.generalBaseline.set(nextGeneral);
    this.accessBaseline.set(nextAccess);
    if (!hadSnapshot || !joinRuleWasDirty) this.seedCheckedSpaces(nextAccess);
  }

  private seedCheckedSpaces(access: AccessBaseline): void {
    const parentIds = this.parentSpaces().map((space) => space.id);
    this.checkedSpaces.set(
      takesAllowList(access.joinRule)
        ? new Set(access.allowedSpaceIds.filter((id) => parentIds.includes(id)))
        : new Set(parentIds),
    );
  }

  private allowToWrite(): string[] {
    const parents = this.parentSpaces();
    const parentIds = new Set(parents.map((space) => space.id));
    const preserved = this.accessBaseline().allowedSpaceIds.filter(
      (id) => !parentIds.has(id),
    );
    const ticked = parents
      .filter((space) => this.checkedSpaces().has(space.id))
      .map((space) => space.id);
    return [...preserved, ...ticked];
  }
}
