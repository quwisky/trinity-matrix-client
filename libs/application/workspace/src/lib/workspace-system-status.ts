import { InjectionToken, type Signal } from '@angular/core';
import type { Observable } from 'rxjs';

/**
 * Which encryption prompt the global banner slot holds. The same kinds as Trust's slot
 * forecast; the application composition asserts that the two stay identical.
 */
export type SlotForecast =
  'needs-setup' | 'needs-recovery' | 'needs-verification' | 'setup-elsewhere';

/** The banners that can hold the one global banner slot. */
export type BannerSlotKind =
  'status' | 'encryption' | 'sign-in-again' | 'sliding-sync-lost';

/** The encryption prompt laid out in the global banner slot. */
export interface BannerPrompt {
  readonly kind: SlotForecast;
  /**
   * Layout only: the prompt holds its space but is hidden, unannounced and inert. True for
   * a forecast the live status has not confirmed, and for a held prompt the live status no
   * longer supports while a press keeps the slot unchanged.
   */
  readonly placeholder: boolean;
}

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
  | { readonly kind: 'limited'; readonly message: string };

/** Navigation access to application-owned health and its startup-safe status surface. */
export interface WorkspaceSystemStatus {
  readonly hasProblems: Signal<boolean>;
  /** Which prompt owns the one global banner slot; `null` means no global banner. */
  readonly bannerSlot: Signal<BannerSlotKind | null>;
  /**
   * Whether the slot has held the status notice in this session, so a prompt that may
   * replace it keeps the notice's height instead of moving the page below the slot.
   */
  readonly bannerSlotReserved: Signal<boolean>;
  /**
   * The encryption prompt the live status asks for, even while the slot holds it back, so a
   * screen reader hears it at once; `null` when none is confirmed.
   */
  readonly announcedPrompt: Signal<SlotForecast | null>;
  /**
   * The encryption prompt the slot holds, held with the slot while a pointer is pressed;
   * `null` unless {@link bannerSlot} is `'encryption'`.
   */
  readonly bannerPrompt: Signal<BannerPrompt | null>;
  /**
   * The account whose server stopped offering sliding sync: one restarting first, then the
   * active account, then the others; `null` when none is left undismissed. Held with {@link bannerSlot} while a pointer is pressed.
   */
  readonly slidingSyncLostAccount: Signal<string | null>;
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
   * layout. From here on, on a compact layout, a non-blocking banner that arrives waits
   * until {@link releaseLateBanners} instead of pushing the page down.
   */
  shellDisplayed(compact: Signal<boolean>): void;
  /** The rooms shell left the screen: nothing waits any more. */
  shellLeft(): void;
  /** The person switched page or room, so nothing is being read: waiting banners appear. */
  releaseLateBanners(): void;
  /**
   * A banner of the same kind as the slot's: `want` says whether it should show. While it is
   * held back, or a pointer is pressed, it keeps its last value; `urgent` shows it at once.
   */
  settleBanner(
    want: Signal<boolean>,
    urgent?: Signal<boolean>,
  ): Signal<boolean>;
  /** Hide the encryption prompt for the active Account until the next app start. */
  dismissEncryption(): void;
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
