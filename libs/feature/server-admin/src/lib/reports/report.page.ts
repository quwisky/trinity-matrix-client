import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
} from '@angular/core';
import { TranslocoDirective } from '@jsverse/transloco';
import { WorkspaceNavigationService } from '@trinity/application/workspace';
import { TrnActionAvailability, TrnButton } from '@trinity/components/controls';
import { TrnIconComponent } from '@trinity/components/foundations';
import { EmptyStateComponent } from '@trinity/components/generic-content';
import {
  TrnAlertService,
  TrnInsetDividerComponent,
  TrnInsetGroup,
  TrnInsetRow,
  TrnInsetRowContentComponent,
  TrnInsetSwitchRowComponent,
  TrnToastService,
} from '@trinity/components/overlay';
import { ServerAdminReportsService } from '@trinity/data-access/server-admin';
import { DateTimeFormatService } from '@trinity/platform-native';
import { encodeRoomSegment } from '@trinity/util/matrix';
import { catchError, of, tap, throwError } from 'rxjs';
import { ServerAdminNavigation } from '../server-admin-navigation';
import { AdminAction } from '../shared/admin-action';
import { KeepListFocusDirective } from '../shared/keep-list-focus.directive';
import { isNotFound } from '../shared/server-admin-failure';
import { serverAdminTranslator } from '../shared/server-admin-translator';
import { SuspendAction } from '../shared/suspend-action';
import { ReportState, type ShownReport } from './report-state';
import { ReportsStore } from './reports-store';

/** One report: what was reported and why, and what an admin can do about it. */
@Component({
  selector: 'trn-server-admin-report',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './report.page.html',
  providers: [ReportState],
  imports: [
    EmptyStateComponent,
    KeepListFocusDirective,
    TranslocoDirective,
    TrnActionAvailability,
    TrnButton,
    TrnIconComponent,
    TrnInsetDividerComponent,
    TrnInsetGroup,
    TrnInsetRow,
    TrnInsetRowContentComponent,
    TrnInsetSwitchRowComponent,
  ],
})
export class ReportPage {
  private readonly reports = inject(ServerAdminReportsService);
  private readonly store = inject(ReportsStore);
  private readonly nav = inject(ServerAdminNavigation);
  private readonly workspace = inject(WorkspaceNavigationService);
  private readonly alert = inject(TrnAlertService);
  private readonly toast = inject(TrnToastService);
  private readonly format = inject(DateTimeFormatService);
  private readonly translate = serverAdminTranslator();

  protected readonly state = inject(ReportState);
  protected readonly action = new AdminAction(this.state.address);
  private readonly suspension = new SuspendAction(this.action);

  /** The person's name, or what stands in for it; null until the report is there. */
  protected readonly name = computed(() => {
    const view = this.state.view();
    if (view.kind !== 'loaded') return null;
    return (
      this.state.user()?.displayName ??
      view.report.personId ??
      this.translate()('serverAdmin.reports.unknownSender')
    );
  });
  /** Whatever may take a control away together with the focus on it. */
  protected readonly focusable = {
    items: computed(() => [this.state.view(), this.state.user()]),
    loading: this.action.busy,
  };
  /** Null for no switch: the acting account, a deactivated one, or a server that doesn't say. */
  protected readonly suspended = computed(() => {
    const user = this.state.user();
    return user && !user.deactivated && user.userId !== this.nav.accountId()
      ? user.suspended
      : null;
  });

  constructor() {
    effect(() => {
      const view = this.state.view();
      const personId = view.kind === 'loaded' ? view.report.personId : null;
      this.nav.itemTitle.set(this.name());
      this.nav.itemIdentity.set(
        personId === null
          ? null
          : { id: personId, avatarMxc: this.state.user()?.avatarMxc ?? null },
      );
    });
  }

  protected openMessage({
    roomId,
    eventId,
  }: NonNullable<ShownReport['message']>): void {
    const { accountId } = this.state.address()!;
    const failed = () =>
      this.toast.show(this.translate()('serverAdmin.report.openFailed'), {
        variant: 'danger',
      });
    // Not ended with this page, which makes way for the room before the opening is complete:
    // that would cancel a change of account.
    this.workspace
      .navigate({
        kind: 'room',
        accountId,
        roomId,
        eventId,
        origin: 'deep-link',
      })
      .subscribe({
        next: (outcome) => {
          if (outcome.kind !== 'ready') failed();
        },
        error: failed,
      });
  }

  protected viewUser(userId: string): void {
    this.nav.openItem('users', encodeRoomSegment(userId));
  }

  protected viewRoom(roomId: string): void {
    this.nav.openItem('rooms', encodeRoomSegment(roomId));
  }

  protected setSuspended(suspended: boolean): void {
    const address = this.state.address();
    const user = this.state.user();
    if (!address || !user) return;
    this.suspension.run({
      accountId: address.accountId,
      user,
      suspended,
      reload: (change) => this.state.reloadUser(user.userId, change),
    });
  }

  protected dismiss(): void {
    const { accountId, kind, id } = this.state.address()!;
    const view = this.state.view();
    const text = this.translate();
    this.action.run({
      operation: 'dismiss a server report',
      subject: view.kind === 'loaded' ? view.report.personId : null,
      confirm$: (left$) =>
        this.alert.confirm$({
          closeWhen: left$,
          header: text('serverAdmin.report.dismissing.title'),
          message: text('serverAdmin.report.dismissing.message'),
          confirmText: text('serverAdmin.report.dismissing.confirm'),
          variant: 'danger',
        }),
      request: () =>
        this.reports.dismiss(accountId, kind, id).pipe(
          catchError((error: unknown) =>
            isNotFound(error) ? of(undefined) : throwError(() => error),
          ),
          tap(() => {
            // Another account's list may hold another server's report of the same number.
            if (this.nav.accountId() === accountId) {
              this.store.remove(kind, id);
            }
          }),
        ),
      done: () => this.nav.up(),
      reload: () => this.state.recheck(),
      fallback: text('serverAdmin.report.dismissFailed'),
      uncertain: text('serverAdmin.report.dismissUncertain'),
    });
  }

  protected whereAndWhen({ message, receivedAt }: ShownReport): string {
    const time = receivedAt === null ? null : this.format.dateTime(receivedAt);
    return [message?.room, time].filter(Boolean).join(' · ');
  }
}
