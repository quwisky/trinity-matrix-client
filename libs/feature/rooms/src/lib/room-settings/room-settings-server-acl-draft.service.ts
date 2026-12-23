import { Injectable, computed, inject, signal } from '@angular/core';
import { form } from '@angular/forms/signals';
import {
  RoomServerAclService,
  isValidServerAclEntry,
  serverAclForWrite,
  type ActionAvailability,
  type CurrentRoomServerAcl,
  type RoomServerAcl,
  type RoomSettingsSnapshot,
  type RoomSettingsTarget,
} from '@trinity/data-access/room-administration';
import type { FieldWrite } from '../shared/save-fields';
import { sameMembers } from './room-settings-draft.models';

export type ServerAclList = 'deny' | 'allow';
export type ServerAclEntryError = 'invalid' | 'duplicate';

const NO_ENTRY_ERRORS: Readonly<
  Record<ServerAclList, ServerAclEntryError | null>
> = { deny: null, allow: null };

const UNREAD: CurrentRoomServerAcl = {
  allow: ['*'],
  deny: [],
  allowIpLiterals: true,
  truncated: false,
};

/**
 * The staged server ACL of Room settings › Access. It is saved with the rest of that section,
 * so {@link RoomSettingsDraftService} drives its reconcile, discard, write and commit.
 */
@Injectable()
export class RoomSettingsServerAclDraftService {
  private readonly acl = inject(RoomServerAclService);
  private readonly target = signal<RoomSettingsTarget | null>(null);
  private readonly permission = signal<ActionAvailability>({
    available: false,
    reasonKey: null,
  });
  private readonly baseline = signal<CurrentRoomServerAcl>(UNREAD);
  private readonly draftState = signal<RoomServerAcl>(UNREAD);
  private readonly confirmedState = signal(false);
  private readonly entryErrorState = signal(NO_ENTRY_ERRORS);
  private readonly newEntries = signal({ deny: '', allow: '' });

  readonly draft = this.draftState.asReadonly();
  /** Whether the person agreed to shut out the servers in {@link affectedServers}. */
  readonly confirmed = this.confirmedState.asReadonly();
  readonly entryError = this.entryErrorState.asReadonly();
  /** Why the role may not change the ACL, when it may not. */
  readonly restrictionReasonKey = computed(() => this.permission().reasonKey);
  /** The event holds more entries than were read; saving would unblock the rest. */
  readonly tooLongToEdit = computed(() => this.baseline().truncated);
  readonly mayEdit = computed(
    () => this.permission().available && !this.tooLongToEdit(),
  );
  readonly newEntryForm = form(this.newEntries);
  readonly dirty = computed(() => differs(this.draftState(), this.baseline()));
  /** Why the service would refuse the draft, so the screen can say it before Save. */
  readonly refusal = computed(() => {
    const target = this.target();
    return target && this.dirty()
      ? this.acl.refusal(target, this.draftState())
      : null;
  });
  /** Servers with joined members that the draft would shut out. */
  readonly affectedServers = computed(() => {
    const target = this.target();
    return target && this.dirty() && !this.refusal()
      ? this.acl.memberServersNewlyDenied(target, this.draftState())
      : [];
  });
  readonly saveBlocked = computed(
    () =>
      this.mayEdit() &&
      this.dirty() &&
      (this.refusal() !== null ||
        (this.affectedServers().length > 0 && !this.confirmedState())),
  );

  addEntry(list: ServerAclList): void {
    const entry = this.newEntries()[list];
    if (!this.mayEdit() || entry === '') return;
    const error = this.entryErrorFor(list, entry);
    this.entryErrorState.update((errors) => ({ ...errors, [list]: error }));
    if (error) return;
    this.changeDraft({ [list]: [...this.draftState()[list], entry] });
    this.newEntries.update((entries) => ({ ...entries, [list]: '' }));
  }

  removeEntry(list: ServerAclList, entry: string): void {
    if (!this.mayEdit()) return;
    this.changeDraft({
      [list]: this.draftState()[list].filter((existing) => existing !== entry),
    });
  }

  setAllowIpLiterals(allowIpLiterals: boolean): void {
    if (this.mayEdit()) this.changeDraft({ allowIpLiterals });
  }

  setConfirmed(confirmed: boolean): void {
    this.confirmedState.set(confirmed);
  }

  /** Take a fresh snapshot; a draft the person has changed stays as they left it. */
  reconcile(snapshot: RoomSettingsSnapshot): void {
    this.permission.set(snapshot.permissions.serverAcl);
    // An unavailable room reads as having no ACL, which must not replace what was shown.
    if (snapshot.availability !== 'available') return;
    const keepDraft = this.target() !== null && this.dirty();
    this.target.set(snapshot.target);
    this.baseline.set(snapshot.serverAcl);
    if (!keepDraft) this.draftState.set(snapshot.serverAcl);
  }

  discard(): void {
    this.draftState.set(this.baseline());
    this.confirmedState.set(false);
    this.entryErrorState.set(NO_ENTRY_ERRORS);
    this.newEntryForm().reset({ deny: '', allow: '' });
  }

  /** The write for the section saver, or null when nothing changed or the role may not. */
  write(target: RoomSettingsTarget): FieldWrite | null {
    if (!this.dirty() || !this.mayEdit()) return null;
    return {
      field: 'server acl',
      op: this.acl.setServerAcl(target, this.draftState()),
    };
  }

  /** Adopt what was written, so an emptied allow list shows the `*` that was saved for it. */
  commit(written: RoomServerAcl): void {
    const saved = { ...serverAclForWrite(written), truncated: false };
    if (!differs(this.draftState(), written)) this.draftState.set(saved);
    this.baseline.set(saved);
    this.confirmedState.set(false);
  }

  private entryErrorFor(
    list: ServerAclList,
    entry: string,
  ): ServerAclEntryError | null {
    if (!isValidServerAclEntry(entry)) return 'invalid';
    return this.draftState()[list].includes(entry) ? 'duplicate' : null;
  }

  /** Any change to the draft changes who it shuts out, so it has to be confirmed again. */
  private changeDraft(change: Partial<RoomServerAcl>): void {
    this.draftState.update((draft) => ({ ...draft, ...change }));
    this.confirmedState.set(false);
  }
}

/** Compared as they would be written: an empty allow list and `*` are the same ACL. */
function differs(a: RoomServerAcl, b: RoomServerAcl): boolean {
  const left = serverAclForWrite(a);
  const right = serverAclForWrite(b);
  return (
    left.allowIpLiterals !== right.allowIpLiterals ||
    !sameMembers(left.deny, right.deny) ||
    !sameMembers(left.allow, right.allow)
  );
}
