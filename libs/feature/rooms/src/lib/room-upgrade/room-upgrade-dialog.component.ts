import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  input,
  linkedSignal,
  signal,
} from '@angular/core';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormField, FormRoot, disabled, form } from '@angular/forms/signals';
import {
  TrnButton,
  TrnCheckboxComponent,
  TrnSelectComponent,
  type TrnSelectOption,
} from '@trinity/components/controls';
import { TrnFieldLockComponent } from '@trinity/components/generic-content';
import {
  TrnDialogActions,
  TrnDialogDismiss,
  TrnDialogRef,
  TrnDialogShellComponent,
  TrnToastService,
  type ToastOptions,
} from '@trinity/components/overlay';
import {
  RoomAdministrationError,
  RoomUpgradeService,
  type RoomUpgradePlan,
  type RoomUpgradeResult,
  type RoomUpgradeTarget,
} from '@trinity/data-access/room-administration';
import { DateTimeFormatService } from '@trinity/platform-native';
import {
  injectRoomsTranslate,
  type RoomsTranslate,
} from '../shared/rooms-translator';

/** Id of the warning; the opener passes it as the dialog's `ariaDescribedBy`. */
export const ROOM_UPGRADE_WARNING_ID = 'room-upgrade-dialog-warning';

/** The version the dialog starts on: the server default when offered, else the highest. */
export function preselectedTarget(
  targets: readonly RoomUpgradeTarget[],
): string {
  return (targets.find((t) => t.isDefault) ?? targets.at(-1))?.version ?? '';
}

/** The toast after an upgrade: success, or what failed and what to retry. */
export function upgradeSummary(
  result: RoomUpgradeResult,
  spaceName: (spaceId: string) => string,
  locales: readonly string[] | undefined,
  tr: RoomsTranslate,
): { message: string; options: ToastOptions } {
  const { inviteFailed, relinkFailed } = result;
  if (inviteFailed.length === 0 && relinkFailed.length === 0) {
    return {
      message: tr('roomSettings.upgrade.upgraded'),
      options: { variant: 'success' },
    };
  }
  const counts = { invites: inviteFailed.length, links: relinkFailed.length };
  const failed =
    counts.links === 0
      ? tr('roomSettings.upgrade.failedInvites', counts)
      : counts.invites === 0
        ? tr('roomSettings.upgrade.failedLinks', counts)
        : tr('roomSettings.upgrade.failedBoth', counts);
  const unlinked = relinkFailed
    .filter((failure) => !failure.linkedTwice)
    .map((failure) => spaceName(failure.spaceId));
  const twice = relinkFailed
    .filter((failure) => failure.linkedTwice)
    .map((failure) => spaceName(failure.spaceId));
  const retry = [
    inviteFailed.length
      ? tr('roomSettings.upgrade.retryInvites', {
          users: list(
            inviteFailed.map((failure) => failure.userId),
            locales,
          ),
        })
      : '',
    unlinked.length
      ? tr('roomSettings.upgrade.retryLink', {
          spaces: list(unlinked, locales),
        })
      : '',
    twice.length
      ? tr('roomSettings.upgrade.retryUnlink', {
          spaces: list(twice, locales),
        })
      : '',
  ].filter(Boolean);
  return {
    message: [failed, ...retry].join(' '),
    // Kept until dismissed: it is the only list of what still needs doing.
    options: {
      variant: 'warning',
      duration: 0,
      action: {
        label: tr('roomSettings.upgrade.dismiss'),
        onClick: () => undefined,
      },
    },
  };
}

/** Why the upgrade did not happen, for the dialog's inline error. */
export function upgradeErrorMessage(
  error: unknown,
  tr: RoomsTranslate,
): string {
  if (error instanceof RoomAdministrationError) {
    if (error.outcome.failure === 'permission-denied') {
      return tr('roomSettings.upgrade.noLongerAllowed');
    }
    if (error.outcome.failure === 'invalid-input') {
      return tr('roomSettings.upgrade.alreadyUpgraded');
    }
    if (error.outcome.failure === 'not-signed-in') {
      return tr('roomSettings.upgrade.serverFailedDetail', {
        detail: tr('requestFailure.notSignedIn'),
      });
    }
  }
  return error instanceof Error && error.message
    ? tr('roomSettings.upgrade.serverFailedDetail', {
        detail: error.message,
      })
    : tr('roomSettings.upgrade.serverFailed');
}

function list(
  items: readonly string[],
  locales: readonly string[] | undefined,
): string {
  return new Intl.ListFormat(locales as string[] | undefined, {
    type: 'conjunction',
  }).format(items);
}

/**
 * Upgrade one room to a newer room version. Runs the workflow itself, so it can finish and
 * report even if Room settings closes underneath; the opener's dismiss guard reads
 * {@link busy} to keep it open meanwhile. Closes with the result, or nothing on Cancel.
 */
@Component({
  selector: 'trn-room-upgrade-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('roomSettings')],
  imports: [
    TranslocoDirective,
    TrnFieldLockComponent,
    FormField,
    FormRoot,
    TrnButton,
    TrnCheckboxComponent,
    TrnDialogActions,
    TrnDialogDismiss,
    TrnDialogShellComponent,
    TrnSelectComponent,
  ],
  templateUrl: './room-upgrade-dialog.component.html',
})
export class RoomUpgradeDialogComponent {
  private readonly upgrades = inject(RoomUpgradeService);
  private readonly toast = inject(TrnToastService);
  private readonly dateTime = inject(DateTimeFormatService);
  private readonly dialogRef =
    inject<TrnDialogRef<RoomUpgradeResult>>(TrnDialogRef);
  private readonly destroyRef = inject(DestroyRef);
  private readonly translate = injectRoomsTranslate();
  private readonly model = linkedSignal(() => ({
    version: preselectedTarget(this.plan().targets),
    inviteMembers: this.plan().invitePrivateDefault,
  }));

  protected readonly warningId = ROOM_UPGRADE_WARNING_ID;

  readonly accountId = input.required<string>();
  readonly roomId = input.required<string>();
  readonly plan = input.required<RoomUpgradePlan>();

  readonly busy = signal(false);
  // Nothing is editable mid-run; the values were captured at submit.
  readonly upgradeForm = form(this.model, (path) => {
    disabled(path.version, {
      when: () =>
        this.busy() && this.translate('roomSettings.upgrade.waitForFinish'),
    });
  });
  readonly error = signal<string | null>(null);
  readonly inviteMembers = computed(() => this.model().inviteMembers);
  /** The new room's creators line; null below v12, where creators cannot be added. */
  readonly creators = computed(() => {
    const { version } = this.model();
    if (!/^\d+$/.test(version) || Number(version) < 12) return null;
    const { additionalCreatorNames } = this.plan();
    return additionalCreatorNames.length
      ? this.translate('roomSettings.upgrade.creatorsWithOthers', {
          names: additionalCreatorNames.join(', '),
        })
      : this.translate('roomSettings.upgrade.creatorsYou');
  });
  readonly canUpgrade = computed(() => !!this.model().version && !this.busy());
  readonly versionOptions = computed<readonly TrnSelectOption<string>[]>(() =>
    this.plan().targets.map(({ version, isDefault }) => ({
      value: version,
      label: isDefault
        ? this.translate('roomSettings.upgrade.serverDefault', { version })
        : version,
      testId: `room-upgrade-version-${version}`,
    })),
  );

  setInviteMembers(checked: boolean): void {
    this.model.update((value) => ({ ...value, inviteMembers: checked }));
  }

  upgrade(): void {
    if (!this.canUpgrade()) return;
    const { version, inviteMembers } = this.model();
    this.busy.set(true);
    this.error.set(null);
    this.upgrades
      .upgrade(this.accountId(), this.roomId(), {
        version,
        // The checkbox is hidden with nobody to invite; never send its unseen default.
        inviteMembers: inviteMembers && this.plan().members.length > 0,
      })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (result) => {
          const { message, options } = upgradeSummary(
            result,
            (spaceId) =>
              this.plan().spaces.find((space) => space.spaceId === spaceId)
                ?.name ?? spaceId,
            this.dateTime.prefs().locales,
            this.translate,
          );
          this.toast.show(message, options);
          this.dialogRef.close(result);
        },
        error: (error: unknown) => {
          this.busy.set(false);
          this.error.set(upgradeErrorMessage(error, this.translate));
        },
      });
  }

  cancel(): void {
    if (!this.busy()) this.dialogRef.close();
  }
}
