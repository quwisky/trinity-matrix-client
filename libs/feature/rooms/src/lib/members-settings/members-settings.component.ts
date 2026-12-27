import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  OnInit,
  afterNextRender,
  computed,
  inject,
  input,
  signal,
} from '@angular/core';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { WorkspaceNavigationService } from '@trinity/application/workspace';
import {
  TrnButton,
  TrnTab,
  TrnTabList,
  TrnTabPanel,
  TrnTabs,
} from '@trinity/components/controls';
import { TrnBadge } from '@trinity/components/generic-content';
import { TrnDialogRef, TrnToastService } from '@trinity/components/overlay';
import {
  RoomActionPermissionsService,
  RoomMembersService,
  type MemberSummary,
  type RoomAdministrationAvailability,
  type RoomMembersSnapshot,
  type RoomSettingsTarget,
} from '@trinity/data-access/room-administration';
import {
  InviteBlockedError,
  RoomLibraryService,
} from '@trinity/data-access/room-library';
import { catchError, filter, map, switchMap, throwError } from 'rxjs';
import { BannedMembersComponent } from '../banned-members/banned-members.component';
import { MemberInfoComponent } from '../member-info/member-info.component';
import { MemberListComponent } from '../member-list/member-list.component';
import { PendingMembersComponent } from './pending-members/pending-members.component';
import { UserPickerService } from '../user-picker/user-picker.service';
import { InviteHistoryNoteService } from '../shared/invite-history-note';
import { injectRoomsTranslate } from '../shared/rooms-translator';
import type { PickedUser } from '../user-picker/user-picker.component';

const DESTINATIONS = ['current', 'requests', 'invited', 'banned'] as const;
type MembersDestination = (typeof DESTINATIONS)[number];

/** Exact-target Room or Space member administration inside the shared settings hub. */
@Component({
  selector: 'trn-members-settings',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('roomSettings')],
  imports: [
    TranslocoDirective,
    BannedMembersComponent,
    MemberInfoComponent,
    MemberListComponent,
    PendingMembersComponent,
    TrnBadge,
    TrnButton,
    TrnTab,
    TrnTabList,
    TrnTabPanel,
    TrnTabs,
  ],
  templateUrl: './members-settings.component.html',
  styleUrl: './members-settings.component.scss',
})
export class MembersSettingsComponent implements OnInit {
  readonly accountId = input.required<string>();
  readonly roomId = input.required<string>();
  readonly targetName = input.required<string>();
  readonly noun = input.required<'Room' | 'Space'>();
  readonly showUnavailableReason = input(true);
  readonly direct = input(false);

  private readonly members = inject(RoomMembersService);
  private readonly permissions = inject(RoomActionPermissionsService);
  private readonly rooms = inject(RoomLibraryService);
  private readonly picker = inject(UserPickerService);
  private readonly historyNotes = inject(InviteHistoryNoteService);
  private readonly workspace = inject(WorkspaceNavigationService);
  private readonly dialogRef = inject<TrnDialogRef<boolean>>(TrnDialogRef);
  private readonly toast = inject(TrnToastService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly translate = injectRoomsTranslate();
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);

  readonly destination = signal<MembersDestination>('current');
  readonly selectedMember = signal<MemberSummary | null>(null);
  readonly snapshot = signal<RoomMembersSnapshot | null>(null);
  readonly authorityRevision = signal(0);
  readonly inviting = signal(false);
  readonly target = computed<RoomSettingsTarget>(() => ({
    accountId: this.accountId(),
    roomId: this.roomId(),
  }));
  readonly availability = computed<RoomAdministrationAvailability>(() =>
    this.snapshot()?.availability === 'available' ? 'coherent' : 'unavailable',
  );
  readonly invitePermission = computed(() => {
    this.authorityRevision();
    return this.permissions.roomFor(this.target()).invite;
  });

  ngOnInit(): void {
    const target = this.target();
    let openedOn = false;
    this.members
      .observe(target)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((snapshot) => {
        this.snapshot.update((previous) =>
          snapshot.availability === 'available' || !previous
            ? snapshot
            : {
                ...snapshot,
                members: previous.members,
                banned: previous.banned,
                invited: previous.invited,
                knocking: previous.knocking,
              },
        );
        this.authorityRevision.update((revision) => revision + 1);
        if (!openedOn && snapshot.availability === 'available') {
          openedOn = true;
          if (
            snapshot.knocking.length > 0 &&
            this.invitePermission().available
          ) {
            this.destination.set('requests');
          }
        }
      });
  }

  selectDestination(destination: string | undefined): void {
    const known = DESTINATIONS.find((value) => value === destination);
    if (!known) return;
    this.destination.set(known);
    this.selectedMember.set(null);
  }

  selectMember(member: MemberSummary): void {
    this.selectedMember.set(member);
  }

  dismissMember(): void {
    this.selectedMember.set(null);
    afterNextRender(
      () =>
        this.host.nativeElement
          .querySelector<HTMLElement>('[data-testid="member-filter"]')
          ?.focus(),
      { injector: this.injector },
    );
  }

  focusDestination(): void {
    this.host.nativeElement
      .querySelector<HTMLElement>(
        `[data-testid="members-settings-${this.destination()}"]`,
      )
      ?.focus();
  }

  /** Allow the settings dialog's Back owner to retreat to the roster first. */
  dismissNestedSurface(): boolean {
    if (!this.selectedMember()) return false;
    this.dismissMember();
    return true;
  }

  invite(): void {
    if (this.inviting() || !this.invitePermission().available) return;
    const target = this.target();
    const targetName = this.targetName();
    this.picker
      .pickUser$({
        title: this.translate('roomSettings.members.inviteTo', {
          target: targetName,
        }),
        confirmLabel: this.translate('roomSettings.members.invite'),
        note: this.historyNotes.noteFor(target),
      })
      .pipe(
        filter((picked): picked is PickedUser => picked !== null),
        switchMap((picked) => {
          this.inviting.set(true);
          return this.rooms.inviteUser(target, picked.userId).pipe(
            map(() => picked.userId),
            catchError((error: unknown) =>
              throwError(() =>
                error instanceof InviteBlockedError
                  ? new Error(
                      this.translate('roomSettings.members.notAccepting', {
                        name: picked.displayName ?? picked.userId,
                      }),
                    )
                  : new Error(
                      this.translate('roomSettings.members.inviteFailed', {
                        target: targetName,
                      }),
                    ),
              ),
            ),
          );
        }),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (userId) => {
          this.inviting.set(false);
          this.toast.show(
            this.translate('roomSettings.members.invited', {
              userId,
              target: targetName,
            }),
            {
              duration: 3000,
              variant: 'success',
            },
          );
        },
        error: (error: Error) => {
          this.inviting.set(false);
          this.toast.show(error.message, { duration: 4000, variant: 'danger' });
        },
      });
  }

  closeAfterRoomOpened(): void {
    this.dialogRef.close(false);
  }

  message(userId: string): void {
    this.workspace
      .navigate({
        kind: 'person',
        accountId: this.accountId(),
        userId,
      })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (outcome) => {
          if (outcome.kind === 'ready') this.dialogRef.close(false);
          else this.messageFailed();
        },
        error: () => this.messageFailed(),
      });
  }

  private messageFailed(): void {
    this.toast.show(this.translate('roomSettings.members.dmFailed'), {
      duration: 4000,
      variant: 'danger',
    });
  }
}
