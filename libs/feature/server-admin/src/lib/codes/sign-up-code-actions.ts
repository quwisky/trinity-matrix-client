import { DestroyRef, computed, inject, signal } from '@angular/core';
import {
  TrnAlertService,
  TrnSurfaceService,
  TrnToastService,
} from '@trinity/components/overlay';
import { serverNameOfUserId } from '@trinity/data-access/room-administration';
import {
  ServerAdminAccessService,
  ServerAdminSignUpCodesService,
  type SignUpCode,
} from '@trinity/data-access/server-admin';
import { describeMatrixRequestFailure } from '@trinity/util/matrix';
import { EMPTY, Observable, of, switchMap, tap } from 'rxjs';
import { ServerAdminNavigation } from '../server-admin-navigation';
import { actingOffer } from '../shared/acting-offer';
import { AdminAction } from '../shared/admin-action';
import { askInDialog$ } from '../shared/ask-in-dialog';
import { serverAdminTranslator } from '../shared/server-admin-translator';
import {
  NewCodeDialogComponent,
  type NewCodeLimits,
} from './new-code-dialog.component';
import { SignUpCodeDialogComponent } from './sign-up-code-dialog.component';
import {
  SignUpCodesStore,
  withState,
  type ListedCode,
} from './sign-up-codes-store';

/** What taking a code out of use is called, by whether the server can delete codes. */
const RETIRING = {
  delete: {
    operation: 'delete a sign-up code',
    question: 'deleteCode',
    done: 'serverAdmin.codes.deleted',
    failed: 'serverAdmin.codes.deleteFailed',
    uncertain: 'serverAdmin.codes.deleteUncertain',
  },
  revoke: {
    operation: 'revoke a sign-up code',
    question: 'revokeCode',
    done: 'serverAdmin.codes.wasRevoked',
    failed: 'serverAdmin.codes.revokeFailed',
    uncertain: 'serverAdmin.codes.revokeUncertain',
  },
} as const;

/**
 * Creates sign-up codes, and opens one to copy it or to delete or revoke it. One at a time. The
 * `subject` of each run is the server and never the code, as a message shows it. Build it in an
 * injection context.
 */
export class SignUpCodeActions {
  private readonly nav = inject(ServerAdminNavigation);
  private readonly store = inject(SignUpCodesStore);
  private readonly codes = inject(ServerAdminSignUpCodesService);
  private readonly access = inject(ServerAdminAccessService);
  private readonly alert = inject(TrnAlertService);
  private readonly surfaces = inject(TrnSurfaceService);
  private readonly toast = inject(TrnToastService);
  private readonly offer = actingOffer();
  private readonly destroyRef = inject(DestroyRef);
  private readonly translate = serverAdminTranslator();
  private readonly address = computed(() => {
    const accountId = this.nav.accountId();
    return accountId === null ? null : { accountId };
  });
  /** Two, so that the end of creating can open the new code. */
  private readonly creating = new AdminAction(this.address);
  private readonly opening = new AdminAction(this.address);
  private readonly latest = signal(this.creating);

  readonly busy = computed(() => this.creating.busy() || this.opening.busy());
  /** Why the last action failed, in the user's language; null once another has started. */
  readonly error = computed(() => this.latest().error());

  create(): void {
    const accountId = this.nav.accountId();
    if (accountId === null || this.busy()) return;
    const text = this.translate();
    const server = serverNameOfUserId(accountId);
    const address = this.address();
    // A new address even for the same account, once another one acted in between.
    const isLeft = () =>
      this.destroyRef.destroyed || this.address() !== address;
    this.latest.set(this.creating);
    this.creating.run({
      operation: 'create a sign-up code',
      subject: server,
      confirm$: (left$) =>
        askInDialog$<NewCodeLimits>(
          this.surfaces,
          NewCodeDialogComponent,
          {},
          left$,
        ),
      request: (limits) =>
        this.codes.create(accountId, limits).pipe(
          tap(() => {
            if (isLeft()) this.announceCreatedElsewhere(server);
          }),
        ),
      done: (code) => {
        this.store.reload();
        this.openFor(accountId, code);
      },
      reload: () => this.reloadList(),
      fallback: text('serverAdmin.codes.new.failed'),
      uncertain: text('serverAdmin.codes.new.uncertain'),
    });
  }

  open(code: ListedCode): void {
    const accountId = this.nav.accountId();
    if (accountId !== null && !this.busy()) this.openFor(accountId, code);
  }

  private openFor(accountId: string, code: SignUpCode): void {
    const text = this.translate();
    const server = serverNameOfUserId(accountId);
    const revokes = this.offer()?.by === 'sign-in-service';
    const words = RETIRING[revokes ? 'revoke' : 'delete'];
    this.latest.set(this.opening);
    this.opening.run({
      operation: words.operation,
      subject: server,
      confirm$: (left$) =>
        askInDialog$<'retire'>(
          this.surfaces,
          SignUpCodeDialogComponent,
          { code: withState(code), server, revokes },
          left$,
          code.revoked ? 'dialog' : undefined,
        ).pipe(
          switchMap((answer) =>
            answer === 'retire'
              ? this.confirmRetiring(words.question, left$)
              : of(false),
          ),
        ),
      request: () => this.codes.retire(accountId, code.id),
      done: () => {
        if (revokes) this.store.markRevoked(code.id);
        else this.store.list.remove(code.id);
        this.toast.show(text(words.done), { variant: 'success' });
      },
      reload: () => this.reloadList(),
      fallback: text(words.failed),
      uncertain: text(words.uncertain),
      reason: (error) => this.deletionRefusal(error, accountId),
    });
  }

  /** Without it, the admin may take the code for lost and create a second one. */
  private announceCreatedElsewhere(server: string | null): void {
    this.toast.show(
      this.translate()('serverAdmin.codes.createdElsewhere', { server }),
      { variant: 'success', duration: 0 },
    );
  }

  private confirmRetiring(
    question: string,
    left$: Observable<void>,
  ): Observable<boolean> {
    const text = this.translate();
    return this.alert.confirm$({
      header: text(`serverAdmin.question.${question}.title`),
      message: text(`serverAdmin.question.${question}.message`),
      confirmText: text(`serverAdmin.question.${question}.confirm`),
      variant: 'danger',
      closeWhen: left$,
    });
  }

  private reloadList(): Observable<never> {
    this.store.reload();
    return EMPTY;
  }

  private deletionRefusal(error: unknown, accountId: string): string | null {
    const { errcode } = describeMatrixRequestFailure(error).diagnostic;
    // The admin rights were checked again after the refusal, so they aren't what is missing.
    return errcode === 'M_FORBIDDEN' &&
      this.access.access().get(accountId) === 'admin'
      ? this.translate()('serverAdmin.codes.deleteRefused')
      : null;
  }
}
