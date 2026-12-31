import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  type OnInit,
  computed,
  inject,
  input,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { WorkspaceApplicationSurfaceService } from '@trinity/application/workspace';
import { TrnButton } from '@trinity/components/controls';
import { TrnIconComponent } from '@trinity/components/foundations';
import { TrnBadge } from '@trinity/components/generic-content';
import { TrnSettingsRowComponent } from '@trinity/components/overlay';
import { HomeserverInfoService } from '@trinity/data-access/homeserver';
import { AccountIdentitiesService } from '@trinity/data-access/identity';
import {
  ServerAdminAccessService,
  type ServerAdminAccess,
} from '@trinity/data-access/server-admin';
import { TrustAccountStatusService } from '@trinity/data-access/trust';
import { FeatureFlagsService } from '@trinity/platform-native';
import { runWithBusy } from '@trinity/util/ui';
import { settingsTranslator } from '../shared/settings-translator';

type ServerAdminState = ServerAdminAccess | 'checking';

/** Keys under `settings.server.admin`. */
const ADMIN_STATE_KEYS: Record<ServerAdminState, string> = {
  checking: 'checking',
  admin: 'admin',
  'not-admin': 'notAdmin',
  'sign-in-needed': 'signIn',
  'separate-sign-in': 'separateSignIn',
  unavailable: 'unavailable',
  unreachable: 'unreachable',
};

/**
 * What one account's homeserver is running, and whether the account is its admin while server
 * administration is on, as a block in the Server section.
 *
 * Loads on first render and reads {@link HomeserverInfoService}'s per-session cache afterwards,
 * so switching sections does not re-probe. The homeserver probe has no refresh here: the
 * section header owns one for every account. Only the admin check can be retried per account.
 *
 * **Every remote row degrades to "Unknown" rather than to an error.** The service resolves a
 * null-object instead of throwing, so `runWithBusy`'s error branch is unreachable; it is wired
 * so a future failing service does not fail silently (its spec asserts the branch stays dead).
 */
@Component({
  selector: 'trn-homeserver-block',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './homeserver-block.component.html',
  host: { class: 'block' },
  providers: [provideTranslocoScope('settings')],
  imports: [
    TranslocoDirective,
    TrnSettingsRowComponent,
    TrnBadge,
    TrnButton,
    TrnIconComponent,
  ],
})
export class HomeserverBlockComponent implements OnInit {
  private readonly homeservers = inject(HomeserverInfoService);
  private readonly identities = inject(AccountIdentitiesService);
  private readonly serverAdminAccess = inject(ServerAdminAccessService);
  private readonly accountTrust = inject(TrustAccountStatusService);
  private readonly surfaces = inject(WorkspaceApplicationSurfaceService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly translate = settingsTranslator();

  private readonly retryingAdminCheck = signal(false);

  protected readonly flags = inject(FeatureFlagsService);

  readonly userId = input.required<string>();

  /**
   * A remote value in a row's control column. Long ones (a version with a build tag, a
   * homeserver URL with no spaces) wrap rather than widen the page.
   */
  protected readonly valueClass =
    'block max-w-64 text-end [overflow-wrap:anywhere] max-sm:max-w-none max-sm:text-start';

  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);

  /** Whether this account is an admin on its homeserver; the section starts the check. */
  protected readonly adminAccess = computed(() =>
    this.serverAdminAccess.access().get(this.userId()),
  );
  protected readonly adminState = computed<ServerAdminState>(() =>
    this.retryingAdminCheck() ? 'checking' : (this.adminAccess() ?? 'checking'),
  );
  protected readonly adminStateKey = computed(
    () => ADMIN_STATE_KEYS[this.adminState()],
  );

  /** This account's name for the block heading, falling back to its mxid. */
  protected readonly displayName = computed(
    () => this.identities.identityOf(this.userId()).displayName,
  );

  /** This account's trust summary, or null before Trust has read it. */
  protected readonly trust = computed(
    () => this.accountTrust.summaries().get(this.userId()) ?? null,
  );

  /** This account's device here is unverified (its identity exists, the device is not signed). */
  protected readonly unverified = computed(() => this.trust() === 'unverified');

  /** The block's name, which says "unverified" as its heading does. */
  protected readonly regionLabel = computed(() =>
    this.translate()(
      this.unverified()
        ? 'settings.server.block.regionLabelUnverified'
        : 'settings.server.block.regionLabel',
      { name: this.displayName() },
    ),
  );

  /** Null until the first probe finishes — which is what the loading line reads. */
  protected readonly info = computed(
    () => this.homeservers.infos().get(this.userId()) ?? null,
  );

  /** `Synapse 1.158.0 (b=…)`, verbatim, or null when neither attempt answered. */
  protected readonly softwareLabel = computed(() => {
    const software = this.info()?.software;
    return software ? `${software.name} ${software.version}` : null;
  });

  /**
   * What the block's live region says. One string that CHANGES, rather than text inserted
   * with its region, which is what makes the answer announced at all.
   */
  protected readonly announcement = computed(() => {
    const name = this.displayName();
    const text = this.translate();
    if (!this.info()) {
      return this.loading()
        ? text('settings.server.block.announceChecking', { name })
        : '';
    }
    const software = this.softwareLabel();
    return software
      ? `${name}: ${software}`
      : text('settings.server.block.announceUnknown', { name });
  });

  /** The admin check's line in the live region; empty while server administration is off. */
  protected readonly adminAnnouncement = computed(() =>
    this.flags.serverAdmin()
      ? `${this.displayName()}: ${this.translate()(`settings.server.admin.${this.adminStateKey()}`)}`
      : '',
  );

  /**
   * `ngOnInit`, not the constructor: `userId` is a required signal input, and a required
   * input read during construction throws NG0950 — inputs are only set afterwards.
   */
  ngOnInit(): void {
    runWithBusy(this.homeservers.load(this.userId()), {
      busy: this.loading,
      error: this.error,
      destroyRef: this.destroyRef,
    }).subscribe();
  }

  protected openServerAdmin(): void {
    this.surfaces
      .open({
        surface: {
          kind: 'server-admin',
          section: null,
          accountId: this.userId(),
        },
      })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe();
  }

  /** Moves focus to `answer` when it takes away the focused `button`. */
  protected retryAdminCheck(button: HTMLElement, answer: HTMLElement): void {
    runWithBusy(this.serverAdminAccess.refresh(this.userId()), {
      busy: this.retryingAdminCheck,
      error: this.error,
      destroyRef: this.destroyRef,
    }).subscribe(() => {
      const losesButton = this.adminAccess() !== 'unreachable';
      if (losesButton && button.matches(':focus')) answer.focus();
    });
  }
}
