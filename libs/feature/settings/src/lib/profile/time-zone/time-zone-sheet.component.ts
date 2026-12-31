import { DOCUMENT } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  linkedSignal,
  signal,
  viewChild,
} from '@angular/core';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import {
  TrnButton,
  TrnLabel,
  TrnRadioGroupComponent,
  TrnSelectComponent,
  type TrnRadioOption,
  type TrnSelectOption,
} from '@trinity/components/controls';
import { TrnSpinnerComponent } from '@trinity/components/generic-content';
import {
  TrnDialogActions,
  TrnDialogShellComponent,
} from '@trinity/components/overlay';
import {
  IdentityService,
  type OwnTimeZone,
} from '@trinity/data-access/identity';
import { commonTranslator } from '@trinity/runtime/i18n';
import { settingsTranslator } from '../../shared/settings-translator';
import { SheetSave } from '../sheet-save';
import { OwnTimeZoneState } from './own-time-zone-state';
import { zoneLabel } from './time-zone-labels';

type TimeZoneChoice = 'none' | 'device' | 'specific';

/**
 * Settings › Profile › Time zone. Nothing is shared until Save, and the device's zone is
 * stored as it is at that moment. Open it with the injector of the page that provides
 * `OwnTimeZoneState`.
 */
@Component({
  selector: 'trn-time-zone-sheet',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './time-zone-sheet.component.html',
  providers: [provideTranslocoScope('settings')],
  imports: [
    TranslocoDirective,
    TrnButton,
    TrnDialogActions,
    TrnDialogShellComponent,
    TrnLabel,
    TrnRadioGroupComponent,
    TrnSelectComponent,
    TrnSpinnerComponent,
  ],
})
export class TimeZoneSheetComponent {
  private readonly identity = inject(IdentityService);
  private readonly translate = settingsTranslator();
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly document = inject(DOCUMENT);
  private readonly injector = inject(Injector);
  private readonly retryButton =
    viewChild<ElementRef<HTMLButtonElement>>('retryButton');
  private readonly deviceTimeZone =
    Intl.DateTimeFormat().resolvedOptions().timeZone;

  private readonly loaded = computed(() => {
    const view = this.state.view();
    return view.kind === 'loaded' ? view : null;
  });
  /** The zone on the profile now; null when none is readable. */
  private readonly sharedZone = computed(() => this.loaded()?.timeZone ?? null);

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

  protected readonly state = inject(OwnTimeZoneState);
  protected readonly save = new SheetSave();
  protected readonly common = commonTranslator();
  protected readonly zoneLabel = zoneLabel;

  protected readonly canChange = computed(
    () => this.loaded()?.canChange ?? false,
  );
  /** The last Save left a value public that the server does not let this account change. */
  protected readonly isKeptByServer = signal(false);

  // Both follow the whole view, not its zone: a save that left the same zone selects it again.
  protected readonly choice = linkedSignal<TimeZoneChoice>(() => {
    const shared = this.loaded()?.timeZone ?? null;
    if (shared === null) {
      return 'none';
    }
    return shared === this.deviceTimeZone ? 'device' : 'specific';
  });
  /** The zone selected in the list. One picked there stays while the profile has no other. */
  protected readonly specificTimeZone = linkedSignal<
    OwnTimeZone | null,
    string | null
  >({
    source: this.loaded,
    computation: (own, previous) => {
      const shared = own?.timeZone ?? null;
      return shared === null || shared === this.deviceTimeZone
        ? (previous?.value ?? null)
        : shared;
    },
  });

  protected readonly choiceOptions = computed<
    readonly TrnRadioOption<TimeZoneChoice>[]
  >(() => {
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
  });

  /** Every zone the runtime knows, plus the shared one when it is an alias such as `UTC`. */
  protected readonly zoneOptions = computed<readonly TrnSelectOption<string>[]>(
    () => {
      const zones = Intl.supportedValuesOf('timeZone');
      const shared = this.sharedZone();
      const listed =
        shared && !zones.includes(shared) ? [shared, ...zones] : zones;
      return listed.map((zone) => ({ value: zone, label: zoneLabel(zone) }));
    },
  );

  protected readonly canSave = computed(() => {
    const isIncomplete = this.choice() === 'specific' && !this.draft();
    const removesUnreadable =
      this.loaded()?.hasUnreadableValue && this.choice() === 'none';
    const isChanged = this.draft() !== this.sharedZone() || removesUnreadable;
    return !isIncomplete && isChanged;
  });

  constructor() {
    // Try again leaves the sheet once loading succeeds, and focus would go with it.
    effect(() => {
      const isLeaving = this.state.view().kind === 'loaded';
      const retryButton = this.retryButton()?.nativeElement;
      if (isLeaving && retryButton === this.document.activeElement) {
        afterNextRender(() => this.focusContent(), { injector: this.injector });
      }
    });
  }

  protected saveChoice(): void {
    const timeZone = this.draft();
    const request = timeZone
      ? this.identity.shareTimeZone(timeZone)
      : this.identity.stopSharingTimeZone();
    this.save.run(request, { check: (own) => this.keepSaved(own, timeZone) });
  }

  /** Returns a message when the profile still shows something else than `requested`. */
  private keepSaved(own: OwnTimeZone, requested: string | null): string | null {
    this.state.apply(own);
    // A field name the server forbids changing can keep another value public.
    const isKept = own.timeZone !== requested || own.hasUnreadableValue;
    this.isKeptByServer.set(isKept);
    return isKept
      ? this.translate()('settings.profile.timeZone.notApplied')
      : null;
  }

  /** The current choice, or the title when nothing can be chosen. */
  private focusContent(): void {
    const sheet = this.host.nativeElement;
    const choice = sheet.querySelector<HTMLElement>('input:checked');
    const title = sheet.querySelector('h2');
    title?.setAttribute('tabindex', '-1');
    (choice ?? title)?.focus();
  }
}
