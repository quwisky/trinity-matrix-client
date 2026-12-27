import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  DOCUMENT,
  ElementRef,
  computed,
  effect,
  inject,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { TranslocoService } from '@jsverse/transloco';
import { AppearanceEffects } from '@trinity/application/appearance';
import { WorkspaceNavigationService } from '@trinity/application/workspace';
import { TrnButton } from '@trinity/components/controls';
import { TrnAlertService, TrnToastService } from '@trinity/components/overlay';
import {
  CallRingService,
  CallService,
  type IncomingRing,
} from '@trinity/data-access/calls';
import { AccountIdentitiesService } from '@trinity/data-access/identity';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { filter } from 'rxjs';
import { RingToneService } from './ring-tone.service';
import { commonTranslator } from '@trinity/runtime/i18n';

/** The full-width bars at the top of the app frame, the ones global.scss gives the top inset. */
const TOP_BARS =
  '.app-frame > :is(trn-title-bar, trn-banner), .call-host__strip, .rooms-shell > :not(.rooms-workspace)';

/** After a shown ring changes, a press meant for the old one can still land on the new one. */
const PRESS_GUARD_MS = 1000;

/** The prompt and ring tone for a call coming in on any signed-in account. */
@Component({
  selector: 'trn-call-ring',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TrnButton],
  templateUrl: './call-ring.component.html',
})
export class CallRingComponent {
  private readonly ringService = inject(CallRingService);
  private readonly calls = inject(CallService);
  private readonly tone = inject(RingToneService);
  private readonly workspace = inject(WorkspaceNavigationService);
  private readonly clients = inject(MatrixClientService);
  private readonly identities = inject(AccountIdentitiesService);
  private readonly document = inject(DOCUMENT);
  private readonly toasts = inject(TrnToastService);
  private readonly alert = inject(TrnAlertService);
  private readonly appearance = inject(AppearanceEffects);
  private readonly destroyRef = inject(DestroyRef);
  private readonly transloco = inject(TranslocoService);
  private readonly join = viewChild<ElementRef<HTMLButtonElement>>('join');
  private shownId: string | null = null;
  private shownRingLeftAt = -Infinity;

  protected readonly t = commonTranslator();
  protected readonly ring = this.ringService.incomingRing;
  /** Viewport offset of the lowest top bar's bottom edge, so the prompt covers none of them. */
  protected readonly barsBottom = signal(0);

  /** A key under `call` in the `common` translation file. */
  protected readonly kind = computed(() => {
    const video = this.ring()?.video;
    return video === null ? 'ring.label' : video ? 'ring.video' : 'ring.voice';
  });

  /** Named only when it can be ambiguous. */
  protected readonly calledAccount = computed(() => {
    const ring = this.ring();
    if (!ring || this.clients.accountIds().length < 2) return null;
    return (
      this.identities.identities().get(ring.accountId)?.displayName ??
      ring.accountId
    );
  });

  constructor() {
    effect(() => {
      const ring = this.ring();
      const id = ring?.id ?? null;
      if (id === this.shownId) return;
      const takesOver = this.shownId !== null;
      if (takesOver) this.shownRingLeftAt = performance.now();
      this.shownId = id;
      if (ring) this.announce(ring, takesOver);
    });
    effect(() => {
      // Untracked: start() reads the sound preference, which must not restart the tone.
      const accountId = this.ring()?.accountId;
      // Stops first: a ring for an account with sound off must silence a tone already playing.
      untracked(() => {
        this.tone.stop();
        if (accountId) this.tone.start(accountId);
      });
    });
    this.destroyRef.onDestroy(() => this.tone.stop());
    effect((onCleanup) => {
      if (!this.ring()) return;
      onCleanup(this.trackTopBars());
    });
    effect(() => {
      const join = this.join()?.nativeElement;
      const focused = this.document.activeElement;
      // Never steals focus from the composer or any other element.
      if (join && (!focused || focused === this.document.body)) join.focus();
    });
  }

  /** `ring` is the one on screen when the user pressed. */
  protected accept(ring: IncomingRing): void {
    if (!this.isMeant(ring)) return;
    const active = this.calls.activeCall();
    // Joining ends the running call, so the user agrees first.
    if (
      !active ||
      active.state === 'failed' ||
      active.state === 'ending' ||
      active.state === 'ended'
    ) {
      return this.openAndJoin(ring);
    }
    this.alert
      .confirm$({
        header: this.transloco.translate('call.ring.leaveHeader', {
          room: active.roomName,
        }),
        confirmText: this.transloco.translate('call.ring.leave'),
        cancelText: this.transloco.translate('call.ring.cancel'),
        variant: 'danger',
      })
      .pipe(filter(Boolean), takeUntilDestroyed(this.destroyRef))
      .subscribe(() => {
        // The caller may have hung up while the dialog was open.
        if (this.ring()?.id === ring.id) this.openAndJoin(ring);
      });
  }

  protected decline(ring: IncomingRing): void {
    if (this.isMeant(ring)) this.ringService.decline();
  }

  protected onEscape(event: Event, ring: IncomingRing): void {
    // The rooms page's own Escape skips a handled key.
    event.preventDefault();
    this.decline(ring);
  }

  private announce(ring: IncomingRing, takesOver: boolean): void {
    const message = this.transloco.translate('call.ring.calling', {
      name: ring.callerName,
    });
    // A new prompt is read out on its own, unless a modal hides the app root it lives in; a
    // changed one never is.
    if (takesOver) this.toasts.announce(message, 'assertive');
    else this.toasts.announceWhileAppHidden(message, 'assertive');
  }

  private isMeant(ring: IncomingRing): boolean {
    return (
      this.ring()?.id === ring.id &&
      performance.now() - this.shownRingLeftAt >= PRESS_GUARD_MS
    );
  }

  private openAndJoin(ring: IncomingRing): void {
    // Navigating to another account's room switches to that account first.
    this.workspace
      .navigate({
        kind: 'room',
        accountId: ring.accountId,
        roomId: ring.roomId,
        origin: 'room-action',
      })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((outcome) => {
        // Anything else leaves the ring showing, so the user can retry or decline.
        if (outcome.kind !== 'ready') return;
        // Another call may have started ringing while the room opened.
        if (this.ring()?.id === ring.id) this.ringService.dismiss();
        if (ring.legacy) {
          // The caller may have hung up while the room opened.
          if (ring.legacy.state() === 'ringing') {
            this.calls.answerLegacy(ring.legacy, {
              video: ring.video ?? true,
              roomName: ring.callerName,
            });
          }
          return;
        }
        this.calls.start(ring.roomId, {
          video: ring.video ?? true,
          dm: true,
          theme: this.appearance.resolved()?.mode === 'dark' ? 'dark' : 'light',
          roomName: ring.callerName,
        });
      });
  }

  /** Follows the bars as they show, hide and resize; returns the cleanup. */
  private trackTopBars(): () => void {
    let bars: HTMLElement[] = [];
    const measure = (): void => {
      let bottom = 0;
      for (const bar of bars) {
        const rect = bar.getBoundingClientRect();
        if (rect.height > 0) bottom = Math.max(bottom, rect.bottom);
      }
      this.barsBottom.set(bottom);
    };
    const resizes = new ResizeObserver(measure);
    const track = (): void => {
      const next = [...this.document.querySelectorAll<HTMLElement>(TOP_BARS)];
      if (
        next.length !== bars.length ||
        next.some((bar, i) => bar !== bars[i])
      ) {
        bars = next;
        resizes.disconnect();
        for (const bar of bars) resizes.observe(bar);
      }
      measure();
    };
    // Bars come and go anywhere below the frame, inside a routed page too; the timeline's
    // mutations come in bursts, so measure at most once a frame.
    let frame: number | null = null;
    const mutations = new MutationObserver(() => {
      frame ??= requestAnimationFrame(() => {
        frame = null;
        track();
      });
    });
    mutations.observe(
      this.document.querySelector('.app-frame') ?? this.document.body,
      { childList: true, subtree: true },
    );
    track();
    return () => {
      if (frame !== null) cancelAnimationFrame(frame);
      mutations.disconnect();
      resizes.disconnect();
    };
  }
}
