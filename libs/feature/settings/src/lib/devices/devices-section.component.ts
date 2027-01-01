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
  signal,
  untracked,
  viewChild,
  type WritableSignal,
} from '@angular/core';
import { takeUntilDestroyed, toObservable } from '@angular/core/rxjs-interop';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { WorkspaceApplicationSurfaceService } from '@trinity/application/workspace';
import { TrnActionAvailability, TrnButton } from '@trinity/components/controls';
import { TrnIconComponent } from '@trinity/components/foundations';
import {
  TrnAlertService,
  TrnInsetDividerComponent,
  TrnInsetGroup,
  TrnInsetRow,
  TrnSettingsGroupComponent,
  TrnSurfaceService,
} from '@trinity/components/overlay';
import {
  QrSignInService,
  type QrDeviceLinker,
} from '@trinity/data-access/auth';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import {
  TrustDevicesService,
  TrustService,
  type DeviceInfo,
} from '@trinity/data-access/trust';
import { DateTimeFormatService } from '@trinity/platform-native';
import { displayText, errorText } from '@trinity/util/matrix';
import { runWithBusy } from '@trinity/util/ui';
import {
  filter,
  finalize,
  merge,
  ReplaySubject,
  switchMap,
  takeUntil,
  type Observable,
} from 'rxjs';
import { settingsTranslator } from '../shared/settings-translator';
import { checkNoteKey, deviceName, groupDevices } from './device-groups';
import {
  DeviceSheetComponent,
  type DeviceSheetAction,
} from './device-sheet/device-sheet.component';
import { DeviceSignOut } from './device-sign-out';
import { LinkDeviceComponent } from './link-device/link-device.component';
import { LinkDeviceKeysComponent } from './link-device-keys/link-device-keys.component';

/**
 * Settings › Devices: the account's devices, grouped by what needs attention. A row opens the
 * device's sheet, which closes with the action that this page then runs.
 */
@Component({
  selector: 'trn-devices-section',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './devices-section.component.html',
  providers: [provideTranslocoScope('settings'), DeviceSignOut],
  imports: [
    LinkDeviceComponent,
    LinkDeviceKeysComponent,
    NgTemplateOutlet,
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
export class DevicesSectionComponent {
  private readonly devicesSvc = inject(TrustDevicesService);
  private readonly deviceSignOut = inject(DeviceSignOut);
  private readonly alert = inject(TrnAlertService);
  private readonly surfaces = inject(TrnSurfaceService);
  private readonly applicationSurfaces = inject(
    WorkspaceApplicationSurfaceService,
  );
  private readonly qrSignIn = inject(QrSignInService);
  private readonly trust = inject(TrustService);
  private readonly format = inject(DateTimeFormatService);
  private readonly now = Date.now();
  private readonly activeAccountId = inject(MatrixClientService).activeUserId;
  private readonly activeAccount$ = toObservable(this.activeAccountId);
  private readonly destroyRef = inject(DestroyRef);
  /** Replays, so a question asked only after the page is gone closes at once. */
  private readonly left$ = new ReplaySubject<void>(1);
  private readonly injector = inject(Injector);
  private readonly document = inject(DOCUMENT);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly linkButton =
    viewChild<ElementRef<HTMLButtonElement>>('linkButton');
  private readonly translate = settingsTranslator();
  private destroyed = false;

  protected readonly deviceName = deviceName;
  protected readonly groups = computed(() => groupDevices(this.devices()));
  protected readonly checkNote = computed(() =>
    this.translate()(checkNoteKey(this.groups().current, this.trust.status())),
  );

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

  constructor() {
    this.destroyRef.onDestroy(() => {
      this.destroyed = true;
    });
    this.track(this.devicesSvc.list(), this.loading).subscribe();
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
    // Runs before the list re-renders, which drops the row of a device that leaves its group.
    effect(() => {
      this.devices();
      const focused = this.document.activeElement
        ?.closest('[data-device-id]')
        ?.getAttribute('data-device-id');
      if (focused) {
        untracked(() => this.focusRow(focused));
      }
    });
  }

  openLink(): void {
    if (this.loading() || this.linker() || this.keysStep() !== null) {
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
    this.track(
      this.devicesSvc.refreshCanShareSecrets(),
      this.loading,
    ).subscribe((canShare) => {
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
        const target = this.linkButton()?.nativeElement ?? this.pageHeading();
        target?.focus();
      },
      { injector: this.injector },
    );
  }

  /** The device's own line: when it was last used, or its ID when the server doesn't say. */
  protected lastUse({ id, lastSeenTs }: DeviceInfo): string {
    return lastSeenTs === null
      ? (displayText(id) ?? '')
      : this.translate()('settings.devices.used', {
          when: this.format.relative(lastSeenTs, this.now),
        });
  }

  protected openSheet(device: DeviceInfo): void {
    const accountId = this.activeAccountId();
    if (!accountId) {
      return;
    }
    const ref = this.surfaces.open<DeviceSheetAction | null>(
      DeviceSheetComponent,
      { ariaLabel: deviceName(device), inputs: { deviceId: device.id } },
    );
    this.switchedFrom(accountId)
      .pipe(takeUntil(ref.closed))
      .subscribe(() => ref.close(null));
    ref.closed
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((action) => this.runAction(action, accountId, device.id));
  }

  private runAction(
    action: DeviceSheetAction | null | undefined,
    accountId: string,
    deviceId: string,
  ): void {
    const device = this.devices().find(({ id }) => id === deviceId);
    // The sheet closes a render after an account switch, so a press can still come before that.
    if (!action || !device || accountId !== this.activeAccountId()) {
      this.focusRow(deviceId);
      return;
    }
    switch (action) {
      case 'rename':
        return this.rename(accountId, device);
      case 'sign-out':
        return this.signOut(accountId, device);
      case 'verify':
        return this.openTrustFlow('verify', accountId, device);
      case 'set-up-recovery':
        return this.openTrustFlow('setup', accountId, device);
    }
  }

  private rename(accountId: string, device: DeviceInfo): void {
    this.error.set(null); // don't carry a stale error into a fresh action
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
        filter((name): name is string => !!name?.trim()),
        switchMap((name) =>
          this.track(
            this.devicesSvc.rename(accountId, device.id, name),
            this.busy,
          ),
        ),
        finalize(() => this.focusRow(device.id)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe();
  }

  private signOut(accountId: string, device: DeviceInfo): void {
    this.error.set(null);
    const closeWhen = this.switchedFrom(accountId);
    this.alert
      .confirm$({
        header: this.translate()('settings.devices.signOutTitle'),
        message: this.translate()('settings.devices.signOutBody', {
          name: deviceName(device),
        }),
        confirmText: this.translate()('settings.devices.signOut'),
        cancelText: this.translate()('settings.devices.cancel'),
        variant: 'danger',
        closeWhen,
      })
      .pipe(
        filter(Boolean),
        switchMap(() =>
          this.track(
            this.deviceSignOut.signOut(accountId, device.id, closeWhen),
            this.busy,
          ),
        ),
        finalize(() => this.focusRow(device.id)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe();
  }

  private openTrustFlow(
    flow: 'setup' | 'verify',
    accountId: string,
    device: DeviceInfo,
  ): void {
    this.applicationSurfaces
      .open({
        surface: { kind: 'trust', flow },
        context: {
          // The Devices section, not the settings index (the category list).
          returnTo: { kind: 'settings', section: 'devices' },
          accountId,
          ...(flow === 'verify' && !device.isCurrent
            ? { deviceId: device.id }
            : {}),
          ...(this.inSettingsDialog() ? { placement: 'nested' as const } : {}),
          ownerActive: () =>
            !this.destroyed && accountId === this.activeAccountId(),
          restoreFocus: () => this.focusRow(device.id),
        },
      })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe();
  }

  /** Runs `command` with `busy` set; a failure shows in the page's error line. */
  private track<T>(
    command: Observable<T>,
    busy: WritableSignal<boolean>,
  ): Observable<T> {
    return runWithBusy(command, {
      busy,
      error: this.error,
      destroyRef: this.destroyRef,
      formatError: (error) => errorText(error, this.translate()),
    });
  }

  /** Give lost focus back to the device's row, or to the page's heading once it has none. */
  private focusRow(deviceId: string): void {
    if (this.destroyed) {
      return;
    }
    afterNextRender(
      () => {
        if (this.document.activeElement !== this.document.body) {
          return;
        }
        const rows =
          this.host.nativeElement.querySelectorAll<HTMLElement>(
            '[data-device-id]',
          );
        const row = [...rows].find(
          (candidate) => candidate.dataset['deviceId'] === deviceId,
        );
        (row ?? this.pageHeading())?.focus();
      },
      { injector: this.injector },
    );
  }

  private pageHeading(): HTMLElement | null | undefined {
    return this.host.nativeElement
      .closest('section[aria-label]')
      ?.querySelector<HTMLElement>('h1[tabindex="-1"]');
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
