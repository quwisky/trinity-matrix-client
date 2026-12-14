import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormField, form } from '@angular/forms/signals';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { TrnButton } from '@trinity/components/controls';
import { TrnSwitchComponent } from '@trinity/components/controls';
import { TrnInput } from '@trinity/components/controls';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import {
  KeywordRulesService,
  KeywordValidationError,
  PushRulesService,
  type KeywordRule,
} from '@trinity/data-access/notifications';
import {
  TrnSettingsGroupComponent,
  TrnSettingsRowComponent,
  TrnToastService,
} from '@trinity/components/overlay';
import { EmptyStateComponent } from '@trinity/components/generic-content';
import { Subject, takeUntil } from 'rxjs';
import { isImeKeydown } from '@trinity/util/ui';
import { settingsTranslator } from '../shared/settings-translator';
import { errorText } from '@trinity/util/matrix';

/**
 * The keyword list in Settings → Notifications: words that notify wherever they are said.
 *
 * Reads are synchronous snapshots off the synced push rules, re-read after every write rather
 * than patched optimistically: a keyword write is a create or delete against the server, and
 * showing a word that is not stored is worse than a moment's latency. A pending sound change
 * is the exception: see {@link optimisticSound}.
 */
@Component({
  selector: 'trn-keyword-rules',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './keyword-rules-block.component.html',
  providers: [provideTranslocoScope('settings')],
  imports: [
    TranslocoDirective,
    EmptyStateComponent,
    TrnSettingsRowComponent,
    TrnSettingsGroupComponent,
    FormField,
    TrnButton,
    TrnSwitchComponent,
    TrnInput,
  ],
})
export class KeywordRulesBlockComponent {
  private readonly keywordsSvc = inject(KeywordRulesService);
  private readonly matrix = inject(MatrixClientService);
  /** The section connects it; read here only for its revision. */
  private readonly push = inject(PushRulesService);
  private accountId: string | null | undefined;
  private readonly toast = inject(TrnToastService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly translate = settingsTranslator();

  private readonly keywordList = signal<readonly KeywordRule[]>([]);
  readonly keywords = this.keywordList.asReadonly();

  /**
   * Whether the account's rules have synced. "No keywords yet" is a claim we cannot make
   * before the first sync: the list is empty because nothing has arrived.
   */
  private readonly loaded = signal(false);
  readonly isEmpty = computed(
    () => this.loaded() && this.keywordList().length === 0,
  );
  readonly isLoading = computed(() => !this.loaded());

  /** True while an add is in flight; also the re-entrancy guard for {@link add}. */
  readonly adding = signal(false);
  /** Keywords with a write in flight, so their row's controls disable. */
  private readonly busy = signal<ReadonlySet<string>>(new Set());
  /**
   * Sound states shown ahead of the server, keyed by rule id (as the section's own toggles).
   *
   * `TrnSwitchComponent` flips itself on click and holds that in a `linkedSignal` over its
   * `checked` input, which only recomputes when the INPUT changes. Binding the input to this
   * map means a rejected write moves it back to the server's value, a real transition, so the
   * control resyncs without reaching into Helm internals or depending on a row's position.
   */
  private readonly optimisticSound = signal<ReadonlyMap<string, boolean>>(
    new Map(),
  );

  /** Emits on an account switch; releases the previous account's writes. */
  private readonly accountSwitches = new Subject<void>();

  /** The word being added. */
  private readonly keywordModel = signal({ word: '' });
  readonly keywordForm = form(this.keywordModel);
  /** The trimmed word in the field. One accessor, so the button and the write agree. */
  private readonly typedWord = (): string =>
    this.keywordForm.word().value().trim();
  /** Nothing typed — the Add button has nothing to do. */
  readonly nothingTyped = computed(() => this.typedWord().length === 0);

  constructor() {
    // Re-read on every sync of the active account's rules; on a switch, also drop the
    // previous account's writes, row state and half-typed word.
    effect(() => {
      const accountId = this.matrix.activeUserId();
      this.push.revision();
      untracked(() => {
        if (accountId !== this.accountId) {
          this.accountSwitches.next();
          this.adding.set(false);
          this.busy.set(new Set());
          this.optimisticSound.set(new Map());
          if (this.accountId !== undefined) {
            this.keywordForm().reset({ word: '' });
          }
          this.accountId = accountId;
        }
        this.reload();
      });
    });
  }

  isBusy(ruleId: string): boolean {
    return this.busy().has(ruleId);
  }

  /** What the row's Sound box should show: the pending value, else the server's. */
  soundOf(keyword: KeywordRule): boolean {
    return this.optimisticSound().get(keyword.ruleId) ?? keyword.sound;
  }

  /**
   * Enter in the field adds the keyword. `preventDefault` is defensive: this block sits in no
   * `<form>` today, but a bare Enter inside one submits it.
   */
  onEnter(event: Event): void {
    if (isImeKeydown(event)) return;
    event.preventDefault();
    this.add();
  }

  /** Add the typed word as a keyword. */
  add(): void {
    if (this.adding()) {
      return; // Enter pressed twice would otherwise race two identical writes
    }
    const word = this.typedWord();
    if (!word) {
      return; // nothing typed; no need to scold
    }
    const existing = this.keywordsSvc.find(word);
    // Refuse only an exact repeat: a keyword another client switched off must be re-addable
    // (the only way to switch it on), and so must a different spelling, which the service
    // re-points rather than duplicates.
    if (existing?.enabled && existing.pattern === word) {
      this.toast.show(
        this.translate()('settings.notifications.keywords.duplicate', { word }),
        { duration: 3000, variant: 'danger' },
      );
      return;
    }
    this.adding.set(true);
    this.keywordsSvc
      .add(word)
      .pipe(
        takeUntil(this.accountSwitches),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: () => {
          this.adding.set(false);
          this.keywordForm().reset({ word: '' });
          this.reload();
        },
        error: (error: unknown) => {
          this.adding.set(false);
          // The write may have half-applied — the rule created, the enable or the re-read
          // failed — so re-read rather than assume the list is unchanged.
          this.reload();
          this.toast.show(
            this.messageFor(
              error,
              this.translate()('settings.notifications.keywords.addFailed', {
                word,
              }),
            ),
            { duration: 4000, variant: 'danger' },
          );
        },
      });
  }

  /** Stop notifying on a keyword. */
  remove(keyword: KeywordRule): void {
    this.setBusy(keyword.ruleId, true);
    this.keywordsSvc
      .remove(keyword.ruleId)
      .pipe(
        takeUntil(this.accountSwitches),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: () => {
          this.setBusy(keyword.ruleId, false);
          this.reload();
        },
        error: () => {
          this.setBusy(keyword.ruleId, false);
          this.reload();
          this.toast.show(
            this.translate()('settings.notifications.keywords.removeFailed', {
              word: keyword.pattern,
            }),
            { duration: 4000, variant: 'danger' },
          );
        },
      });
  }

  /** Turn a keyword's sound on or off. */
  toggleSound(keyword: KeywordRule, sound: boolean): void {
    this.setBusy(keyword.ruleId, true);
    this.setOptimisticSound(keyword.ruleId, sound);
    this.keywordsSvc
      .setSound(keyword.ruleId, sound)
      .pipe(
        takeUntil(this.accountSwitches),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: () => {
          this.setBusy(keyword.ruleId, false);
          this.reload();
          this.clearOptimisticSound(keyword.ruleId);
        },
        error: () => {
          this.setBusy(keyword.ruleId, false);
          // Back to the server's value and re-read: the write may have landed with only the
          // response lost.
          this.setOptimisticSound(keyword.ruleId, keyword.sound);
          this.reload();
          this.toast.show(
            this.translate()('settings.notifications.keywords.updateFailed', {
              word: keyword.pattern,
            }),
            { duration: 4000, variant: 'danger' },
          );
        },
      });
  }

  /**
   * Repeat the service's own words only when they were written for the user — a rejected
   * glob explains itself; the raw text of a 429 does not.
   */
  private messageFor(error: unknown, fallback: string): string {
    return error instanceof KeywordValidationError
      ? errorText(error, this.translate())
      : fallback;
  }

  private reload(): void {
    this.keywordList.set(this.keywordsSvc.keywords());
    this.loaded.set(this.keywordsSvc.hasLoaded());
  }

  private setOptimisticSound(ruleId: string, sound: boolean): void {
    this.optimisticSound.update((current) =>
      new Map(current).set(ruleId, sound),
    );
  }

  private clearOptimisticSound(ruleId: string): void {
    this.optimisticSound.update((current) => {
      const next = new Map(current);
      next.delete(ruleId);
      return next;
    });
  }

  private setBusy(ruleId: string, on: boolean): void {
    this.busy.update((current) => {
      const next = new Set(current);
      if (on) {
        next.add(ruleId);
      } else {
        next.delete(ruleId);
      }
      return next;
    });
  }
}
