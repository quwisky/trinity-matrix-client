import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
} from '@angular/core';
import { TranslocoDirective } from '@jsverse/transloco';
import { TrnActionAvailability, TrnButton } from '@trinity/components/controls';
import { TrnIconComponent } from '@trinity/components/foundations';
import { TrnBadge } from '@trinity/components/generic-content';
import { serverNameOfUserId } from '@trinity/data-access/room-administration';
import { DateTimeFormatService } from '@trinity/platform-native';
import { ServerAdminNavigation } from '../server-admin-navigation';
import { actingOffer } from '../shared/acting-offer';
import { AdminListStatusComponent } from '../shared/admin-list-status.component';
import { KeepListFocusDirective } from '../shared/keep-list-focus.directive';
import { isUnsupported } from '../shared/server-admin-failure';
import { serverAdminTranslator } from '../shared/server-admin-translator';
import { UnmanagedNoteComponent } from '../shared/unmanaged-note.component';
import { SignUpCodeActions } from './sign-up-code-actions';
import { codeUsage, endedStateText } from './sign-up-code-text';
import { SignUpCodesStore, type ListedCode } from './sign-up-codes-store';

/** The codes people can sign up with on the acting account's server. */
@Component({
  selector: 'trn-server-admin-sign-up-codes',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './sign-up-codes.component.html',
  providers: [SignUpCodesStore],
  imports: [
    AdminListStatusComponent,
    KeepListFocusDirective,
    TranslocoDirective,
    TrnActionAvailability,
    TrnBadge,
    TrnButton,
    TrnIconComponent,
    UnmanagedNoteComponent,
  ],
})
export class SignUpCodesComponent {
  private readonly nav = inject(ServerAdminNavigation);
  private readonly format = inject(DateTimeFormatService);
  private readonly translate = serverAdminTranslator();

  protected readonly offer = actingOffer();
  protected readonly store = inject(SignUpCodesStore);
  protected readonly list = this.store.list;
  protected readonly actions = new SignUpCodeActions();
  protected readonly isUnsupported = computed(() =>
    isUnsupported(this.list.error()),
  );
  protected readonly server = computed(() =>
    serverNameOfUserId(this.nav.accountId() ?? ''),
  );
  /** What the server asks for at sign-up; null for no note, as long as that isn't known. */
  protected readonly note = computed(() =>
    this.isUnsupported() ? null : this.store.mode(),
  );

  constructor() {
    effect(() => {
      // Read because `headingAction` starts over with the path.
      this.nav.path();
      this.nav.headingAction.set(
        this.offer()?.accounts === 'available' && !this.isUnsupported()
          ? {
              text: this.translate()('serverAdmin.codes.new.button'),
              icon: 'plus',
              testId: 'server-admin-codes-new',
              busy: this.actions.busy(),
              run: () => this.actions.create(),
            }
          : null,
      );
    });
  }

  protected endedState(code: ListedCode): string | null {
    return endedStateText(this.translate(), code);
  }

  protected usage(code: ListedCode): string {
    return codeUsage(this.translate(), code, (time) =>
      this.format.dateOnly(time),
    );
  }
}
