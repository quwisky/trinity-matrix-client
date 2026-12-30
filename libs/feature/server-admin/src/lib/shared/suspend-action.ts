import { inject } from '@angular/core';
import { TrnAlertService } from '@trinity/components/overlay';
import {
  ServerAdminUsersService,
  type AdminUser,
} from '@trinity/data-access/server-admin';
import type { Observable } from 'rxjs';
import { accountQuestion } from './account-question';
import type { AdminAction } from './admin-action';
import { LeftSuspensions } from './left-suspensions';
import { serverAdminTranslator } from './server-admin-translator';

/**
 * Suspends a person or lifts their suspension, from their own page or from a report about them.
 * Build it in an injection context.
 */
export class SuspendAction {
  private readonly users = inject(ServerAdminUsersService);
  private readonly alert = inject(TrnAlertService);
  private readonly leftSuspensions = inject(LeftSuspensions);
  private readonly translate = serverAdminTranslator();

  /** The list of users does not show who is suspended, so its row needs no update. */
  constructor(private readonly action: AdminAction) {}

  run(options: {
    readonly accountId: string;
    readonly user: AdminUser;
    readonly suspended: boolean;
    /** Reads the person again, knowing what the server accepted; null when that isn't certain. */
    readonly reload: (change: Partial<AdminUser> | null) => Observable<unknown>;
  }): void {
    const { accountId, user, suspended, reload } = options;
    const text = this.translate();
    const change = { suspended };
    this.action.run({
      operation: 'change a suspension',
      subject: user.userId,
      confirm$: (left$) =>
        this.alert.confirm$({
          ...accountQuestion(
            text,
            suspended ? 'suspend' : 'liftSuspension',
            user,
          ),
          closeWhen: left$,
        }),
      request: () => this.users.setSuspended(accountId, user.userId, suspended),
      done: () => reload(change),
      recheck: () => reload(null),
      changedAfterLeaving: (isCertain) =>
        this.leftSuspensions.finished$.next({
          userId: user.userId,
          change: isCertain ? change : null,
        }),
      fallback: text('serverAdmin.suspension.failed'),
    });
  }
}
