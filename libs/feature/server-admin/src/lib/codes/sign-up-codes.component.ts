import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  linkedSignal,
} from '@angular/core';
import { TranslocoDirective } from '@jsverse/transloco';
import { TrnActionAvailability, TrnButton } from '@trinity/components/controls';
import { TrnIconComponent } from '@trinity/components/foundations';
import { TrnBadge } from '@trinity/components/generic-content';
import { serverNameOfUserId } from '@trinity/data-access/room-administration';
import {
  ServerAdminOfferService,
  type ServerAdminOffer,
} from '@trinity/data-access/server-admin';
import { DateTimeFormatService } from '@trinity/platform-native';
import { of } from 'rxjs';
import { ServerAdminNavigation } from '../server-admin-navigation';
import { actingOffer } from '../shared/acting-offer';
import { AdminAction } from '../shared/admin-action';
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
  private readonly offers = inject(ServerAdminOfferService);
  private readonly format = inject(DateTimeFormatService);
  private readonly translate = serverAdminTranslator();

  protected readonly offer = actingOffer();
  protected readonly store = inject(SignUpCodesStore);
  protected readonly list = this.store.list;
  protected readonly actions = new SignUpCodeActions();
  protected readonly asking = new AdminAction(
    computed(() => {
      const accountId = this.nav.accountId();
      return accountId === null ? null : { accountId };
    }),
  );
  /** Whatever may take Try again away together with the focus on it. */
  protected readonly focusable = {
    items: computed(() => [this.offer()]),
    loading: this.asking.busy,
  };
  /** Said once an account's note is gone, as the codes take its place without a word. */
  protected readonly isReached = linkedSignal<
    {
      readonly accountId: string | null;
      readonly accounts: ServerAdminOffer['accounts'] | undefined;
    },
    boolean
  >({
    source: () => ({
      accountId: this.nav.accountId(),
      accounts: this.offer()?.accounts,
    }),
    computation: (now, before) =>
      now.accounts === 'available' &&
      before?.source.accountId === now.accountId &&
      (before.value || before.source.accounts === 'unreachable'),
  });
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

  /** Never fails. */
  protected tryAgain(): void {
    const accountId = this.nav.accountId();
    if (accountId === null) return;
    this.asking.run({
      operation: 'ask again what can be managed',
      subject: null,
      confirm$: () => of(true),
      request: () => this.offers.retry(accountId),
      fallback: '',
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
