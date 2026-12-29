import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
} from '@angular/core';
import { TranslocoDirective } from '@jsverse/transloco';
import {
  TrnActionAvailability,
  TrnButton,
  TrnTabsImports,
} from '@trinity/components/controls';
import { TrnIconComponent } from '@trinity/components/foundations';
import {
  AvatarComponent,
  EmptyStateComponent,
} from '@trinity/components/generic-content';
import type { ReportKind } from '@trinity/data-access/server-admin';
import { DateTimeFormatService } from '@trinity/platform-native';
import { initialOf } from '@trinity/util/matrix';
import { ServerAdminNavigation } from '../server-admin-navigation';
import { ReportsStore, isUnsupported } from './reports-store';

/** What a row shows of a report of either kind. */
interface ReportRow {
  readonly id: number;
  readonly personId: string | null;
  /** The room's name, or its ID; null for a reported person. */
  readonly room: string | null;
  readonly reason: string | null;
  readonly reporterId: string;
  readonly receivedAt: number;
}

/** The reports the acting account's server holds. */
@Component({
  selector: 'trn-server-admin-reports',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './reports-list.component.html',
  imports: [
    AvatarComponent,
    EmptyStateComponent,
    TranslocoDirective,
    TrnActionAvailability,
    TrnButton,
    TrnIconComponent,
    TrnTabsImports,
  ],
})
export class ReportsListComponent {
  private readonly store = inject(ReportsStore);
  private readonly nav = inject(ServerAdminNavigation);
  private readonly format = inject(DateTimeFormatService);
  private readonly now = Date.now();

  protected readonly initialOf = initialOf;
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
  protected readonly failure = computed(() => {
    const error = this.list().error();
    return error === null || this.unsupported()
      ? null
      : this.store.failureText(error);
  });

  protected showKind(kind: string | undefined): void {
    if (kind === 'message' || kind === 'person') this.kind.set(kind);
  }

  protected open(row: ReportRow): void {
    this.nav.openItem('reports', this.kind(), String(row.id));
  }

  /** Whether the report was just left, and so takes focus. */
  protected isReturnedFrom(row: ReportRow): boolean {
    return this.nav.returnedFrom() === `reports/${this.kind()}/${row.id}`;
  }

  /** The button that was pressed goes, so focus moves to what replaces it. */
  protected tryAgain(panel: HTMLElement): void {
    this.list().reload();
    panel.focus();
  }

  protected age(row: ReportRow): string {
    return this.format.relative(row.receivedAt, this.now);
  }
}
