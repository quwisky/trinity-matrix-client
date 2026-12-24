import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  input,
  output,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { TrnButton } from '@trinity/components/controls';
import { TrnIconComponent } from '@trinity/components/foundations';
import { PolicyListsService } from '@trinity/data-access/room-administration';

/**
 * Says that a member is on a ban list the account watches, and offers the room's own ban.
 * The list's name and reason were written by whoever runs the list, so they are shown as
 * plain text only; the service has already cut them and removed control characters.
 */
@Component({
  selector: 'trn-ban-list-marker',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('roomSettings')],
  imports: [TranslocoDirective, TrnButton, TrnIconComponent],
  templateUrl: './ban-list-marker.component.html',
  host: { class: 'block w-full empty:hidden' },
})
export class BanListMarkerComponent {
  private readonly policyLists = inject(PolicyListsService);

  readonly userId = input.required<string>();
  /** The account whose rooms the member is seen in; null for the active account. */
  readonly accountId = input<string | null>(null);
  /** Whether the viewer may ban this member in the room the card was opened for. */
  readonly canBan = input(false);

  /** The viewer chose to ban; carries the list's reason to prefill, or '' when it gave none. */
  readonly ban = output<string>();

  protected readonly match = computed(() => {
    const found = this.policyLists.matchUser(this.userId(), this.accountId());
    return found
      ? {
          list: found.listName ?? found.listId,
          reason: found.reason ?? '',
          kind: found.kind,
        }
      : null;
  });

  protected readonly messageKey = computed(() => {
    const found = this.match();
    const key = found?.kind === 'server' ? 'serverOnBanList' : 'onBanList';
    return found?.reason ? `${key}Reason` : key;
  });

  constructor() {
    this.policyLists
      .runProjection()
      .pipe(takeUntilDestroyed(inject(DestroyRef)))
      .subscribe();
  }
}
