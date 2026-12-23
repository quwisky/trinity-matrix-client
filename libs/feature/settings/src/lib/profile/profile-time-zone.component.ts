import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { filter, switchMap } from 'rxjs';
import {
  TrnButton,
  TrnRadioGroupComponent,
  TrnSelectComponent,
  type TrnRadioOption,
  type TrnSelectOption,
} from '@trinity/components/controls';
import { TrnSettingsRowComponent } from '@trinity/components/overlay';
import { IdentityService } from '@trinity/data-access/identity';
import { errorText } from '@trinity/util/matrix';
import { runWithBusy } from '@trinity/util/ui';
import { settingsTranslator } from '../shared/settings-translator';

type TimeZoneChoice = 'none' | 'device' | 'specific';

/**
 * Chooses the time zone published on the signed-in user's profile. Nothing is shared until
 * Save, and the device's zone is stored as it is at that moment: it is never rewritten in the
 * background, so a later move shows a hint instead. Renders nothing on a homeserver without
 * profile fields, or when the current value could not be read.
 */
@Component({
  selector: 'trn-profile-time-zone',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './profile-time-zone.component.html',
  host: { class: 'block' },
  providers: [provideTranslocoScope('settings')],
  imports: [
    TranslocoDirective,
    TrnSettingsRowComponent,
    TrnRadioGroupComponent,
    TrnSelectComponent,
    TrnButton,
  ],
})
export class ProfileTimeZoneComponent {
  private readonly identity = inject(IdentityService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly translate = settingsTranslator();

  /** The zone on the profile now; null when none is shared. */
  private readonly shared = signal<string | null>(null);

  readonly deviceTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  readonly isAvailable = signal(false);
  readonly choice = signal<TimeZoneChoice>('none');
  readonly specificTimeZone = signal<string | null>(null);
  readonly saving = signal(false);
  readonly error = signal<string | null>(null);

  readonly choiceOptions = computed<readonly TrnRadioOption<TimeZoneChoice>[]>(
    () => {
      const translated = this.translate();
      return [
        {
          value: 'none',
          label: translated('settings.profile.timeZone.none'),
          testId: 'time-zone-none',
        },
        {
          value: 'device',
          label: translated('settings.profile.timeZone.device'),
          description: zoneLabel(this.deviceTimeZone),
          testId: 'time-zone-device',
        },
        {
          value: 'specific',
          label: translated('settings.profile.timeZone.specific'),
          testId: 'time-zone-specific',
        },
      ];
    },
  );

  /** Every zone the runtime knows, plus the shared one when it is an alias such as `UTC`. */
  readonly zoneOptions = computed<readonly TrnSelectOption<string>[]>(() => {
    const zones = Intl.supportedValuesOf('timeZone');
    const shared = this.shared();
    const listed =
      shared && !zones.includes(shared) ? [shared, ...zones] : zones;
    return listed.map((zone) => ({ value: zone, label: zoneLabel(zone) }));
  });

  /** The zone Save would publish; null publishes none. */
  private readonly draft = computed(() => {
    switch (this.choice()) {
      case 'none':
        return null;
      case 'device':
        return this.deviceTimeZone;
      case 'specific':
        return this.specificTimeZone();
    }
  });

  readonly canSave = computed(() => {
    const isIncomplete = this.choice() === 'specific' && !this.draft();
    return !isIncomplete && this.draft() !== this.shared() && !this.saving();
  });

  /** The shared zone, while it differs from the device's; an offer to update, never automatic. */
  readonly outdatedZone = computed(() => {
    const shared = this.shared();
    return shared && shared !== this.deviceTimeZone ? zoneLabel(shared) : null;
  });
  readonly deviceZoneLabel = zoneLabel(this.deviceTimeZone);

  constructor() {
    this.identity
      .supportsTimeZone()
      .pipe(
        filter((isSupported) => isSupported),
        switchMap(() =>
          this.identity.lookupTimeZone(this.identity.activeUserId() ?? ''),
        ),
        takeUntilDestroyed(),
      )
      .subscribe({
        next: (timeZone) => {
          this.showShared(timeZone);
          this.isAvailable.set(true);
        },
        // Unknown current value: offering "Don't share" as if it were true would mislead.
        error: () => this.isAvailable.set(false),
      });
  }

  onSpecificChange(timeZone: string | null | undefined): void {
    this.specificTimeZone.set(timeZone ?? null);
  }

  useDeviceTimeZone(): void {
    this.choice.set('device');
    this.save();
  }

  save(): void {
    const timeZone = this.draft();
    const request = timeZone
      ? this.identity.shareTimeZone(timeZone)
      : this.identity.stopSharingTimeZone();
    runWithBusy(request, {
      busy: this.saving,
      error: this.error,
      destroyRef: this.destroyRef,
      formatError: (error) => errorText(error, this.translate()),
    }).subscribe(() => this.showShared(timeZone));
  }

  private showShared(timeZone: string | null): void {
    this.shared.set(timeZone);
    if (timeZone === null) {
      this.choice.set('none');
    } else if (timeZone === this.deviceTimeZone) {
      this.choice.set('device');
    } else {
      this.choice.set('specific');
      this.specificTimeZone.set(timeZone);
    }
  }
}

/** `America/New_York` reads as "America/New York". */
function zoneLabel(timeZone: string): string {
  return timeZone.replaceAll('_', ' ');
}
