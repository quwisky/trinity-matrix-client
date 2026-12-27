import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  afterRenderEffect,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { toSignal } from '@angular/core/rxjs-interop';
import { map, shareReplay, timer } from 'rxjs';
import { TrnButton } from '@trinity/components/controls';
import { TrnIconComponent } from '@trinity/components/foundations';
import { TrnBadge } from '@trinity/components/generic-content';
import { TrnToastService } from '@trinity/components/overlay';
import { type PresenceDetails } from '@trinity/data-access/identity';
import { type MemberSummary } from '@trinity/data-access/room-administration';
import { type UserSessions, type UserTrust } from '@trinity/data-access/trust';
import { DateTimeFormatService } from '@trinity/platform-native';
import { relativeTimeLabel } from '../../shared/relative-time';
import { roomsTranslator } from '../../shared/rooms-translator';
import { VerifyNeedsSetupComponent } from '../../shared/verify-needs-setup.component';
import { IdentityChangeActionsComponent } from '../../identity-change/identity-change-actions.component';

const PRESENCE_LABEL = {
  online: 'roomSettings.memberInfo.presenceOnline',
  unavailable: 'roomSettings.memberInfo.presenceAway',
  offline: 'roomSettings.memberInfo.presenceOffline',
} as const;

// Open cards share a minute tick so "Last seen" stays current; the last unmount releases it.
const clock = timer(60_000, 60_000).pipe(
  map(() => Date.now()),
  shareReplay({ bufferSize: 1, refCount: true }),
);

let nextSessionsPanelId = 0;

/** The member card's Profile tab: quick actions, then the Status, Global name and Sessions rows. */
@Component({
  selector: 'trn-member-profile-tab',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('roomSettings')],
  imports: [
    TranslocoDirective,
    IdentityChangeActionsComponent,
    TrnBadge,
    TrnButton,
    TrnIconComponent,
    VerifyNeedsSetupComponent,
  ],
  templateUrl: './member-profile-tab.component.html',
})
export class MemberProfileTabComponent {
  private readonly toast = inject(TrnToastService);
  private readonly dateTime = inject(DateTimeFormatService);
  private readonly translate = roomsTranslator();
  private readonly now = toSignal(clock, { initialValue: Date.now() });
  private readonly sessionsToggle =
    viewChild<ElementRef<HTMLElement>>('sessionsToggle');
  private readonly sessionsRetry =
    viewChild<ElementRef<HTMLElement>>('sessionsRetry');
  private readonly sessionsList =
    viewChild<ElementRef<HTMLElement>>('sessionsList');
  /** A retry took focus from Try again; a repeat failure gives it back. */
  private refocusRetry = false;

  readonly member = input.required<MemberSummary>();
  readonly isSelf = input.required<boolean>();
  readonly trust = input.required<UserTrust | null>();
  /** The Account {@link trust} is the view of. */
  readonly trustAccountId = input.required<string | null>();
  readonly presence = input.required<PresenceDetails | null>();
  /** Null unless the person's global display name differs from their name in this room. */
  readonly globalName = input.required<string | null>();
  readonly showIdentityActions = input.required<boolean>();
  /** Null hides the Sessions row: no crypto, your own card, or another Account's card. */
  readonly sessions = input.required<UserSessions | null>();
  /** This device cannot sign other users, so Verify gives way to finishing its setup. */
  readonly verifyBlocked = input(false);

  readonly messageUser = output<void>();
  readonly verify = output<void>();
  /** A trust flow is opening; the host closes so the card does not cover it. */
  readonly setupOpened = output<void>();
  /** The clipboard refused the id; the host selects its user id handle for a manual copy. */
  readonly copyFailed = output<void>();
  /** The Sessions row opened: the moment a network read is allowed. */
  readonly sessionsOpened = output<void>();
  readonly sessionsClosed = output<void>();
  readonly sessionsRetried = output<void>();

  readonly sessionsPanelId = `member-info-sessions-${nextSessionsPanelId++}`;

  /** Follows the member, because a settings card shows the next person without being rebuilt. */
  readonly sessionsOpen = linkedSignal({
    source: () => this.member().userId,
    computation: () => false,
  });

  /** An open row with nothing to list yet. */
  readonly sessionsLoading = computed(() => {
    const kind = this.sessions()?.kind;
    return this.sessionsOpen() && (kind === 'loading' || kind === 'unknown');
  });

  /** Set after a render: a list that fits has nothing to scroll, so no keyboard stop. */
  readonly sessionsListScrolls = signal(false);

  readonly sessionsCount = computed(() => {
    const sessions = this.sessions();
    if (sessions?.kind !== 'checked' && sessions?.kind !== 'unchecked') {
      return null;
    }
    const total = sessions.sessions.length;
    if (total === 0) return null;
    const notVerified = sessions.sessions.filter(
      (session) => session.verified === false,
    ).length;
    return notVerified > 0
      ? this.translate()('roomSettings.memberInfo.sessionsCountUnverified', {
          count: total,
          notVerified,
        })
      : this.translate()('roomSettings.memberInfo.sessionsCount', {
          count: total,
        });
  });

  /**
   * The one "Verify {name} to check their sessions" message, split around the name so the
   * template can isolate that untrusted text in a `<bdi>`.
   */
  readonly sessionsPrompt = computed(() => {
    const [before, after = ''] = this.translate()(
      'roomSettings.memberInfo.verifyToCheck',
      { name: '\u0000' },
    ).split('\u0000');
    return { before, after };
  });

  readonly canVerify = computed(
    () =>
      !this.isSelf() &&
      this.showIdentityActions() &&
      this.trust() === 'unverified',
  );

  /** A changed identity, or an ended verification, to answer in place of plain Verify. */
  readonly identityChange = computed(() => {
    const trust = this.trust();
    const accountId = this.trustAccountId();
    if (this.isSelf() || !this.showIdentityActions() || !accountId) return null;
    return trust === 'identity-changed' ||
      trust === 'verified-identity-changed' ||
      trust === 'needs-reverification'
      ? {
          accountId,
          userId: this.member().userId,
          name: this.member().roomDisplayName,
          trust,
        }
      : null;
  });

  readonly status = computed(() => {
    const presence = this.presence();
    if (!presence) return null;
    const state =
      presence.state === 'offline' && presence.lastActiveAt !== null
        ? this.translate()('roomSettings.memberInfo.lastSeen', {
            time: relativeTimeLabel(
              presence.lastActiveAt,
              this.now(),
              this.dateTime.prefs().locales,
              this.translate()('rooms.shared.justNow'),
            ),
          })
        : this.translate()(PRESENCE_LABEL[presence.state]);
    return presence.statusMessage
      ? this.translate()('roomSettings.memberInfo.statusWithMessage', {
          state,
          message: presence.statusMessage,
        })
      : state;
  });

  constructor() {
    // An Account switch can rebuild the state behind a row left open, and only an open row loads.
    effect(() => {
      if (this.sessionsOpen() && this.sessions()?.kind === 'unknown') {
        untracked(() => this.sessionsOpened.emit());
      }
    });
    effect(() => {
      const kind = this.sessions()?.kind;
      const retry = this.sessionsRetry()?.nativeElement;
      if (!this.refocusRetry || kind === 'loading') return;
      if (kind !== 'failed') {
        this.refocusRetry = false;
      } else if (retry) {
        this.refocusRetry = false;
        retry.focus();
      }
    });
    afterRenderEffect(() => {
      this.sessions();
      const list = this.sessionsList()?.nativeElement;
      this.sessionsListScrolls.set(
        !!list && list.scrollHeight > list.clientHeight,
      );
    });
  }

  toggleSessions(): void {
    const open = !this.sessionsOpen();
    this.sessionsOpen.set(open);
    if (open) this.sessionsOpened.emit();
    else this.sessionsClosed.emit();
  }

  /** Try again leaves the page while loading, so focus waits on the row rather than the body. */
  retrySessions(): void {
    this.refocusRetry = true;
    this.sessionsToggle()?.nativeElement.focus();
    this.sessionsRetried.emit();
  }

  /**
   * Copy the member's user id, confirming with a toast only once the write has resolved:
   * a rejected write (denied permission, non-secure context) must not be reported as success.
   */
  copyId(): void {
    const value = this.member().userId;
    let write: Promise<void>;
    try {
      const clipboard = navigator.clipboard;
      write =
        typeof clipboard?.writeText === 'function'
          ? clipboard.writeText(value)
          : Promise.reject(new Error('Clipboard API unavailable'));
    } catch (error) {
      write = Promise.reject(error);
    }
    void write.then(
      () =>
        this.toast.show(
          this.translate()('roomSettings.memberInfo.userIdCopied'),
          { duration: 2000 },
        ),
      () => {
        this.copyFailed.emit();
        this.toast.show(
          this.translate()('roomSettings.memberInfo.userIdCopyFailed'),
          { duration: 5000, variant: 'danger' },
        );
      },
    );
  }
}
