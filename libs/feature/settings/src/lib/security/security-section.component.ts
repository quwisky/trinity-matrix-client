import { DOCUMENT, NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { WorkspaceApplicationSurfaceService } from '@trinity/application/workspace';
import { TrnActionAvailability, TrnButton } from '@trinity/components/controls';
import { TrnIconComponent } from '@trinity/components/foundations';
import {
  TrnInsetDividerComponent,
  TrnInsetGroup,
  TrnInsetRow,
  TrnSettingsGroupComponent,
} from '@trinity/components/overlay';
import { TrustService } from '@trinity/data-access/trust';
import {
  StoragePersistenceService,
  TrackFileChooserDirective,
} from '@trinity/platform-native';
import { RowTextComponent } from '../shared/row-text.component';
import { AppLockGroupComponent } from './app-lock-group/app-lock-group.component';
import { MessageKeys } from './message-keys';
import { SecurityStatusCardComponent } from './security-status-card/security-status-card.component';
import {
  keyBackupHelp,
  resetRow,
  securityCard,
  verificationRow,
  type SecurityCardAction,
  type SecurityState,
} from './security-status';
import { SecurityWarningsComponent } from './security-warnings/security-warnings.component';

/** What the verification row says when it offers nothing to press. */
const VERIFICATION_VALUE = {
  verified: {
    text: 'verified',
    valueClass: '',
    testId: 'security-session-verified',
  },
  'not-verified': {
    text: 'notVerified',
    valueClass: 'text-[var(--trinity-warning)]',
    testId: 'security-session-not-verified',
  },
  unavailable: {
    text: 'notAvailable',
    valueClass: '',
    testId: 'security-session-unavailable',
  },
} as const;

/**
 * Settings › Security: whether messages are safe and the one next step, with everything else
 * as rows below. It owns no crypto logic: it reads {@link TrustService} and opens the trust
 * flows through the Workspace application surface.
 */
@Component({
  selector: 'trn-security-settings',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './security-section.component.html',
  providers: [provideTranslocoScope('settings'), MessageKeys],
  imports: [
    AppLockGroupComponent,
    NgTemplateOutlet,
    RowTextComponent,
    SecurityStatusCardComponent,
    SecurityWarningsComponent,
    TrackFileChooserDirective,
    TranslocoDirective,
    TrnActionAvailability,
    TrnButton,
    TrnIconComponent,
    TrnInsetDividerComponent,
    TrnInsetGroup,
    TrnInsetRow,
    TrnSettingsGroupComponent,
  ],
})
export class SecuritySectionComponent {
  private readonly trust = inject(TrustService);
  private readonly applicationSurfaces = inject(
    WorkspaceApplicationSurfaceService,
  );
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly document = inject(DOCUMENT);
  private readonly host =
    inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly fileInput =
    viewChild<ElementRef<HTMLInputElement>>('keyFile');
  /** The system may clear local data under storage pressure and can't be asked not to (iOS). */
  private readonly localDataEvictable = !inject(
    StoragePersistenceService,
  ).offered();
  private readonly state = computed<SecurityState>(() => ({
    status: this.trust.status(),
    setupElsewhere: this.trust.recoverySetupElsewhere(),
    keyBackupActive: this.trust.keyBackupActive(),
    deviceVerified: this.trust.thisDeviceVerified(),
    stale: this.trust.health().availability === 'stale',
  }));
  private destroyed = false;

  /** Saves and loads the message key file. */
  protected readonly keys = inject(MessageKeys);
  protected readonly card = computed(() => securityCard(this.state()));
  /** Null while the row offers verifying instead of the recovery key. */
  protected readonly verificationValue = computed(() => {
    const row = verificationRow(this.state());
    return row === 'alternative' ? null : VERIFICATION_VALUE[row];
  });
  protected readonly backupActive = this.trust.keyBackupActive;
  protected readonly backupValue = computed(() => {
    const active = this.backupActive();
    if (active === null) {
      return 'notAvailable';
    }
    return active ? 'on' : 'off';
  });
  protected readonly backupHelp = computed(() => keyBackupHelp(this.state()));
  protected readonly reset = computed(() => resetRow(this.state().status));
  /** With key backup on, cleared local data can be restored: a note, not a warning. */
  protected readonly localDataBackedUp = computed(
    () => this.localDataEvictable && this.backupActive() === true,
  );

  /** True when this section is mounted inside the web/Electron settings modal. */
  readonly inSettingsDialog = input(false);

  constructor() {
    this.destroyRef.onDestroy(() => {
      this.destroyed = true;
    });
    // Runs before the template updates, so a control about to be removed still has focus.
    effect(() => {
      this.state();
      if (this.host.contains(this.document.activeElement)) {
        afterNextRender(() => this.recoverLostFocus(), {
          injector: this.injector,
        });
      }
    });
  }

  protected runCardAction(action: SecurityCardAction): void {
    switch (action) {
      case 'set-up':
        return this.openTrustFlow('setup');
      case 'unlock':
      case 'verify':
        return this.openTrustFlow(action);
      case 'save-keys':
        return this.keys.save();
    }
  }

  /** `offerReset` opens the unlock screen, which owns the irreversible reset, with it offered. */
  protected openTrustFlow(
    flow: 'setup' | 'unlock' | 'verify',
    offerReset = false,
  ): void {
    const nested = this.inSettingsDialog();
    // Read at the press: the flow is presented later, and must not act for another Account.
    const accountId = this.trust.activeAccountId();
    this.applicationSurfaces
      .open({
        surface: { kind: 'trust', flow },
        context: {
          returnTo: { kind: 'settings', section: 'security' },
          ...(accountId ? { accountId } : {}),
          // The flow can remove the button that opened it.
          restoreFocus: () => this.recoverLostFocus(),
          ...(nested
            ? {
                placement: 'nested' as const,
                ownerActive: () => !this.destroyed,
              }
            : {}),
          ...(offerReset ? { offerReset: true } : {}),
        },
      })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe();
  }

  /** Open the file picker to load keys from an earlier saved file. */
  protected pickKeyFile(): void {
    this.keys.choosingFile();
    this.fileInput()?.nativeElement.click();
  }

  onKeyFile(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = ''; // allow re-picking the same file
    if (file) {
      this.keys.load(file);
    }
  }

  /** A control that went away dropped its focus to the body: the page's heading takes it. */
  private recoverLostFocus(): void {
    const active = this.document.activeElement;
    if (active && active !== this.document.body) {
      return;
    }
    this.host
      .closest('section[aria-label]')
      ?.querySelector<HTMLElement>('h1[tabindex="-1"]')
      ?.focus();
  }
}
