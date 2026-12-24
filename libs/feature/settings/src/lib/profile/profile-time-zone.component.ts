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
import { EMPTY, forkJoin, switchMap } from 'rxjs';
import {
  TrnButton,
  TrnRadioGroupComponent,
  TrnSelectComponent,
  type TrnRadioOption,
  type TrnSelectOption,
} from '@trinity/components/controls';
import { TrnSettingsRowComponent } from '@trinity/components/overlay';
import {
  IdentityService,
  type OwnTimeZone,
} from '@trinity/data-access/identity';
import { errorText } from '@trinity/util/matrix';
import { runWithBusy } from '@trinity/util/ui';
import { settingsTranslator } from '../shared/settings-translator';

type TimeZoneChoice = 'none' | 'device' | 'specific';

/**
 * Chooses the time zone published on the signed-in user's profile. Nothing is shared until
 * Save, and the device's zone is stored as it is at that moment: it is never rewritten in the
 * background, so a later move shows a hint instead. Renders nothing on a homeserver without
 * profile fields.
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
  /** Hidden until the homeserver is known to store profile fields. */
  readonly isSupported = signal(false);
  /** The current value is unknown, so no choice is offered as if it were the saved one. */
  readonly hasLoadFailed = signal(false);
  /** The profile holds a time zone value this runtime cannot read; it is still public. */
  readonly hasUnreadableValue = signal(false);
  /**
   * False when the homeserver forbids changing the field, and the setting is read-only. Null
   * until that is known, so no control is offered that a locked server would refuse.
   */
  readonly canChange = signal<boolean | null>(null);
  /** The last Save left a value public that the server does not let this account change. */
  readonly isKeptByServer = signal(false);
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
    const removesUnreadable =
      this.hasUnreadableValue() && this.choice() === 'none';
    const isChanged = this.draft() !== this.shared() || removesUnreadable;
    return !isIncomplete && isChanged && !this.saving();
  });

  readonly sharedZoneLabel = computed(() => {
    const shared = this.shared();
    return shared && zoneLabel(shared);
  });

  /** The shared zone, while it differs from the device's; an offer to update, never automatic. */
  readonly outdatedZone = computed(() => {
    const shared = this.shared();
    if (!shared || keepSameClock(shared, this.deviceTimeZone, Date.now())) {
      return null;
    }
    return zoneLabel(shared);
  });
  readonly deviceZoneLabel = zoneLabel(this.deviceTimeZone);

  constructor() {
    this.load();
  }

  load(): void {
    this.hasLoadFailed.set(false);
    this.identity
      .supportsTimeZone()
      .pipe(
        switchMap((isSupported) => {
          this.isSupported.set(isSupported);
          return isSupported
            ? forkJoin([
                this.identity.lookupOwnTimeZone(),
                this.identity.canChangeTimeZone(),
              ])
            : EMPTY;
        }),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: ([own, canChange]) => {
          this.canChange.set(canChange);
          this.showShared(own);
        },
        error: () => this.hasLoadFailed.set(true),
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
    }).subscribe((own) => {
      this.showShared(own);
      // A field name the server forbids changing can keep another value public.
      const isKept = own.timeZone !== timeZone || own.hasUnreadableValue;
      this.isKeptByServer.set(isKept);
      if (isKept) {
        this.error.set(
          this.translate()('settings.profile.timeZone.notApplied'),
        );
      }
    });
  }

  private showShared({ timeZone, hasUnreadableValue }: OwnTimeZone): void {
    this.shared.set(timeZone);
    this.hasUnreadableValue.set(hasUnreadableValue);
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

const HALF_YEAR_MS = 182 * 24 * 60 * 60 * 1000;

/**
 * Whether two zones show the same time now and in the other half of the year. The IANA
 * database renames zones (`Asia/Calcutta` became `Asia/Kolkata`), and which spelling a
 * runtime reports depends on its version, so names alone cannot tell two zones apart.
 */
function keepSameClock(first: string, second: string, now: number): boolean {
  return [now, now + HALF_YEAR_MS].every(
    (at) => utcOffset(first, at) === utcOffset(second, at),
  );
}

function utcOffset(timeZone: string, at: number): string | undefined {
  return new Intl.DateTimeFormat('en', { timeZone, timeZoneName: 'longOffset' })
    .formatToParts(at)
    .find((part) => part.type === 'timeZoneName')?.value;
}
