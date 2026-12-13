import { Injectable, inject } from '@angular/core';
import { TrnAlertService, TrnToastService } from '@trinity/components/overlay';
import {
  IdentityService,
  IgnoredUsersService,
} from '@trinity/data-access/identity';
import {
  ContentReportError,
  ContentReportingService,
  RoomModerationService,
  type ReportKind,
  type RoomActionPermissionsKey,
} from '@trinity/data-access/room-administration';
import {
  InvitesService,
  RoomLibraryService,
} from '@trinity/data-access/room-library';
import {
  injectRoomsTranslate,
  type RoomsTranslate,
} from '../shared/rooms-translator';
import {
  EMPTY,
  catchError,
  defer,
  finalize,
  map,
  of,
  switchMap,
  tap,
  type Observable,
} from 'rxjs';

/** A user to report, as the account that saw them. */
export interface ReportUserTarget {
  readonly accountId: string;
  readonly userId: string;
  /** What the person reporting calls them: display name, else the user ID. */
  readonly name: string;
}

/** An invite to decline and whose room to report, with who sent it. */
export interface DeclineAndReportTarget {
  readonly accountId: string;
  readonly roomId: string;
  readonly inviterId: string;
  readonly inviterName: string;
}

/** Whether an answered invite ended declined or is still pending. */
export type InviteAnswer = 'declined' | 'kept';

/** What happened after a room report was sent. */
export type RoomReportOutcome = 'reported' | 'left';

/** Key of the toast shown once a block lands, from a report or from the member card. */
export const BLOCKED_TOAST = 'composer.report.blocked';
/** Key of the toast shown when a block or unblock write fails. */
export const BLOCK_FAILED_TOAST = 'composer.report.blockFailed';
/** Key of the toast shown once an unblock lands. */
export const UNBLOCKED_TOAST = 'composer.report.unblocked';

/**
 * Reports to the reporter's own server admins: a message, a room or a user. Each flow prompts
 * for a reason, sends, then offers the obvious follow-up (leave the room, block the user) as
 * the confirmation itself. None of it needs room-admin rights.
 */
@Injectable({ providedIn: 'root' })
export class ReportService {
  private readonly moderation = inject(RoomModerationService);
  private readonly reporting = inject(ContentReportingService);
  private readonly rooms = inject(RoomLibraryService);
  private readonly invites = inject(InvitesService);
  private readonly ignoredUsers = inject(IgnoredUsersService);
  private readonly identity = inject(IdentityService);
  private readonly alert = inject(TrnAlertService);
  private readonly toast = inject(TrnToastService);
  private readonly translate = injectRoomsTranslate();

  private reason() {
    const label = this.translate('composer.report.reason');
    return { inputLabel: label, placeholder: label, maxLength: 1000 };
  }

  /** Prompt for a reason and report `eventId` to the server admins. */
  report$(
    target: string | RoomActionPermissionsKey,
    eventId: string,
  ): Observable<void> {
    return defer(() => {
      const roomId = typeof target === 'string' ? target : target.roomId;
      if (!roomId || !eventId) {
        return EMPTY;
      }
      return this.alert
        .prompt$({
          cancelText: this.translate('composer.report.cancel'),
          header: this.translate('composer.report.message.header'),
          message: this.translate('composer.report.message.message'),
          ...this.reason(),
          confirmText: this.translate('composer.report.confirm'),
          variant: 'danger',
        })
        .pipe(
          switchMap((reason) =>
            reason === null
              ? EMPTY
              : this.moderation.reportMessage(target, eventId, reason),
          ),
          tap(() =>
            this.toast.show(this.translate('composer.report.message.sent'), {
              duration: 3000,
            }),
          ),
          map(() => undefined),
          catchError(() => {
            this.toast.show(this.translate('composer.report.message.failed'), {
              duration: 4000,
              variant: 'danger',
            });
            return EMPTY;
          }),
        );
    });
  }

  /**
   * Report a room, then offer to leave it. Emits once if the report was sent. `accountLabel`
   * names the account that would leave when several are shown together.
   */
  reportRoom$(
    target: RoomActionPermissionsKey,
    options: { readonly accountLabel?: string } = {},
  ): Observable<RoomReportOutcome> {
    return this.alert
      .prompt$({
        cancelText: this.translate('composer.report.cancel'),
        header: this.translate('composer.report.room.header'),
        message: this.translate('composer.report.room.message'),
        ...this.reason(),
        confirmText: this.translate('composer.report.confirm'),
        variant: 'danger',
      })
      .pipe(
        switchMap((reason) =>
          reason === null
            ? EMPTY
            : this.reporting.reportRoom(target, reason).pipe(
                catchError((error: unknown) => this.failed(error, 'room')),
                switchMap(() =>
                  this.alert.confirm$({
                    header: this.translate('composer.report.sentHeader'),
                    message: options.accountLabel
                      ? this.translate('composer.report.room.leaveAs', {
                          account: options.accountLabel,
                        })
                      : this.translate('composer.report.room.leave'),
                    confirmText: this.translate(
                      'composer.report.room.leaveConfirm',
                    ),
                    cancelText: this.translate('composer.report.done'),
                    variant: 'danger',
                  }),
                ),
                switchMap((leave) =>
                  leave
                    ? this.rooms.leave(target.roomId, target.accountId).pipe(
                        map((): RoomReportOutcome => 'left'),
                        catchError(() => {
                          this.toast.show(
                            this.translate('composer.report.room.leaveFailed'),
                            { duration: 4000, variant: 'danger' },
                          );
                          return of<RoomReportOutcome>('reported');
                        }),
                      )
                    : of<RoomReportOutcome>('reported'),
                ),
              ),
        ),
      );
  }

  /** Report a user, then offer to block them. Completes without emitting if nothing was sent. */
  reportUser$(target: ReportUserTarget): Observable<void> {
    return defer(() => {
      // isIgnored reads the projection, so hold it for the length of the flow.
      const ignoreList = this.ignoredUsers.runProjection().subscribe();
      return this.reportUserFlow(target).pipe(
        finalize(() => ignoreList.unsubscribe()),
      );
    });
  }

  private reportUserFlow(target: ReportUserTarget): Observable<void> {
    return this.alert
      .prompt$({
        cancelText: this.translate('composer.report.cancel'),
        header: this.translate('composer.report.user.header', {
          name: target.name,
        }),
        message: this.translate('composer.report.user.message'),
        ...this.reason(),
        confirmText: this.translate('composer.report.confirm'),
        variant: 'danger',
      })
      .pipe(
        switchMap((reason) =>
          reason === null
            ? EMPTY
            : this.reporting
                .reportUser(target.accountId, target.userId, reason)
                .pipe(
                  catchError((error: unknown) => this.failed(error, 'user')),
                  switchMap(() => this.offerBlock(target)),
                ),
        ),
      );
  }

  /**
   * Report an invited room, then decline the invite, without joining. If the report fails,
   * asks whether to decline anyway. Emits once: whether the invite was declined or kept.
   */
  declineAndReport$(invite: DeclineAndReportTarget): Observable<InviteAnswer> {
    const room = { accountId: invite.accountId, roomId: invite.roomId };
    return defer(() => {
      const ignoreList = this.ignoredUsers.runProjection().subscribe();
      // Accepted or declined elsewhere: the question no longer applies.
      const settled = this.invites.inviteSettled(room.roomId, room.accountId);
      return this.alert
        .prompt$({
          cancelText: this.translate('composer.report.cancel'),
          header: this.translate('composer.report.room.header'),
          message: this.translate('composer.report.invite.message'),
          ...this.reason(),
          confirmText: this.translate('composer.report.invite.confirm'),
          variant: 'danger',
          closeWhen: settled,
        })
        .pipe(
          switchMap((reason) =>
            reason === null
              ? EMPTY
              : this.reporting.reportRoom(room, reason).pipe(
                  map((): boolean | 'kept' => true),
                  catchError((error: unknown) =>
                    this.alert
                      .confirm$({
                        header: this.translate(
                          'composer.report.invite.notSentHeader',
                        ),
                        message: this.translate(
                          'composer.report.invite.declineAnyway',
                          {
                            reason: reportFailureMessage(
                              error,
                              'room',
                              this.translate,
                            ),
                          },
                        ),
                        confirmText: this.translate(
                          'composer.report.invite.decline',
                        ),
                        cancelText: this.translate(
                          'composer.report.invite.keep',
                        ),
                        variant: 'danger',
                        closeWhen: settled,
                      })
                      .pipe(map((decline) => (decline ? false : 'kept'))),
                  ),
                ),
          ),
          switchMap((reported) =>
            reported === 'kept'
              ? of<InviteAnswer>('kept')
              : this.decline(invite, reported),
          ),
          finalize(() => ignoreList.unsubscribe()),
        );
    });
  }

  /** Decline unless the invite was accepted meanwhile; then offer to block the inviter. */
  private decline(
    invite: DeclineAndReportTarget,
    reported: boolean,
  ): Observable<InviteAnswer> {
    return this.invites.declineIfInvited(invite.roomId, invite.accountId).pipe(
      catchError(() => {
        this.toast.show(
          this.translate(
            reported
              ? 'composer.report.invite.sentNotDeclined'
              : 'composer.report.invite.declineFailed',
          ),
          { duration: 5000, variant: 'danger' },
        );
        return of('failed' as const);
      }),
      switchMap((result): Observable<InviteAnswer> => {
        if (result === 'failed') return of('kept');
        if (result === 'joined') {
          this.toast.show(
            this.translate(
              reported
                ? 'composer.report.invite.sentJoined'
                : 'composer.report.invite.joined',
            ),
            { duration: 5000 },
          );
          return of('kept');
        }
        return reported
          ? this.offerBlock(
              {
                accountId: invite.accountId,
                userId: invite.inviterId,
                name: invite.inviterName,
              },
              true,
            ).pipe(map((): InviteAnswer => 'declined'))
          : of('declined');
      }),
    );
  }

  /** Blocking runs as the active account, so it is offered only when that is the reporter. */
  private offerBlock(
    target: ReportUserTarget,
    declined = false,
  ): Observable<void> {
    if (
      !target.userId ||
      target.accountId !== this.identity.activeUserId() ||
      this.ignoredUsers.isIgnored(target.userId)
    ) {
      this.toast.show(
        this.translate(
          declined ? 'composer.report.sentDeclined' : 'composer.report.sent',
        ),
        { duration: 4000 },
      );
      return of(undefined);
    }
    return this.alert
      .confirm$({
        header: this.translate('composer.report.sentHeader'),
        message: this.translate(
          declined
            ? 'composer.report.nextStepsDeclined'
            : 'composer.report.nextSteps',
        ),
        confirmText: this.translate('composer.report.block', {
          name: target.name,
        }),
        cancelText: this.translate('composer.report.done'),
        variant: 'danger',
      })
      .pipe(
        switchMap((block) =>
          block
            ? this.ignoredUsers.ignore(target.userId).pipe(
                tap(() =>
                  this.toast.show(this.translate(BLOCKED_TOAST), {
                    duration: 2500,
                  }),
                ),
                catchError(() => {
                  this.toast.show(this.translate(BLOCK_FAILED_TOAST), {
                    duration: 4000,
                    variant: 'danger',
                  });
                  return of(undefined);
                }),
              )
            : of(undefined),
        ),
      );
  }

  private failed(error: unknown, kind: ReportKind): Observable<never> {
    this.toast.show(reportFailureMessage(error, kind, this.translate), {
      duration: 5000,
      variant: 'danger',
    });
    return EMPTY;
  }
}

function reportFailureMessage(
  error: unknown,
  kind: ReportKind,
  translate: RoomsTranslate,
): string {
  const failure =
    error instanceof ContentReportError ? error.failure : undefined;
  switch (failure?.kind) {
    case 'rate-limited': {
      if (failure.retryAfterMs === null) {
        return translate('composer.report.failure.rateLimited');
      }
      return translate('composer.report.failure.rateLimitedFor', {
        seconds: Math.max(1, Math.ceil(failure.retryAfterMs / 1000)),
      });
    }
    case 'not-found':
      return translate(
        kind === 'room'
          ? 'composer.report.failure.notFoundRoom'
          : 'composer.report.failure.notFoundUser',
      );
    case 'unsupported':
      return translate(
        kind === 'room'
          ? 'composer.report.failure.unsupportedRoom'
          : 'composer.report.failure.unsupportedUser',
      );
    case 'reason-too-long':
      return translate('composer.report.failure.reasonTooLong');
    default:
      return translate('composer.report.failure.failed');
  }
}
