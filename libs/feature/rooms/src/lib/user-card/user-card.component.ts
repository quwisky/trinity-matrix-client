import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  signal,
} from '@angular/core';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import {
  takeUntilDestroyed,
  toObservable,
  toSignal,
} from '@angular/core/rxjs-interop';
import { catchError, of, switchMap, timer } from 'rxjs';
import { TrnButton } from '@trinity/components/controls';
import {
  TrnDialogRef,
  TrnOverlaySurfaceDirective,
} from '@trinity/components/overlay';
import {
  IdentityPresenceService,
  IdentityService,
} from '@trinity/data-access/identity';
import {
  memberRole,
  RoomMembersService,
} from '@trinity/data-access/room-administration';
import { AvatarComponent, TrnBadge } from '@trinity/components/generic-content';
import { DateTimeFormatService } from '@trinity/platform-native';
import { initialOf } from '@trinity/util/matrix';

/** What the viewer chose on the card; the host that opened it carries the action out. */
export type UserCardResult = 'message' | 'mention' | 'profile' | null;

/**
 * A small profile card for a user (avatar, name, role, id, status), shown when a mention or
 * a message's sender is clicked. It acts on nothing itself: each button closes the dialog
 * with the choice, and the host opens the DM, writes the mention or shows member info.
 */
@Component({
  selector: 'trn-user-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('roomSettings')],
  imports: [
    TranslocoDirective,
    AvatarComponent,
    TrnBadge,
    TrnButton,
    TrnOverlaySurfaceDirective,
  ],
  templateUrl: './user-card.component.html',
  styleUrl: './user-card.component.scss',
})
export class UserCardComponent {
  private readonly dialogRef =
    inject<TrnDialogRef<UserCardResult>>(TrnDialogRef);
  private readonly profileSvc = inject(IdentityService);
  private readonly presence = inject(IdentityPresenceService);
  private readonly members = inject(RoomMembersService);
  private readonly format = inject(DateTimeFormatService);
  private readonly now = signal(Date.now());

  readonly userId = input.required<string>();
  /** The room the card was opened in: the role and room display name come from it. */
  readonly roomId = input<string | null>(null);
  /** A direct message has no owner, see `memberRole`. */
  readonly direct = input(false);
  /** Whether the host can write a mention of this user into a composer. */
  readonly canMention = input(false);

  readonly profile = toSignal(
    toObservable(this.userId).pipe(
      switchMap((id) =>
        this.profileSvc.lookup(id).pipe(catchError(() => of(null))),
      ),
    ),
    { initialValue: null },
  );

  /** Null when they share no time zone, the server has no profile fields, or the read fails. */
  private readonly timeZone = toSignal(
    toObservable(this.userId).pipe(
      switchMap((id) =>
        this.profileSvc.lookupTimeZone(id).pipe(catchError(() => of(null))),
      ),
    ),
    { initialValue: null },
  );
  /** Their wall-clock time with its UTC offset, as "14:05 GMT+1"; never for your own card. */
  readonly localTime = computed(() => {
    const timeZone = this.timeZone();
    if (!timeZone || this.isSelf()) {
      return null;
    }
    return this.format.timeInZone(this.now(), timeZone);
  });

  /** Null for someone who is not (or no longer) a joined member of the room. */
  readonly member = computed(
    () =>
      this.members
        .membersFor(this.roomId())()
        .find((member) => member.userId === this.userId()) ?? null,
  );
  readonly displayName = computed(
    () =>
      this.member()?.roomDisplayName ||
      this.profile()?.displayName ||
      this.userId(),
  );
  /** The role worth a badge; a plain member gets none. */
  readonly role = computed(() => {
    const member = this.member();
    const role = member && memberRole(member, { direct: this.direct() });
    return role && role !== 'member' ? role : null;
  });
  readonly status = computed(
    () =>
      this.presence.presenceDetailsFor(this.userId())()?.statusMessage || null,
  );
  readonly isSelf = computed(
    () => this.userId() === this.profileSvc.activeUserId(),
  );
  readonly initial = computed(() => initialOf(this.displayName()));
  readonly presenceState = computed(() =>
    this.presence.presenceFor(this.userId())(),
  );

  constructor() {
    const untilNextMinute = MINUTE_MS - (Date.now() % MINUTE_MS);
    timer(untilNextMinute, MINUTE_MS)
      .pipe(takeUntilDestroyed())
      .subscribe(() => this.now.set(Date.now()));
  }

  finish(result: UserCardResult): void {
    this.dialogRef.close(result);
  }
}

const MINUTE_MS = 60_000;
