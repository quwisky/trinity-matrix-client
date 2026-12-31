import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  viewChild,
} from '@angular/core';
import { TranslocoDirective } from '@jsverse/transloco';
import { TrnActionAvailability, TrnButton } from '@trinity/components/controls';
import { TrnIconComponent } from '@trinity/components/foundations';
import { EmptyStateComponent } from '@trinity/components/generic-content';
import { serverNameOfUserId } from '@trinity/data-access/room-administration';
import type { RoomPerson } from '@trinity/data-access/server-admin';
import { ServerAdminNavigation } from '../server-admin-navigation';
import { AdminListStatusComponent } from '../shared/admin-list-status.component';
import { AdminSearchFieldComponent } from '../shared/admin-search-field.component';
import { KeepListFocusDirective } from '../shared/keep-list-focus.directive';
import { serverAdminTranslator } from '../shared/server-admin-translator';
import { HandoverNoteComponent } from './handover-note.component';
import { MakeAdminAction } from './make-admin-action';
import { RoomAdminsStore } from './room-admins-store';
import { RoomPersonComponent } from './room-person.component';
import { injectRoomAddress } from './room-state';

/** The members of a room who can be made an admin of it. */
@Component({
  selector: 'trn-server-admin-choose-admin',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './choose-admin.page.html',
  imports: [
    AdminListStatusComponent,
    AdminSearchFieldComponent,
    EmptyStateComponent,
    HandoverNoteComponent,
    KeepListFocusDirective,
    RoomPersonComponent,
    TranslocoDirective,
    TrnActionAvailability,
    TrnButton,
    TrnIconComponent,
  ],
})
export class ChooseAdminPage {
  private readonly nav = inject(ServerAdminNavigation);
  private readonly translate = serverAdminTranslator();
  private readonly injector = inject(Injector);
  private readonly address = injectRoomAddress();
  private readonly failure = viewChild<ElementRef<HTMLElement>>('failure');

  protected readonly store = inject(RoomAdminsStore);
  protected readonly action = new MakeAdminAction(this.address);
  protected readonly view = computed(() => {
    if (this.store.isNotFound()) return 'not-found';
    const handover = this.store.handover();
    if (handover === null) return 'not-loaded';
    if (handover.kind !== 'possible') return 'no-handover';
    return this.store.hasCandidates() ? 'people' : 'nobody-left';
  });
  /** Only the list of admins knows why nothing was loaded. */
  protected readonly list = computed(() =>
    this.store.isLoaded() ? this.store.candidates : this.store.admins,
  );
  protected readonly server = computed(() =>
    serverNameOfUserId(this.address()?.accountId ?? ''),
  );

  constructor() {
    effect(() => this.store.open(this.address()));
    effect(() => {
      // Read because the title starts over with the path.
      this.nav.path();
      this.nav.itemTitle.set(
        this.store.isLoaded()
          ? this.translate()('serverAdmin.room.choose.title')
          : null,
      );
    });
    effect(() => {
      // Another reading of the room can move focus down the list, and the page with it.
      this.store.admins.items();
      const failure = this.failure()?.nativeElement;
      if (!failure) return;
      // `read` comes after KeepListFocusDirective has moved focus.
      afterNextRender(
        { read: () => failure.scrollIntoView({ block: 'nearest' }) },
        { injector: this.injector },
      );
    });
  }

  protected choose(person: RoomPerson): void {
    const address = this.address();
    if (address !== null) this.action.choose(address, person);
  }
}
