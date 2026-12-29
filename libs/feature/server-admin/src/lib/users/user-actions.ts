import { inject } from '@angular/core';
import {
  TrnAlertService,
  TrnSurfaceService,
  TrnToastService,
} from '@trinity/components/overlay';
import {
  ServerAdminUsersService,
  type AdminDevice,
  type AdminUser,
} from '@trinity/data-access/server-admin';
import { describeMatrixRequestFailure } from '@trinity/util/matrix';
import { Observable, defer, map, takeUntil, tap } from 'rxjs';
import {
  accountQuestion,
  type AccountQuestion,
} from '../shared/account-question';
import type { AdminAction } from '../shared/admin-action';
import { serverAdminTranslator } from '../shared/server-admin-translator';
import {
  ResetPasswordDialogComponent,
  type NewPassword,
} from './reset-password-dialog.component';
import { UsersStore } from './users-store';

/** Whose account to change, and the account to do it as. */
export interface UserTarget {
  readonly accountId: string;
  readonly user: AdminUser;
}

const REFUSED_PASSWORD = new Set(['M_WEAK_PASSWORD', 'M_PASSWORD_TOO_SHORT']);

/**
 * What the page of a user can do to their account, besides suspending it. Each asks first. Build
 * it in an injection context.
 */
export class UserActions {
  private readonly users = inject(ServerAdminUsersService);
  private readonly store = inject(UsersStore);
  private readonly alert = inject(TrnAlertService);
  private readonly surfaces = inject(TrnSurfaceService);
  private readonly toast = inject(TrnToastService);
  private readonly translate = serverAdminTranslator();

  /** `reload` reads the page's user again, knowing what the server has just accepted. */
  constructor(
    private readonly action: AdminAction,
    private readonly reload: (
      change?: Partial<AdminUser>,
    ) => Observable<unknown>,
  ) {}

  setLocked({ accountId, user }: UserTarget, locked: boolean): void {
    const text = this.translate();
    const change = { locked };
    this.action.run({
      operation: 'change a lock',
      subject: user.userId,
      confirm$: (left$) =>
        this.alert.confirm$({
          ...accountQuestion(text, locked ? 'lock' : 'unlock', user),
          closeWhen: left$,
        }),
      request: () =>
        this.users
          .setLocked(accountId, user.userId, locked)
          .pipe(tap(() => this.store.update(accountId, user.userId, change))),
      done: () => this.reload(change),
      fallback: text('serverAdmin.user.lockFailed'),
    });
  }

  signOutDevice(target: UserTarget, device: AdminDevice): void {
    const question = accountQuestion(
      this.translate(),
      'signOutDevice',
      target.user,
      { device: device.name ?? device.deviceId },
    );
    this.signOut(target, question, [device]);
  }

  signOutDevices(target: UserTarget, devices: readonly AdminDevice[]): void {
    const question = accountQuestion(
      this.translate(),
      'signOutDevices',
      target.user,
    );
    this.signOut(target, question, devices);
  }

  resetPassword({ accountId, user }: UserTarget): void {
    const text = this.translate();
    this.action.run({
      operation: 'reset a password',
      subject: user.userId,
      confirm$: (left$) =>
        this.askNewPassword$(
          accountQuestion(text, 'resetPassword', user),
          left$,
        ),
      request: (change) =>
        this.users.resetPassword(accountId, user.userId, change),
      done: () => {
        this.toast.show(text('serverAdmin.user.resetDone'), {
          variant: 'success',
        });
        return this.reload();
      },
      fallback: text('serverAdmin.user.resetFailed'),
      reason: (error) => {
        const { errcode } = describeMatrixRequestFailure(error).diagnostic;
        return errcode !== undefined && REFUSED_PASSWORD.has(errcode)
          ? text('serverAdmin.user.passwordRefused')
          : null;
      },
    });
  }

  deactivate({ accountId, user }: UserTarget): void {
    const text = this.translate();
    const change = { deactivated: true };
    this.action.run({
      operation: 'deactivate an account',
      subject: user.userId,
      confirm$: (left$) =>
        this.alert
          .prompt$({
            ...accountQuestion(text, 'deactivate', user),
            inputLabel: text('serverAdmin.user.userId'),
            variant: 'danger',
            closeWhen: left$,
          })
          .pipe(map((typed) => this.isUserId(typed, user.userId))),
      request: () =>
        this.users
          .deactivate(accountId, user.userId)
          .pipe(tap(() => this.store.update(accountId, user.userId, change))),
      done: () => this.reload(change),
      fallback: text('serverAdmin.user.deactivateFailed'),
    });
  }

  private signOut(
    { accountId, user }: UserTarget,
    question: AccountQuestion,
    devices: readonly AdminDevice[],
  ): void {
    this.action.run({
      operation: "sign out a user's devices",
      subject: user.userId,
      confirm$: (left$) =>
        this.alert.confirm$({ ...question, closeWhen: left$ }),
      request: () =>
        this.users.signOutDevices(
          accountId,
          user.userId,
          devices.map(({ deviceId }) => deviceId),
        ),
      done: () => this.reload(),
      fallback: this.translate()('serverAdmin.user.signOutFailed'),
    });
  }

  private askNewPassword$(
    question: AccountQuestion,
    left$: Observable<void>,
  ): Observable<NewPassword | null> {
    return defer(() => {
      const dialog = this.surfaces.open<NewPassword>(
        ResetPasswordDialogComponent,
        { inputs: { question }, autoFocus: '[data-autofocus]' },
      );
      left$.pipe(takeUntil(dialog.closed)).subscribe(() => dialog.close());
      return dialog.closed.pipe(map((change) => change ?? null));
    });
  }

  /** Null is a cancelled question, which needs no word about it. */
  private isUserId(typed: string | null, userId: string): boolean {
    if (typed !== null && typed !== userId) {
      this.toast.show(this.translate()('serverAdmin.user.deactivateMismatch'));
    }
    return typed === userId;
  }
}
