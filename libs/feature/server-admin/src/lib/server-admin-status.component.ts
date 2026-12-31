import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
} from '@angular/core';
import { TranslocoDirective } from '@jsverse/transloco';
import { TrnInsetGroup } from '@trinity/components/overlay';
import { serverNameOfUserId } from '@trinity/data-access/room-administration';
import {
  ServerAdminSessionsService,
  type ServerAdminAccess,
} from '@trinity/data-access/server-admin';

/**
 * Says why the area is not shown, or what its sign-in is for, and nothing to an admin. Keep it on
 * the page in every state: a screen reader announces a change inside a region it already knows, but
 * not always a new region.
 */
@Component({
  selector: 'trn-server-admin-status',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './server-admin-status.component.html',
  host: { class: 'block', role: 'status' },
  imports: [TranslocoDirective, TrnInsetGroup],
})
export class ServerAdminStatusComponent {
  private readonly sessions = inject(ServerAdminSessionsService);

  readonly state = input.required<ServerAdminAccess | 'checking'>();
  readonly accountId = input.required<string | null>();

  protected readonly needsSignIn = computed(
    () => this.state() === 'sign-in-needed',
  );
  protected readonly server = computed(() =>
    serverNameOfUserId(this.accountId() ?? ''),
  );
  protected readonly isEndedByServer = computed(() =>
    this.sessions.endedByServer().has(this.accountId() ?? ''),
  );
}
