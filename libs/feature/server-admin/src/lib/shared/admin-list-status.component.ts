import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
} from '@angular/core';
import { TranslocoDirective } from '@jsverse/transloco';
import { TrnActionAvailability, TrnButton } from '@trinity/components/controls';
import type { TrnIconName } from '@trinity/components/foundations';
import { EmptyStateComponent } from '@trinity/components/generic-content';
import type { ServerAdminSection } from '../server-admin-navigation';
import { isUnsupported } from './server-admin-failure';
import type { PagedList } from './paged-list';

/** What follows a list's rows: Load more, or why there are no rows. */
@Component({
  selector: 'trn-server-admin-list-status',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './admin-list-status.component.html',
  host: { class: 'block' },
  imports: [
    EmptyStateComponent,
    TranslocoDirective,
    TrnActionAvailability,
    TrnButton,
  ],
})
export class AdminListStatusComponent {
  readonly list = input.required<Omit<PagedList<unknown>, 'remove'>>();
  /** Names the texts and the test IDs. */
  readonly section = input.required<
    | ServerAdminSection
    | 'members'
    | 'joinedRooms'
    | 'roomAdmins'
    | 'roomCandidates'
  >();
  /** Shown when there is nothing to list. */
  readonly icon = input.required<TrnIconName>();
  /** Why the last request failed, in the user's language. */
  readonly failure = input.required<string | null>();

  /** Why there are no rows, while that is neither a failure nor known to be the end. */
  protected readonly gap = computed(() => {
    const list = this.list();
    if (list.loading()) return 'loading';
    if (isUnsupported(list.error())) return 'unsupported';
    return list.hasMore() ? 'nothing-yet' : null;
  });
}
