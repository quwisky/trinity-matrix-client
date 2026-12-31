import {
  DestroyRef,
  Injectable,
  computed,
  inject,
  signal,
} from '@angular/core';
import { TrnToastService } from '@trinity/components/overlay';
import {
  IdentityPresenceService,
  IdentityService,
} from '@trinity/data-access/identity';
import { type PresenceState } from '@trinity/util/matrix';
import { AsyncSubject, type Observable } from 'rxjs';
import { settingsTranslator } from '../shared/settings-translator';
import { PRESENCE_CHOICES } from './presence-choices';

/** An availability not published yet, with the account it was chosen for. */
interface PendingState {
  readonly state: PresenceState;
  readonly accountId: string | null;
}

/** A status message not published yet, with the account it was written for. */
interface PendingStatus {
  readonly text: string;
  readonly accountId: string | null;
  readonly result: AsyncSubject<void>;
}

/**
 * Publishes the availability and status message chosen on the page. Every write carries
 * both values, so writes never overlap: a waiting availability goes first, then a waiting
 * status. Page-scoped: provide it on the page, not in root.
 */
@Injectable()
export class OwnPresenceEditor {
  private readonly presence = inject(IdentityPresenceService);
  private readonly identity = inject(IdentityService);
  private readonly toast = inject(TrnToastService);
  private readonly translate = settingsTranslator();

  /** The newest choice, waiting or in flight. */
  private readonly pendingState = signal<PendingState | null>(null);
  /** The newest status, waiting or in flight. */
  private readonly pendingStatus = signal<PendingStatus | null>(null);
  private isPublishing = false;
  private isPageClosed = false;

  readonly publishedState = this.presence.myPresence;
  readonly publishedStatus = this.presence.myStatusMessage;

  /** The newest choice, saved or not; it falls back to the saved one when a write fails. */
  readonly selectedState = computed(() => {
    const pending = this.pendingState();
    return pending && this.isForActiveAccount(pending)
      ? pending.state
      : this.publishedState();
  });
  readonly selectedStatus = computed(() => {
    const pending = this.pendingStatus();
    return pending && this.isForActiveAccount(pending)
      ? pending.text
      : this.publishedStatus();
  });

  constructor() {
    this.presence.loadOwnPresence();
    inject(DestroyRef).onDestroy(() => (this.isPageClosed = true));
  }

  choose(state: PresenceState): void {
    this.pendingState.set({ state, accountId: this.identity.activeUserId() });
    this.publishNext();
  }

  /**
   * Starts at once, whether or not anyone subscribes. Emits once when saved and errors when it
   * failed. Completes silently when a newer status replaced it or the account changed.
   * A write already on its way still emits after an account change.
   */
  saveStatus(text: string): Observable<void> {
    const replaced = this.pendingStatus();
    const pending: PendingStatus = {
      text: text.trim(),
      accountId: this.identity.activeUserId(),
      result: new AsyncSubject<void>(),
    };
    this.pendingStatus.set(pending);
    replaced?.result.complete();
    this.publishNext();
    return pending.result.asObservable();
  }

  /**
   * Starts what waits, unless a write is in flight. Nothing starts once the page is closed:
   * a reopened page has its own queue, and the two would cross.
   */
  private publishNext(): void {
    if (this.isPublishing) {
      return;
    }
    const state = this.pendingState();
    if (
      state &&
      this.isForActiveAccount(state) &&
      state.state !== this.publishedState()
    ) {
      if (!this.isPageClosed) {
        this.publishState(state);
        return;
      }
      this.reportFailedSwitch(state.state);
    }
    this.pendingState.set(null);
    this.publishWaitingStatus();
  }

  private publishState(pending: PendingState): void {
    this.publish(pending.state, this.publishedStatus(), (failed) => {
      // A newer choice replaces this one, and a failure of this one no longer matters.
      if (this.pendingState() !== pending) {
        return;
      }
      this.pendingState.set(null);
      // The availability can be published even though the write then failed to finish;
      // saying it couldn't switch would contradict the selection.
      if (
        failed &&
        this.isForActiveAccount(pending) &&
        pending.state !== this.publishedState()
      ) {
        this.reportFailedSwitch(pending.state);
      }
    });
  }

  private reportFailedSwitch(state: PresenceState): void {
    const choice = PRESENCE_CHOICES.find((option) => option.state === state);
    if (choice) {
      this.toast.show(this.translate()(choice.failedKey), {
        variant: 'danger',
      });
    }
  }

  private publishWaitingStatus(): void {
    const status = this.pendingStatus();
    if (!status) {
      return;
    }
    if (!this.isForActiveAccount(status)) {
      this.pendingStatus.set(null);
      status.result.complete();
    } else if (status.text === this.publishedStatus()) {
      this.settleStatus(status, false);
    } else if (this.isPageClosed) {
      this.settleStatus(status, true);
    } else {
      this.publish(this.publishedState(), status.text, (failed) =>
        this.settleStatus(status, failed),
      );
    }
  }

  private settleStatus(pending: PendingStatus, failed: boolean): void {
    if (this.pendingStatus() === pending) {
      this.pendingStatus.set(null);
    }
    if (failed && this.isForActiveAccount(pending)) {
      pending.result.error(new Error('The status message was not saved'));
      return;
    }
    if (!failed) {
      pending.result.next();
    }
    pending.result.complete();
  }

  private publish(
    state: PresenceState,
    status: string,
    settled: (failed: boolean) => void,
  ): void {
    this.isPublishing = true;
    const settle = (failed: boolean): void => {
      this.isPublishing = false;
      settled(failed);
      this.publishNext();
    };
    // Not bound to the page's lifetime: closing it must not cancel a write on its way.
    this.presence
      .setOwnPresence(state, status)
      .subscribe({ error: () => settle(true), complete: () => settle(false) });
  }

  private isForActiveAccount(pending: PendingState | PendingStatus): boolean {
    return pending.accountId === this.identity.activeUserId();
  }
}
