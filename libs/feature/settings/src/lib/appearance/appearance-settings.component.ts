import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  provideTranslocoScope,
  TranslocoDirective,
  TranslocoPipe,
} from '@jsverse/transloco';
import {
  TrnButton,
  TrnRadioGroupComponent,
  type TrnRadioOption,
  TrnSelectComponent,
  type TrnSelectOption,
  TrnSwitchComponent,
} from '@trinity/components/controls';
import {
  DateTimeFormatService,
  SystemLineSettingsService,
} from '@trinity/platform-native';
import {
  SpaceRoomOrderService,
  TRINITY_ROOM_SORTS,
  isRoomSortMode,
} from '@trinity/data-access/room-library';
import { isDateFormat, isTimeFormat } from '@trinity/util/matrix';
import { CodeAppearanceBlockComponent } from './code-appearance-block.component';
import {
  AppearancePreferenceFieldComponent,
  type AppearancePreferenceField,
} from './appearance-preference-field/appearance-preference-field.component';
import { AppearanceSettingsController } from './appearance-settings.controller';
import { LanguageBlockComponent } from './language-block.component';
import { MessageGesturesBlockComponent } from './message-gestures-block.component';
import { SystemTitleBarBlockComponent } from './system-title-bar-block.component';
import {
  TrnSettingsGroupComponent,
  TrnSettingsRowComponent,
} from '@trinity/components/overlay';
import { SaveFailureComponent } from './save-failure/save-failure.component';
import { PreferenceCatalogSectionComponent } from '../shared/preference-catalog-section/preference-catalog-section.component';
import { settingsTranslator } from '../shared/settings-translator';

/**
 * Appearance settings sub-page: Mode, Theme, text and code size, how dates and times are
 * written, how rooms are ordered inside a space, and which system lines the timeline shows.
 */
@Component({
  selector: 'trn-appearance-settings',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './appearance-settings.component.html',
  providers: [AppearanceSettingsController, provideTranslocoScope('settings')],
  imports: [
    TranslocoDirective,
    TranslocoPipe,
    PreferenceCatalogSectionComponent,
    SaveFailureComponent,
    TrnButton,
    TrnRadioGroupComponent,
    TrnSelectComponent,
    TrnSwitchComponent,
    CodeAppearanceBlockComponent,
    AppearancePreferenceFieldComponent,
    LanguageBlockComponent,
    MessageGesturesBlockComponent,
    SystemTitleBarBlockComponent,
    TrnSettingsGroupComponent,
    TrnSettingsRowComponent,
  ],
})
export class AppearanceSettingsComponent {
  private readonly destroyRef = inject(DestroyRef);
  private readonly translate = settingsTranslator();

  readonly appearance = inject(AppearanceSettingsController);
  /** Light/dark/system, in the shape the radio group takes. */
  readonly modeOptions = computed<readonly TrnRadioOption<string>[]>(() => {
    const translate = this.translate();
    return this.appearance.axes.mode.editor.options.map(
      ({ value, labelKey }) => ({
        value,
        label: translate(labelKey),
        testId: `mode-${value}`,
      }),
    );
  });
  readonly themeField = {
    axis: 'theme',
    headingId: 'appearance-theme-heading',
    testId: 'theme-select',
    optionTestIdPrefix: 'theme',
  } as const satisfies AppearancePreferenceField;
  readonly densityField = {
    axis: 'density',
    headingId: 'appearance-density-heading',
    testId: 'density-select',
    optionTestIdPrefix: 'density',
  } as const satisfies AppearancePreferenceField;
  readonly roomListField = {
    axis: 'roomList',
    headingId: 'appearance-room-list-heading',
    testId: 'room-list-select',
    optionTestIdPrefix: 'room-list',
  } as const satisfies AppearancePreferenceField;
  readonly textSizeField = {
    axis: 'textSize',
    headingId: 'appearance-text-size-heading',
    testId: 'text-scale-select',
    optionTestIdPrefix: 'text-scale',
  } as const satisfies AppearancePreferenceField;
  readonly systemLines = inject(SystemLineSettingsService);
  readonly format = inject(DateTimeFormatService);
  readonly spaceOrder = inject(SpaceRoomOrderService);

  /**
   * The instant every format option is previewed against: a fixed afternoon rather than
   * `Date.now()`, so samples are stable and each option differs only by its format. The
   * afternoon keeps 12/24-hour distinct, and a two-digit day in a single-digit month keeps
   * every date order distinct.
   */
  readonly sample = new Date(2026, 6, 24, 15, 45).getTime();

  readonly resolvedMode = computed(
    () =>
      this.appearance.resolved()?.mode ??
      (this.appearance.axes.mode.value() === 'light' ? 'light' : 'dark'),
  );

  /** Kept enabled in light mode, so the hint says when it applies. */
  readonly trueBlackDescription = computed(() => {
    return this.translate()(
      this.resolvedMode() === 'light'
        ? 'settings.preference.design-system.appearance.true-black.description-light'
        : this.appearance.axes.trueBlack.editor.descriptionKey,
    );
  });

  /** Persist the chosen Mode; projection observes it only after the command commits. */
  onModeChange(value: string): void {
    this.appearance.update('mode', value);
  }
  /**
   * `computed`, not a field initializer, because the sample text is not static.
   *
   * `sampleTime` formats through `format.prefs()`, whose locales come from a `languagechange`
   * listener. Android keeps the WebView alive across an OS language change (`locale` is in the
   * Activity's `configChanges`), so a list built once at construction would keep the old
   * locale while the live template re-renders in the new one.
   */
  readonly timeFormatOptions = computed<readonly TrnSelectOption<string>[]>(
    () => {
      const translate = this.translate();
      return this.format.timeFormats.map((option) => ({
        value: option.id,
        label: `${translate(option.labelKey)} (${this.format.sampleTime(this.sample, option.id)})`,
        testId: `time-format-${option.id}`,
      }));
    },
  );
  /** Reactive for the same reason as {@link timeFormatOptions}. */
  readonly dateFormatOptions = computed<readonly TrnSelectOption<string>[]>(
    () => {
      const translate = this.translate();
      return this.format.dateFormats.map((option) => ({
        value: option.id,
        label: `${translate(option.labelKey)} (${this.format.sampleDate(this.sample, option.id)})`,
        testId: `date-format-${option.id}`,
      }));
    },
  );
  readonly spaceOrderOptions = computed<readonly TrnSelectOption<string>[]>(
    () => {
      const translate = this.translate();
      return TRINITY_ROOM_SORTS.map((option) => ({
        value: option.id,
        label: translate(option.labelKey),
        description: translate(option.descriptionKey),
        testId: `space-order-${option.id}`,
      }));
    },
  );

  /** Apply + persist how the clock is written. */
  onTimeFormatChange(value: string | null | undefined): void {
    if (isTimeFormat(value)) {
      this.format.setTimeFormat(value);
    }
  }

  /** Apply + persist how a date is ordered. */
  onDateFormatChange(value: string | null | undefined): void {
    if (isDateFormat(value)) {
      this.format.setDateFormat(value);
    }
  }

  /** Apply + persist this account's default ordering for spaces with no override. */
  onSpaceOrderChange(value: string | null | undefined): void {
    if (isRoomSortMode(value)) {
      this.spaceOrder
        .setDefault(value)
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe({
          error: (err: unknown) =>
            console.error('Could not save the room ordering preference', err),
        });
    }
  }
}
