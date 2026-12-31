import { DestroyRef, inject, signal } from '@angular/core';
import { TrnDialogRef, TrnToastService } from '@trinity/components/overlay';
import { IdentityService } from '@trinity/data-access/identity';
import { errorText } from '@trinity/util/matrix';
import { type Observable } from 'rxjs';
import { settingsTranslator } from '../shared/settings-translator';

interface SheetSaveOptions<T> {
  readonly check?: (value: T) => string | null;
  readonly formatError?: (error: unknown) => string;
}

/** The one save of a profile sheet. Create it in the sheet's injection context. */
export class SheetSave {
  private readonly sheet = inject(TrnDialogRef);
  private readonly destroyRef = inject(DestroyRef);
  private readonly identity = inject(IdentityService);
  private readonly toast = inject(TrnToastService);
  private readonly translate = settingsTranslator();
  private readonly busyState = signal(false);
  private readonly errorState = signal<string | null>(null);

  readonly busy = this.busyState.asReadonly();
  readonly error = this.errorState.asReadonly();

  /**
   * Closes the sheet when saved. `check` may return a message instead, for a server that
   * answered but did not do what was asked. Closing the sheet does not cancel the write; a
   * failure after that is a toast. After an account change there is no toast and no `check`.
   */
  run<T>(request: Observable<T>, options: SheetSaveOptions<T> = {}): void {
    if (this.busy()) {
      return;
    }
    const accountId = this.identity.activeUserId();
    let problem: string | null = null;
    this.busyState.set(true);
    this.clearError();
    request.subscribe({
      next: (value) => {
        if (accountId === this.identity.activeUserId()) {
          problem = options.check?.(value) ?? null;
        }
      },
      error: (error: unknown) =>
        this.settle(
          options.formatError?.(error) ?? errorText(error, this.translate()),
          accountId,
        ),
      complete: () => this.settle(problem, accountId),
    });
  }

  clearError(): void {
    this.errorState.set(null);
  }

  private settle(problem: string | null, accountId: string | null): void {
    this.busyState.set(false);
    if (problem === null) {
      this.sheet.close();
    } else if (!this.destroyRef.destroyed) {
      this.errorState.set(problem);
    } else if (accountId === this.identity.activeUserId()) {
      this.toast.show(problem, { variant: 'danger' });
    }
  }
}
