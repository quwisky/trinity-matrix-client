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
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import {
  QrSignInService,
  type QrDeviceLinker,
} from '@trinity/data-access/auth';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { takeUntilDestroyed, toObservable } from '@angular/core/rxjs-interop';
import { WorkspaceApplicationSurfaceService } from '@trinity/application/workspace';
import { TrnBadge } from '@trinity/components/generic-content';
import { TrnButton } from '@trinity/components/controls';
import { TrnTooltip } from '@trinity/components/generic-content';
import { runWithBusy } from '@trinity/util/ui';
import {
  TrustDevicesService,
  TrustOperationError,
  TrustService,
  type DeviceInfo,
  type TrustBrowserConfirmation,
} from '@trinity/data-access/trust';
import { TrnIconComponent } from '@trinity/components/foundations';
import { ExternalBrowserService } from '@trinity/platform-native';
import {
  catchError,
  filter,
  firstValueFrom,
  map,
  merge,
  of,
  Subject,
  switchMap,
  takeUntil,
  throwError,
  type Observable,
} from 'rxjs';
import {
  TrnAlertService,
  TrnSettingsGroupComponent,
  TrnSettingsRowComponent,
} from '@trinity/components/overlay';
import { settingsTranslator } from '../shared/settings-translator';
import { serverNameOf } from '../account/delete-account/delete-account.copy';
import { LinkDeviceComponent } from './link-device/link-device.component';
import { LinkDeviceKeysComponent } from './link-device-keys/link-device-keys.component';
import { errorText } from '@trinity/util/matrix';

/**
 * Device-management section of the Settings page: lists the user's sessions with
 * verified/current badges, renames them, and signs them out (asking for what
 * the homeserver requires to confirm it). "Verify a device" links to the existing
 * SAS verification page.
 */
@Component({
  selector: 'trn-devices-section',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './devices-section.component.html',
  providers: [provideTranslocoScope('settings')],
  imports: [
    TranslocoDirective,
    TrnSettingsRowComponent,
    TrnSettingsGroupComponent,
    TrnIconComponent,
    TrnBadge,
    TrnButton,
    TrnTooltip,
    LinkDeviceComponent,
    LinkDeviceKeysComponent,
  ],
})
export class DevicesSectionComponent {
  private readonly devicesSvc = inject(TrustDevicesService);
  private readonly alert = inject(TrnAlertService);
  private readonly applicationSurfaces = inject(
    WorkspaceApplicationSurfaceService,
  );
  private readonly qrSignIn = inject(QrSignInService);
  private readonly trust = inject(TrustService);
  private readonly browser = inject(ExternalBrowserService);
  private readonly activeAccountId = inject(MatrixClientService).activeUserId;
  private readonly activeAccount$ = toObservable(this.activeAccountId);
  private readonly destroyRef = inject(DestroyRef);
  private readonly left$ = new Subject<void>();
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly linkButton =
    viewChild<ElementRef<HTMLButtonElement>>('linkButton');
  private readonly translate = settingsTranslator();
  private destroyed = false;

  /** True when this section is mounted inside the web/Electron settings modal. */
  readonly inSettingsDialog = input(false);

  readonly devices = this.devicesSvc.devices;
  /** Only a device holding all three cross-signing keys can link another one. */
  readonly canLinkDevice = this.devicesSvc.canShareSecrets;
  /**
   * Verified, but missing a key a new device needs (emoji verification hands over no master
   * key). Linking is still offered: the recovery key fetches the missing keys first.
   */
  readonly linkNeedsKeys = computed(
    () => !this.canLinkDevice() && this.trust.thisDeviceVerified() === true,
  );
  /**
   * The account may have secret storage, so a recovery key can fetch the keys. Only the
   * statuses that mean "no secret storage" say no; an unknown status still asks for the key.
   */
  readonly hasRecovery = computed(() => {
    const status = this.trust.status();
    return status !== 'needs-setup' && status !== 'needs-verification';
  });
  /** The account the recovery-key step was opened for, while it is open. */
  readonly keysStep = signal<string | null>(null);
  /** The open link flow's account, captured when "Link a new device" was clicked. */
  readonly linker = signal<QrDeviceLinker | null>(null);
  readonly loading = signal(false);
  readonly busy = signal(false); // a rename/remove in flight
  readonly error = signal<string | null>(null);
  /** Whether any session is still unverified (drives the verify affordance). */
  readonly hasUnverified = computed(() =>
    this.devices().some((d) => !d.isVerified),
  );

  constructor() {
    this.destroyRef.onDestroy(() => {
      this.destroyed = true;
    });
    runWithBusy(this.devicesSvc.list(), {
      busy: this.loading,
      error: this.error,
      destroyRef: this.destroyRef,
      formatError: (error) => errorText(error, this.translate()),
    }).subscribe();
    // Keep the list live while the section is mounted (e.g. another session
    // signs a device out), and detach on destroy.
    this.devicesSvc.connect();
    this.destroyRef.onDestroy(() => this.devicesSvc.disconnect());
    this.destroyRef.onDestroy(() => this.left$.next());
    // Closing the panel cancels its flow: a link never outlives its account or this
    // device's ability to share the keys.
    effect(() => {
      const linker = this.linker();
      if (
        linker &&
        (linker.accountId !== this.activeAccountId() || !this.canLinkDevice())
      ) {
        untracked(() => this.closeLink());
      }
    });
    // A recovery key belongs to the account the step was opened for.
    effect(() => {
      const account = this.keysStep();
      if (account !== null && account !== this.activeAccountId()) {
        untracked(() => this.closeKeysStep());
      }
    });
  }

  openLink(): void {
    // Not `disabled` while loading: the button keeps focus during the key refresh.
    if (this.loading()) {
      return;
    }
    this.error.set(null);
    if (!this.canLinkDevice()) {
      this.keysStep.set(this.activeAccountId());
      return;
    }
    this.linker.set(this.qrSignIn.linkerForActiveAccount());
  }

  /** The recovery key fetched the keys; open the scanner once this device can share them. */
  keysUnlocked(): void {
    const account = this.keysStep();
    this.keysStep.set(null);
    this.focusLinkButton();
    runWithBusy(this.devicesSvc.refreshCanShareSecrets(), {
      busy: this.loading,
      error: this.error,
      destroyRef: this.destroyRef,
      formatError: (error) => errorText(error, this.translate()),
    }).subscribe((canShare) => {
      if (account !== this.activeAccountId()) {
        return;
      }
      if (canShare && this.canLinkDevice()) {
        this.linker.set(this.qrSignIn.linkerForActiveAccount());
        return;
      }
      this.error.set(this.translate()('settings.devices.missingKeys'));
      this.closeLink();
    });
  }

  closeKeysStep(): void {
    this.keysStep.set(null);
    this.closeLink();
  }

  /** Close the link flow; focus returns to its button, or to the section heading without one. */
  closeLink(): void {
    this.linker.set(null);
    this.focusLinkButton();
  }

  private focusLinkButton(): void {
    afterNextRender(
      () => {
        const target =
          this.linkButton()?.nativeElement ??
          this.host.nativeElement
            .closest('section[aria-label]')
            ?.querySelector<HTMLElement>('h1[tabindex="-1"]');
        target?.focus();
      },
      { injector: this.injector },
    );
  }

  /** Prompt for a new display name, then rename. */
  rename(device: DeviceInfo): void {
    this.error.set(null); // don't carry a stale error into a fresh action
    // Pinned now: the dialog outlives an Account switch, and the device is this Account's.
    const accountId = this.activeAccountId();
    if (!accountId) {
      return;
    }
    this.alert
      .prompt$({
        header: this.translate()('settings.devices.renameTitle'),
        placeholder: this.translate()('settings.devices.deviceName'),
        confirmText: this.translate()('settings.devices.save'),
        cancelText: this.translate()('settings.devices.cancel'),
        value: device.displayName,
        maxLength: 100,
        closeWhen: this.switchedFrom(accountId),
      })
      .pipe(
        filter((name): name is string => name !== null),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((name) => this.applyRename(accountId, device.id, name));
  }

  /** Confirm, then sign the device out (the service drives the server's own confirmation). */
  remove(device: DeviceInfo): void {
    this.error.set(null);
    const accountId = this.activeAccountId();
    if (!accountId) {
      return;
    }
    this.alert
      .confirm$({
        header: this.translate()('settings.devices.signOutTitle'),
        message: this.translate()('settings.devices.signOutBody', {
          name: device.displayName,
        }),
        confirmText: this.translate()('settings.devices.signOut'),
        cancelText: this.translate()('settings.devices.cancel'),
        variant: 'danger',
        closeWhen: this.switchedFrom(accountId),
      })
      .pipe(filter(Boolean), takeUntilDestroyed(this.destroyRef))
      .subscribe(() => this.applyRemove(accountId, device.id));
  }

  /**
   * Open the SAS verification flow — a modal on the desktop split-pane layout, a
   * routed page (returning here) on mobile — through Workspace's semantic presenter.
   */
  verifyDevices(): void {
    // Return to the Devices sub-page, not the settings index (the category list).
    const nested = this.inSettingsDialog();
    this.applicationSurfaces
      .open({
        surface: { kind: 'trust', flow: 'verify' },
        context: {
          returnTo: { kind: 'settings', section: 'devices' },
          ...(nested
            ? {
                placement: 'nested' as const,
                ownerActive: () => !this.destroyed,
              }
            : {}),
        },
      })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe();
  }

  private applyRename(accountId: string, id: string, name: string): void {
    if (!name.trim()) {
      return;
    }
    runWithBusy(this.devicesSvc.rename(accountId, id, name), {
      busy: this.busy,
      error: this.error,
      destroyRef: this.destroyRef,
      formatError: (error) => errorText(error, this.translate()),
    }).subscribe();
  }

  private applyRemove(accountId: string, id: string): void {
    runWithBusy(
      this.devicesSvc
        .delete(
          accountId,
          id,
          () => this.promptPassword(accountId),
          (step) => this.confirmInBrowser(accountId, step),
        )
        .pipe(
          catchError((error: unknown) =>
            error instanceof TrustOperationError &&
            error.recovery === 'open-provider'
              ? this.signOutAtProvider(accountId, id, error)
              : throwError(() => error),
          ),
        ),
      {
        busy: this.busy,
        error: this.error,
        destroyRef: this.destroyRef,
        formatError: (error) => errorText(error, this.translate()),
      },
    ).subscribe();
  }

  /**
   * Ask for the password of `accountId` during a delete UIA (null = cancelled). The prompt
   * names that Account and closes when another one comes on screen.
   */
  private promptPassword(accountId: string): Promise<string | null> {
    // Matrix UIA owns this callback and requires a Promise. Keep the conversion at that
    // boundary while the Settings-facing command stays a cold finite Observable.
    return firstValueFrom(
      this.alert.prompt$({
        header: this.translate()('settings.devices.passwordTitle'),
        message: this.translate()('settings.devices.passwordBody', {
          accountId,
        }),
        placeholder: this.translate()('settings.devices.password'),
        confirmText: this.translate()('settings.devices.confirm'),
        cancelText: this.translate()('settings.devices.cancel'),
        inputType: 'password',
        closeWhen: this.switchedFrom(accountId),
      }),
    );
  }

  /**
   * Confirm a sign-out on the server's page, for an account without a password: opens it, then
   * waits for the person to say they are done there.
   */
  private confirmInBrowser(
    accountId: string,
    { url, pending }: Parameters<TrustBrowserConfirmation>[0],
  ): Promise<boolean> {
    const text = this.translate();
    const server = serverNameOf(accountId);
    const switched = this.switchedFrom(accountId);
    const ask = (message: string, confirmText: string) =>
      this.alert.confirm$({
        header: text('settings.account.reauth.browserTitle'),
        message,
        confirmText,
        cancelText: text('settings.devices.cancel'),
        closeWhen: switched,
      });
    const opened = pending
      ? of(true)
      : ask(
          text('settings.account.reauth.browserBody', { server }),
          text('settings.account.reauth.openPage'),
        ).pipe(switchMap((yes) => (yes ? this.browser.open(url) : of(false))));
    return firstValueFrom(
      opened.pipe(
        switchMap((yes) =>
          yes
            ? ask(
                pending
                  ? text('settings.account.reauth.browserPending', { server })
                  : text('settings.devices.browserDone'),
                text('settings.devices.signOut'),
              )
            : of(false),
        ),
        takeUntil(switched),
      ),
      { defaultValue: false },
    );
  }

  /** The account's provider manages its devices: offer its page, or say so when it has none. */
  private signOutAtProvider(
    accountId: string,
    id: string,
    refused: TrustOperationError,
  ): Observable<void> {
    return this.devicesSvc.providerPage(accountId, id).pipe(
      switchMap((url) => {
        if (!url) return throwError(() => refused);
        return this.alert
          .confirm$({
            header: this.translate()('settings.devices.signOutTitle'),
            message: this.translate()('settings.devices.providerBody'),
            confirmText: this.translate()('settings.devices.openProvider'),
            cancelText: this.translate()('settings.devices.cancel'),
            closeWhen: this.switchedFrom(accountId),
          })
          .pipe(
            filter(Boolean),
            switchMap(() => this.browser.open(url)),
            map((opened) => {
              if (!opened) throw refused;
            }),
          );
      }),
    );
  }

  /**
   * Emits once `accountId` is no longer on screen, to close a dialog opened for it. On a
   * phone this section is a routed page: a switch navigates away and destroys it, which
   * would otherwise leave its prompt open over the other Account's room.
   */
  private switchedFrom(accountId: string): Observable<unknown> {
    return merge(
      this.activeAccount$.pipe(filter((active) => active !== accountId)),
      this.left$,
    );
  }
}
