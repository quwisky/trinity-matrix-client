import { inject, type Signal } from '@angular/core';
import {
  TrnAlertService,
  TrnSurfaceService,
  TrnToastService,
} from '@trinity/components/overlay';
import {
  ServerAdminOfferService,
  ServerAdminUsersService,
  type AdminDevice,
  type AdminUser,
} from '@trinity/data-access/server-admin';
import { Observable, map, of, tap } from 'rxjs';
import { RoomAdminsStore } from '../rooms/room-admins-store';
import { RoomMembersStore } from '../rooms/room-members-store';
import {
  accountQuestion,
  type AccountQuestion,
} from '../shared/account-question';
import { AdminAction } from '../shared/admin-action';
import { askInDialog$ } from '../shared/ask-in-dialog';
import { serverAdminTranslator } from '../shared/server-admin-translator';
import {
  NewPasswordDialogComponent,
  type NewPassword,
} from './new-password-dialog.component';
import { passwordRefusal } from './password-refusal';
import type { UserState } from './user-state';
import { UsersStore } from './users-store';

/** Whose account to change, and the account to do it as. */
export interface UserTarget {
  readonly accountId: string;
  readonly user: AdminUser;
}

/**
 * What the page of a user can do to their account, besides suspending it. Each asks first. Build
 * it in an injection context.
 */
export class UserActions {
  private readonly users = inject(ServerAdminUsersService);
  private readonly offers = inject(ServerAdminOfferService);
  private readonly store = inject(UsersStore);
  private readonly members = inject(RoomMembersStore);
  private readonly admins = inject(RoomAdminsStore);
  private readonly alert = inject(TrnAlertService);
  private readonly surfaces = inject(TrnSurfaceService);
  private readonly toast = inject(TrnToastService);
  private readonly translate = serverAdminTranslator();
  private readonly passwordRefusal = passwordRefusal();

  /** Apart from `action`, so that the page can tell Try again from the rest. */
  private readonly asking: AdminAction;
  readonly isAskingAgain: Signal<boolean>;

  constructor(
    private readonly action: AdminAction,
    private readonly state: UserState,
  ) {
    this.asking = new AdminAction(state.address);
    this.isAskingAgain = this.asking.busy;
  }

  /** Asks the sign-in service again, and then what it knows about the user. Never fails. */
  askWhatIsOffered({ accountId }: UserTarget): void {
    this.asking.run({
      operation: 'ask again what can be managed',
      subject: null,
      confirm$: () => of(true),
      request: () => this.offers.retry(accountId),
      done: () => this.state.reload(null),
      fallback: '',
    });
  }

  setLocked({ accountId, user }: UserTarget, locked: boolean): void {
    const text = this.translate();
    const change = { locked };
    this.action.run({
      operation: 'change a lock',
      subject: user.userId,
      confirm$: (left$) =>
        this.alert.confirm$({
          ...accountQuestion(text, locked ? 'lock' : 'unlock', user, {
            offer: this.offers.offerOf(accountId),
          }),
          closeWhen: left$,
        }),
      request: () =>
        this.users
          .setLocked(accountId, user.userId, locked)
          .pipe(tap(() => this.store.update(accountId, user.userId, change))),
      change: () => ({ user: change }),
      reload: (change) => this.state.reload(change),
      fallback: text('serverAdmin.user.lockFailed'),
      uncertain: text('serverAdmin.user.lockUncertain'),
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
        askInDialog$<NewPassword>(
          this.surfaces,
          NewPasswordDialogComponent,
          { question: accountQuestion(text, 'resetPassword', user) },
          left$,
        ),
      request: (change) =>
        this.users.resetPassword(accountId, user.userId, change).pipe(
          map((answer) => ({
            answer,
            signOutDevices: change.signOutDevices,
          })),
        ),
      done: ({ answer }) => {
        if (answer === 'devices-remain') {
          this.action.showProblem(text('serverAdmin.user.devicesRemain'));
        } else {
          this.toast.show(text('serverAdmin.user.resetDone'), {
            variant: 'success',
          });
        }
      },
      change: ({ answer, signOutDevices }) => ({
        isSignedOut: () => signOutDevices && answer === 'reset',
      }),
      reload: (change) => this.state.reload(change),
      afterLeaving: ({ answer }) =>
        answer === 'devices-remain'
          ? text('serverAdmin.user.devicesRemain')
          : null,
      fallback: text('serverAdmin.user.resetFailed'),
      uncertain: text('serverAdmin.user.resetUncertain'),
      reason: (error) => this.passwordRefusal(error, accountId),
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
        this.users.deactivate(accountId, user.userId).pipe(
          tap(() => {
            this.store.update(accountId, user.userId, change);
            this.members.remove(user.userId);
            this.admins.forget();
          }),
        ),
      change: () => ({ user: change }),
      reload: (change) => this.state.reload(change),
      fallback: text('serverAdmin.user.deactivateFailed'),
      uncertain: text('serverAdmin.user.deactivateUncertain'),
    });
  }

  reactivate({ accountId, user }: UserTarget): void {
    const text = this.translate();
    const offer = this.offers.offerOf(accountId);
    const question = accountQuestion(text, 'reactivate', user, { offer });
    const alreadyActive = text(
      offer.passwords
        ? 'serverAdmin.user.alreadyActive'
        : 'serverAdmin.user.alreadyActiveNoPassword',
    );
    this.action.run({
      operation: 'reactivate an account',
      subject: user.userId,
      confirm$: (
        left$,
      ): Observable<{ readonly newPassword: string | null } | null> =>
        offer.passwords
          ? askInDialog$<NewPassword>(
              this.surfaces,
              NewPasswordDialogComponent,
              { question, offersSignOut: false },
              left$,
            )
          : this.alert
              .confirm$({ ...question, closeWhen: left$ })
              .pipe(map((yes) => (yes ? { newPassword: null } : null))),
      request: ({ newPassword }) =>
        this.users.reactivate(accountId, user.userId, newPassword).pipe(
          tap((answer) => {
            if (answer !== 'under-way') {
              this.listAsActive(accountId, user.userId);
            }
          }),
        ),
      notDone: (answer) =>
        answer === 'under-way' ? text('serverAdmin.user.underWay') : null,
      done: (answer) => {
        if (answer === 'reactivated') {
          this.toast.show(text('serverAdmin.user.reactivated'), {
            variant: 'success',
          });
        } else if (answer === 'already-active') {
          // Stays until it is closed, or the admin may pass on a password that doesn't work.
          this.toast.show(alreadyActive, {
            variant: 'warning',
            duration: 0,
          });
        }
      },
      change: (answer) =>
        answer === 'reactivated' ? { user: { deactivated: false } } : null,
      reload: (change) => this.state.reload(change),
      afterLeaving: (answer) =>
        answer === 'already-active' ? alreadyActive : null,
      fallback: text('serverAdmin.user.reactivateFailed'),
      uncertain: text('serverAdmin.user.reactivateUncertain'),
      reason: (error) => this.passwordRefusal(error, accountId),
    });
  }

  private signOut(
    { accountId, user }: UserTarget,
    question: AccountQuestion,
    devices: readonly AdminDevice[],
  ): void {
    const text = this.translate();
    const deviceIds = devices.map(({ deviceId }) => deviceId);
    const mayReturn = text('serverAdmin.user.devicesMayReturn');
    this.action.run({
      operation: "sign out a user's devices",
      subject: user.userId,
      confirm$: (left$) =>
        this.alert.confirm$({ ...question, closeWhen: left$ }),
      request: () =>
        this.users.signOutDevices(accountId, user.userId, deviceIds),
      done: (answer) => {
        if (answer === 'may-return') this.action.showProblem(mayReturn);
      },
      change: () => ({
        isSignedOut: ({ deviceId }) => deviceIds.includes(deviceId),
      }),
      reload: (change) => this.state.reload(change),
      afterLeaving: (answer) => (answer === 'may-return' ? mayReturn : null),
      fallback: text('serverAdmin.user.signOutFailed'),
      uncertain: text('serverAdmin.user.signOutUncertain'),
    });
  }

  /** Deactivating may have taken the user out of the list. */
  private listAsActive(accountId: string, userId: string): void {
    const isListed = this.store.list
      .items()
      .some((user) => user.userId === userId);
    if (isListed) {
      this.store.update(accountId, userId, { deactivated: false });
    } else {
      this.store.reload(accountId);
    }
  }

  /** Null is a cancelled question, which needs no word about it. */
  private isUserId(typed: string | null, userId: string): boolean {
    if (typed !== null && typed !== userId) {
      this.toast.show(this.translate()('serverAdmin.user.deactivateMismatch'));
    }
    return typed === userId;
  }
}
