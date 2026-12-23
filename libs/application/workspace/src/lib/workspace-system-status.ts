import { InjectionToken, type Signal } from '@angular/core';
import type { Observable } from 'rxjs';

/**
 * Which encryption prompt an attention item asks for. The same kinds as Trust's slot forecast;
 * the application composition asserts that the two stay identical.
 */
export type SlotForecast =
  'needs-setup' | 'needs-recovery' | 'needs-verification' | 'setup-elsewhere';

/** One notice that asks for attention, in the list the status surface shows. */
export type AttentionItem =
  | {
      readonly kind: 'encryption';
      readonly prompt: SlotForecast;
      /** Not yet confirmed by the live trust status. */
      readonly forecast: boolean;
    }
  | { readonly kind: 'sign-in-again'; readonly accountId: string }
  | { readonly kind: 'sliding-sync-lost'; readonly accountId: string }
  | { readonly kind: 'account-suspended'; readonly accountId: string }
  | { readonly kind: 'limited'; readonly message: string };

/** Navigation access to application-owned health and its startup-safe status surface. */
export interface WorkspaceSystemStatus {
  readonly hasProblems: Signal<boolean>;
  /** Undismissed notices, in display order. */
  readonly attention: Signal<readonly AttentionItem[]>;
  /** The blocking problem's one-line text; `null` when nothing blocks. */
  readonly blockingMessage: Signal<string | null>;
  /** Accounts on their way to classic sync. */
  readonly switchingToClassic: Signal<ReadonlySet<string>>;
  /** Restart the account on classic sync; joins a switch already running and never errors. */
  switchToClassic(userId: string): Observable<void>;
  /** Reload the app once the sends and uploads of every account are through, or after a wait. */
  restartApp(): Observable<void>;
  /**
   * The rooms shell is on screen; `compact` says whether it is the one-page-at-a-time phone
   * layout. From here on, on a compact layout, a non-urgent notice that arrives waits
   * until {@link releaseLateBanners} instead of pushing the page down.
   */
  shellDisplayed(compact: Signal<boolean>): void;
  /** The rooms shell left the screen: nothing waits any more. */
  shellLeft(): void;
  /** The person switched page or room, so nothing is being read: waiting banners appear. */
  releaseLateBanners(): void;
  /**
   * A notice that moves the page when it shows: `want` is what it should show, falsy for
   * nothing. While it is held back, or a pointer is pressed, it keeps its last value;
   * `urgent` shows it at once.
   */
  settleBanner<T>(want: Signal<T>, urgent?: Signal<boolean>): Signal<T>;
  /** Hide this kind of encryption prompt for the active Account until the next app start. */
  dismissEncryption(prompt: SlotForecast): void;
  /** Dismiss every non-blocking capability problem shown now. */
  dismissLimited(): void;
  /** Hide the prompt to sign in again for the active Account until the next app start. */
  dismissSignInAgain(): void;
  /** Hide the sliding sync notice for this account until the next app start. */
  dismissSlidingSyncLost(userId: string): void;
  /** Open System status; closing it returns focus to whatever had it. */
  show(): void;
}

export const WORKSPACE_SYSTEM_STATUS =
  new InjectionToken<WorkspaceSystemStatus>('WORKSPACE_SYSTEM_STATUS');
