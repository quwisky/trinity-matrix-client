import { Injectable, computed, inject, signal } from '@angular/core';
import { form } from '@angular/forms/signals';
import {
  RoomServerAclService,
  isValidServerAclEntry,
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
  /** The affected servers the person agreed to shut out. */
  private readonly confirmedServers = signal<readonly string[]>([]);
  /** Bumped to read room membership again: it is not a signal. */
  private readonly membershipRead = signal(0);
  private readonly entryErrorState = signal(NO_ENTRY_ERRORS);
  private readonly newEntries = signal({ deny: '', allow: '' });

  readonly draft = this.draftState.asReadonly();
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
    this.membershipRead();
    const target = this.target();
    return target && this.dirty() && !this.refusal()
      ? this.acl.memberServersNewlyDenied(target, this.draftState())
      : [];
  });
  /** Whether the person agreed to shut out every server in {@link affectedServers}. */
  readonly confirmed = computed(() => {
    const agreed = this.confirmedServers();
    const affected = this.affectedServers();
    return (
      affected.length > 0 && affected.every((server) => agreed.includes(server))
    );
  });
  readonly saveBlocked = computed(
    () =>
      this.mayEdit() &&
      this.dirty() &&
      (this.refusal() !== null ||
        (this.affectedServers().length > 0 && !this.confirmed())),
  );

  addEntry(list: ServerAclList): void {
    const entry = this.newEntries()[list].trim();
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
    this.confirmedServers.set(confirmed ? this.affectedServers() : []);
  }

  /**
   * Read who the draft shuts out again, just before saving: a member from another blocked
   * server may have joined since the confirmation, and it only covers the servers it named.
   */
  refreshAffectedServers(): void {
    this.membershipRead.update((count) => count + 1);
  }

  /**
   * Take a fresh snapshot. The person's own additions and removals are replayed on the new
   * state, so saving does not undo an entry someone else added or removed in the meantime.
   */
  reconcile(snapshot: RoomSettingsSnapshot): void {
    this.permission.set(snapshot.permissions.serverAcl);
    // An unavailable room reads as having no ACL, which must not replace what was shown.
    if (snapshot.availability !== 'available') return;
    const previous = this.baseline();
    const next = snapshot.serverAcl;
    const draft = this.draftState();
    const hadSnapshot = this.target() !== null;
    this.target.set(snapshot.target);
    this.baseline.set(next);
    if (!hadSnapshot) {
      this.draftState.set(next);
      return;
    }
    if (!differs(previous, next)) return;
    this.draftState.set({
      allow: replayed(previous.allow, draft.allow, next.allow),
      deny: replayed(previous.deny, draft.deny, next.deny),
      allowIpLiterals:
        draft.allowIpLiterals === previous.allowIpLiterals
          ? next.allowIpLiterals
          : draft.allowIpLiterals,
    });
    this.confirmedServers.set([]);
  }

  discard(): void {
    this.draftState.set(this.baseline());
    this.confirmedServers.set([]);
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

  commit(written: RoomServerAcl): void {
    this.baseline.set({ ...written, truncated: false });
    this.confirmedServers.set([]);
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
    this.confirmedServers.set([]);
  }
}

function differs(a: RoomServerAcl, b: RoomServerAcl): boolean {
  return (
    a.allowIpLiterals !== b.allowIpLiterals ||
    !sameMembers(a.deny, b.deny) ||
    !sameMembers(a.allow, b.allow)
  );
}

/** `next` with the edits that turned `previous` into `draft`: its removals, then its additions. */
function replayed(
  previous: readonly string[],
  draft: readonly string[],
  next: readonly string[],
): string[] {
  const removed = previous.filter((entry) => !draft.includes(entry));
  const added = draft.filter(
    (entry) => !previous.includes(entry) && !next.includes(entry),
  );
  return [...next.filter((entry) => !removed.includes(entry)), ...added];
}
