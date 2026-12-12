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
import {
  AvatarComponent,
  EmptyStateComponent,
} from '@trinity/components/generic-content';
import {
  TrnSettingsGroupComponent,
  TrnToastService,
} from '@trinity/components/overlay';
import {
  IgnoredUsersService,
  type IgnoredUser,
} from '@trinity/data-access/identity';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { initialOf, isValidUserId } from '@trinity/util/matrix';
import { shownError } from '@trinity/util/ui';
import { catchError, finalize, firstValueFrom, map, of } from 'rxjs';
import { settingsTranslator } from '../shared/settings-translator';

interface BlockFormModel {
  userId: string;
}

/** Settings › Privacy › Blocked users: the active account's ignore list, and adding to it. */
@Component({
  selector: 'trn-blocked-users',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './blocked-users.component.html',
  providers: [provideTranslocoScope('settings')],
  imports: [
    TranslocoDirective,
    AvatarComponent,
    EmptyStateComponent,
    FormField,
    FormRoot,
    TrnButton,
    TrnInput,
    TrnLabel,
    TrnSettingsGroupComponent,
  ],
})
export class BlockedUsersComponent {
  private readonly ignoredUsers = inject(IgnoredUsersService);
  private readonly matrix = inject(MatrixClientService);
  private readonly toast = inject(TrnToastService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly translate = settingsTranslator();
  private readonly model = signal<BlockFormModel>({ userId: '' });

  protected readonly shownError = shownError;
  protected readonly users = this.ignoredUsers.ignoredUsers;
  protected readonly blocking = signal(false);
  protected readonly unblocking = signal<ReadonlySet<string>>(new Set());
  protected readonly description = computed(() => {
    const account = this.matrix.activeUserId();
    return this.matrix.accountIds().length > 1 && account
      ? this.translate()('settings.privacy.blocked.accountDescription', {
          account,
        })
      : this.translate()('settings.privacy.blocked.description');
  });

  protected readonly blockForm = form(this.model, (path) => {
    validate(path.userId, ({ value }) => {
      const userId = value().trim();
      if (!isValidUserId(userId)) {
        return {
          kind: 'user-id-shape',
          message: this.translate()('settings.privacy.blocked.invalidId'),
        };
      }
      if (userId === this.matrix.activeUserId()) {
        return {
          kind: 'self',
          message: this.translate()('settings.privacy.blocked.self'),
        };
      }
      if (this.users().some((user) => user.userId === userId)) {
        return {
          kind: 'already-blocked',
          message: this.translate()('settings.privacy.blocked.alreadyBlocked', {
            userId,
          }),
        };
      }
      return undefined;
    });
  });

  constructor() {
    this.ignoredUsers
      .runProjection()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe();
  }

  protected nameOf(user: IgnoredUser): string {
    return user.displayName ?? user.userId;
  }

  protected initialFor(user: IgnoredUser): string {
    return initialOf(this.nameOf(user));
  }

  protected block(): void {
    if (this.blocking()) return;
    void submit(this.blockForm, {
      action: (field) => {
        const userId = field().value().userId.trim();
        this.blocking.set(true);
        // Signal Forms owns the Promise callback; the write stays a cold Observable.
        return firstValueFrom(
          this.ignoredUsers.ignore(userId).pipe(
            map(() => {
              this.blockForm().reset({ userId: '' });
              this.toast.show(
                this.translate()('settings.privacy.blocked.blocked', {
                  userId,
                }),
                { duration: 2500 },
              );
              return undefined;
            }),
            catchError(() => {
              this.toast.show(
                this.translate()('settings.privacy.blocked.blockFailed', {
                  userId,
                }),
                { duration: 4000, variant: 'danger' },
              );
              return of(undefined);
            }),
            finalize(() => this.blocking.set(false)),
            takeUntilDestroyed(this.destroyRef),
          ),
          { defaultValue: undefined },
        );
      },
    });
  }

  protected unblock(user: IgnoredUser): void {
    if (this.unblocking().has(user.userId)) return;
    const name = this.nameOf(user);
    this.setUnblocking(user.userId, true);
    this.ignoredUsers
      .unignore(user.userId)
      .pipe(
        finalize(() => this.setUnblocking(user.userId, false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: () =>
          this.toast.show(
            this.translate()('settings.privacy.blocked.unblocked', { name }),
            { duration: 5000 },
          ),
        error: () =>
          this.toast.show(
            this.translate()('settings.privacy.blocked.unblockFailed', {
              name,
            }),
            { duration: 4000, variant: 'danger' },
          ),
      });
  }

  private setUnblocking(userId: string, on: boolean): void {
    this.unblocking.update((current) => {
      const next = new Set(current);
      if (on) next.add(userId);
      else next.delete(userId);
      return next;
    });
  }
}
