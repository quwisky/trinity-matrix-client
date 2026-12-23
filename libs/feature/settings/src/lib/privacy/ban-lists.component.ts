import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  FormField,
  FormRoot,
  form,
  submit,
  validate,
} from '@angular/forms/signals';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { TrnButton, TrnInput, TrnLabel } from '@trinity/components/controls';
import { EmptyStateComponent } from '@trinity/components/generic-content';
import {
  TrnAlertService,
  TrnSettingsGroupComponent,
  TrnToastService,
} from '@trinity/components/overlay';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import {
  PolicyListWriteError,
  PolicyListsService,
  WATCHED_POLICY_LISTS_MAX,
  policyListAddress,
  type PolicyListTarget,
  type PolicyListWriteRefusal,
  type WatchedPolicyList,
} from '@trinity/data-access/room-administration';
import { shownError } from '@trinity/util/ui';
import {
  type Observable,
  catchError,
  finalize,
  firstValueFrom,
  map,
  of,
  switchMap,
} from 'rxjs';
import { settingsTranslator } from '../shared/settings-translator';

interface AddFormModel {
  address: string;
}

type AddOutcome =
  'added' | 'already-watched' | 'cancelled' | 'failed' | PolicyListWriteRefusal;

/** What is said next to the field for each add that did not add. */
const NOTICE_KEYS = {
  'already-watched': 'settings.privacy.banLists.alreadyWatched',
  failed: 'settings.privacy.banLists.addFailed',
  'too-many-lists': 'settings.privacy.banLists.tooManyLists',
  'unreadable-account-data': 'settings.privacy.banLists.unreadable',
  'joined-not-saved': 'settings.privacy.banLists.joinedNotSaved',
} as const satisfies Record<Exclude<AddOutcome, 'added' | 'cancelled'>, string>;

/**
 * Settings › Privacy › Ban lists: the policy lists the active account watches. Watching a
 * list only marks the people on it; nothing here bans anyone.
 */
@Component({
  selector: 'trn-ban-lists',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './ban-lists.component.html',
  providers: [provideTranslocoScope('settings')],
  imports: [
    TranslocoDirective,
    EmptyStateComponent,
    FormField,
    FormRoot,
    TrnButton,
    TrnInput,
    TrnLabel,
    TrnSettingsGroupComponent,
  ],
})
export class BanListsComponent {
  private readonly policyLists = inject(PolicyListsService);
  private readonly matrix = inject(MatrixClientService);
  private readonly alert = inject(TrnAlertService);
  private readonly toast = inject(TrnToastService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly translate = settingsTranslator();
  private readonly model = signal<AddFormModel>({ address: '' });

  protected readonly shownError = shownError;
  protected readonly lists = this.policyLists.lists;
  protected readonly aliasReferences = this.policyLists.aliasReferences;
  protected readonly adding = signal(false);
  protected readonly removing = signal<ReadonlySet<string>>(new Set());
  /** Why the last add did nothing, said next to the field. */
  protected readonly notice = signal<string | null>(null);
  protected readonly description = computed(() => {
    const account = this.matrix.activeUserId();
    return this.matrix.accountIds().length > 1 && account
      ? this.translate()('settings.privacy.banLists.accountDescription', {
          account,
        })
      : this.translate()('settings.privacy.banLists.description');
  });

  protected readonly addForm = form(this.model, (path) => {
    validate(path.address, ({ value }) =>
      policyListAddress(value())
        ? undefined
        : {
            kind: 'room-address-shape',
            message: this.translate()(
              'settings.privacy.banLists.invalidAddress',
            ),
          },
    );
  });

  constructor() {
    this.policyLists
      .runProjection()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe();
  }

  protected add(): void {
    if (this.adding()) return;
    this.notice.set(null);
    void submit(this.addForm, {
      action: (field) => {
        const address = field().value().address.trim();
        this.adding.set(true);
        // Signal Forms owns the Promise callback; the write stays a cold Observable.
        return firstValueFrom(
          this.watchAddress(address).pipe(
            map((outcome) => {
              this.announce(outcome, address);
              return undefined;
            }),
            finalize(() => this.adding.set(false)),
            takeUntilDestroyed(this.destroyRef),
          ),
          { defaultValue: undefined },
        );
      },
    });
  }

  protected remove(list: WatchedPolicyList): void {
    if (this.removing().has(list.roomId)) return;
    const name = list.name ?? list.roomId;
    this.setRemoving(list.roomId, true);
    this.policyLists
      .unwatch(list.roomId)
      .pipe(
        finalize(() => this.setRemoving(list.roomId, false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: () =>
          this.toast.show(
            this.translate()('settings.privacy.banLists.removed', { name }),
            { duration: 5000 },
          ),
        error: () =>
          this.toast.show(
            this.translate()('settings.privacy.banLists.removeFailed', {
              name,
            }),
            { duration: 4000, variant: 'danger' },
          ),
      });
  }

  private watchAddress(address: string): Observable<AddOutcome> {
    return this.policyLists.lookUp(address).pipe(
      switchMap((target): Observable<AddOutcome> => {
        if (target.watched) return of('already-watched');
        return this.mayJoin(target, address).pipe(
          switchMap((agreed) =>
            agreed
              ? this.policyLists
                  .watch(target)
                  .pipe(map((): AddOutcome => 'added'))
              : of<AddOutcome>('cancelled'),
          ),
        );
      }),
      catchError((error: unknown) =>
        of<AddOutcome>(
          error instanceof PolicyListWriteError ? error.reason : 'failed',
        ),
      ),
    );
  }

  /** Joining shows this account to the list's room, so it is asked for first. */
  private mayJoin(
    target: PolicyListTarget,
    address: string,
  ): Observable<boolean> {
    if (target.joined) return of(true);
    const text = this.translate();
    return this.alert.confirm$({
      header: text('settings.privacy.banLists.joinTitle'),
      message: text('settings.privacy.banLists.joinMessage', {
        address,
        roomId: target.roomId,
        account: this.matrix.activeUserId(),
      }),
      confirmText: text('settings.privacy.banLists.join'),
      cancelText: text('settings.privacy.banLists.cancel'),
    });
  }

  private announce(outcome: AddOutcome, address: string): void {
    const text = this.translate();
    if (outcome === 'added') {
      this.addForm().reset({ address: '' });
      this.toast.show(text('settings.privacy.banLists.added', { address }), {
        duration: 2500,
      });
    } else if (outcome !== 'cancelled') {
      this.notice.set(
        text(NOTICE_KEYS[outcome], { max: WATCHED_POLICY_LISTS_MAX }),
      );
    }
  }

  private setRemoving(roomId: string, on: boolean): void {
    this.removing.update((current) => {
      const next = new Set(current);
      if (on) next.add(roomId);
      else next.delete(roomId);
      return next;
    });
  }
}
