import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
} from '@angular/core';
import { TranslocoDirective } from '@jsverse/transloco';
import { TrnTabsImports } from '@trinity/components/controls';
import type { ReportKind } from '@trinity/data-access/server-admin';
import { DateTimeFormatService } from '@trinity/platform-native';
import { isUnsupported } from '../shared/server-admin-failure';
import { AdminListRowComponent } from '../shared/admin-list-row.component';
import { AdminListStatusComponent } from '../shared/admin-list-status.component';
import { KeepListFocusDirective } from '../shared/keep-list-focus.directive';
import { ReportsStore } from './reports-store';

/** What a row shows of a report of either kind. */
interface ReportRow {
  readonly id: number;
  readonly personId: string | null;
  /** The room's name, or its ID; null for a reported person. */
  readonly room: string | null;
  readonly reason: string | null;
  readonly reporterId: string;
  readonly receivedAt: number | null;
}

/** The reports the acting account's server holds. */
@Component({
  selector: 'trn-server-admin-reports',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './reports-list.component.html',
  imports: [
    AdminListRowComponent,
    AdminListStatusComponent,
    KeepListFocusDirective,
    TranslocoDirective,
    TrnTabsImports,
  ],
})
export class ReportsListComponent {
  private readonly store = inject(ReportsStore);
  private readonly format = inject(DateTimeFormatService);
  private readonly now = Date.now();

  protected readonly kinds: readonly ReportKind[] = ['message', 'person'];
  protected readonly kind = this.store.kind;

  protected readonly list = computed(() =>
    this.kind() === 'message' ? this.store.messages : this.store.people,
  );
  protected readonly rows = computed<readonly ReportRow[]>(() =>
    this.kind() === 'message'
      ? this.store.messages.items().map((report) => ({
          ...report,
          personId: report.senderId,
          room: report.roomName ?? report.roomId,
        }))
      : this.store.people.items().map((report) => ({
          ...report,
          personId: report.userId,
          room: null,
        })),
  );
  protected readonly unsupported = computed(() =>
    isUnsupported(this.list().error()),
  );
  protected readonly failure = computed(() =>
    this.store.failureText(this.list().error()),
  );

  protected showKind(kind: string | undefined): void {
    if (kind === 'message' || kind === 'person') this.kind.set(kind);
  }

  protected age({ receivedAt }: ReportRow): string | null {
    return receivedAt === null
      ? null
      : this.format.relative(receivedAt, this.now);
  }
}
