import { signal, type Type } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import {
  AppearanceEffects,
  AppearancePreferences,
  THEME_PREFERENCE,
  type ResolvedAppearance,
  provideAppearancePreferences,
} from '@trinity/application/appearance';
import { TranslocoService } from '@jsverse/transloco';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { render } from '@trinity/testing';
import { MockProvider } from 'ng-mocks';
import { beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import { SystemLineSettingsService } from '@trinity/platform-native';
import { By } from '@angular/platform-browser';
import {
  TrnSelectComponent,
  TrnSwitchComponent,
} from '@trinity/components/controls';
import { DateTimeFormatService } from '@trinity/platform-native';
import {
  PREFERENCE_STORAGE_ADAPTER,
  type PreferenceStorageAdapter,
} from '@trinity/runtime/preferences';
import {
  SpaceRoomOrderService,
  type RoomSortMode,
  provideRoomLibraryPreferences,
} from '@trinity/data-access/room-library';
import { AppearanceSettingsComponent } from './appearance-settings.component';
import { NEVER, firstValueFrom, of } from 'rxjs';

describe('AppearanceSettingsComponent', () => {
  let resolved: ReturnType<typeof signal<ResolvedAppearance | undefined>>;
  let storageRead: Mock<PreferenceStorageAdapter['read']>;
  let storageWrite: Mock<PreferenceStorageAdapter['write']>;
  let showMembership: ReturnType<typeof signal<boolean>>;
  let showProfile: ReturnType<typeof signal<boolean>>;
  let showRoomChanges: ReturnType<typeof signal<boolean>>;
  let setShowMembership: Mock;
  let setShowProfile: Mock;
  let setShowRoomChanges: Mock;
  let spaceOrderDefault: ReturnType<typeof signal<RoomSortMode>>;
  let setDefault: Mock;

  beforeEach(() => {
    resolved = signal<ResolvedAppearance | undefined>({
      mode: 'dark',
      theme: 'trinity',
      textSize: 'default',
      density: 'cosy',
      roomList: 'rich',
      codeSize: 'default',
      codeLinePresentation: 'auto',
      trueBlack: false,
    });
    storageRead = vi.fn(() => of({ kind: 'missing' }));
    storageWrite = vi.fn(() => of({ kind: 'completed' }));
    showMembership = signal(true);
    showProfile = signal(true);
    showRoomChanges = signal(true);
    setShowMembership = vi.fn();
    setShowProfile = vi.fn();
    setShowRoomChanges = vi.fn();
    spaceOrderDefault = signal<RoomSortMode>('recent');
    setDefault = vi.fn(() => of(void 0));
  });

  async function renderPage() {
    const rendered = await render(AppearanceSettingsComponent, {
      providers: [
        provideI18nTesting(['common', 'settings']),
        provideAppearancePreferences(),
        provideRoomLibraryPreferences(),
        {
          provide: PREFERENCE_STORAGE_ADAPTER,
          useValue: {
            read: storageRead,
            write: storageWrite,
          } satisfies PreferenceStorageAdapter,
        },
        MockProvider(AppearanceEffects, {
          resolved: resolved.asReadonly(),
          run: () => NEVER,
        }),
        MockProvider(SystemLineSettingsService, {
          showMembership,
          showProfile,
          showRoomChanges,
          setShowMembership,
          setShowProfile,
          setShowRoomChanges,
        }),
        // Mocked rather than real: the service injects MatrixClientService (this page has
        // no Matrix client) and hydrates from Capacitor Preferences on construction.
        MockProvider(SpaceRoomOrderService, {
          defaultMode: spaceOrderDefault.asReadonly(),
          setDefault,
        }),
      ],
    });
    await firstValueFrom(TestBed.inject(AppearancePreferences).hydrate());
    await rendered.fixture.whenStable();
    return rendered;
  }

  it('renders the Mode options bound to the current preference', async () => {
    const { container } = await renderPage();

    expect(container.querySelectorAll('[data-testid^=mode-]').length).toBe(3);
    // The bound preference ('system') is reflected on the native radio input.
    const systemInput = container.querySelector<HTMLInputElement>(
      '[data-testid=mode-system] input',
    );
    expect(systemInput?.checked).toBe(true);
    expect(container.textContent).toContain('dark'); // resolved-theme note
  });

  it('offers the space rail’s unread chats choice under Space rail', async () => {
    const { container } = await renderPage();

    const group = [...container.querySelectorAll('trn-settings-group')].find(
      (candidate) => candidate.textContent?.includes('Space rail'),
    );
    expect(
      group?.querySelector('[data-testid=space-rail-unread-chats]')
        ?.textContent,
    ).toContain('Unread chats in the space rail');
    expect(
      group?.querySelector('[data-testid=space-rail-unread-chats-select]')
        ?.textContent,
    ).toContain('Up to 5');
  });

  it('groups the content into the prototype-aligned settings rhythm', async () => {
    const { container } = await renderPage();

    expect(
      container.querySelector('[data-testid=appearance-mode-theme]'),
    ).not.toBeNull();
    expect(
      container.querySelector('[data-testid=appearance-layout]'),
    ).not.toBeNull();
    expect(
      container.querySelectorAll('trn-settings-row').length,
    ).toBeGreaterThanOrEqual(5);
    expect(
      container.querySelector('trn-radio-group')?.getAttribute('data-layout'),
    ).toBe('segmented');
  });

  it('builds every Appearance control on the shared settings row', async () => {
    const { container } = await renderPage();

    // The ad-hoc `text-sm font-semibold` labels are gone: the row owns label typography.
    expect(
      container.querySelectorAll('.text-sm.font-semibold, strong.block'),
    ).toHaveLength(0);
    for (const testId of [
      'theme-select',
      'density-select',
      'room-list-select',
      'text-scale-select',
      'code-scale-select',
      'code-lines-select',
      'time-format-select',
      'date-format-select',
      'space-order-select',
      'message-swipe-select',
      'timeline-show-membership',
    ]) {
      const control = container.querySelector(`[data-testid=${testId}]`);
      expect(control, testId).not.toBeNull();
      expect(
        control!.closest('trn-settings-row') ??
          (control!.matches('trn-settings-row') ? control : null),
        testId,
      ).not.toBeNull();
    }
    // Rows carry no inline padding or margin of their own: the content column owns it.
    expect(
      container.querySelectorAll('trn-settings-row[class*="px-"]'),
    ).toHaveLength(0);
  });

  it('renders the Mode group and Theme control without a preview', async () => {
    const { container } = await renderPage();

    expect(
      container.querySelector('[data-testid=appearance-mode-theme]'),
    ).not.toBeNull();
    expect(
      container.querySelector('[data-testid=theme-select]'),
    ).not.toBeNull();
    expect(
      container.querySelector('[data-testid=appearance-preview]'),
    ).toBeNull();
  });

  it('offers true black under Mode, off by default, and saves the choice', async () => {
    const { container, fixture } = await renderPage();

    const row = container.querySelector(
      '[data-testid=appearance-mode-theme] [data-testid=true-black]',
    );
    expect(row?.textContent).toContain('True black backgrounds');
    expect(row?.textContent).toContain(
      'Pure black in dark mode saves battery on OLED screens.',
    );
    const toggle = switchFor(fixture, 'true-black')!;
    expect(toggle.checked()).toBe(false);

    toggle.checkedChange.emit(true);
    await fixture.whenStable();

    expect(TestBed.inject(AppearancePreferences).axes.trueBlack.value()).toBe(
      true,
    );
    expect(storageWrite).toHaveBeenCalledWith(
      expect.objectContaining({
        key: 'trinity.appearance.true-black',
        payload: JSON.stringify({ version: 1, value: true }),
      }),
    );
    expect(toggle.checked()).toBe(true);
  });

  it('says true black waits for dark mode while light mode shows, and stays enabled', async () => {
    resolved.update((value) => value && { ...value, mode: 'light' });
    const { container, fixture } = await renderPage();

    expect(
      container
        .querySelector('#true-black-switch-description')
        ?.textContent?.trim(),
    ).toBe(
      'Pure black in dark mode saves battery on OLED screens. Takes effect in dark mode.',
    );
    expect(switchFor(fixture, 'true-black')!.disabled()).toBe(false);

    resolved.update((value) => value && { ...value, mode: 'dark' });
    await fixture.whenStable();
    expect(
      container
        .querySelector('#true-black-switch-description')
        ?.textContent?.trim(),
    ).toBe('Pure black in dark mode saves battery on OLED screens.');
  });

  it('shows the light-mode true black hint as one translated sentence', async () => {
    resolved.update((value) => value && { ...value, mode: 'light' });
    const { container, fixture } = await renderPage();
    const transloco = TestBed.inject(TranslocoService);
    transloco.setAvailableLangs(['en', 'de']);
    // English underneath, so the keys this test does not stub still resolve.
    transloco.setTranslation(transloco.getTranslation('en'), 'de');
    transloco.setTranslation(
      {
        preference: {
          'design-system': {
            appearance: {
              'true-black': {
                description: 'Reines Schwarz im dunklen Modus.',
                'description-light':
                  'Reines Schwarz, sobald der Modus dunkel ist.',
              },
            },
          },
        },
      },
      'settings/de',
    );
    transloco.setActiveLang('de');
    await fixture.whenStable();
    fixture.detectChanges();

    expect(
      container
        .querySelector('#true-black-switch-description')
        ?.textContent?.trim(),
    ).toBe('Reines Schwarz, sobald der Modus dunkel ist.');
  });

  it('applies the chosen Mode on change', async () => {
    const { fixture } = await renderPage();

    fixture.componentInstance.onModeChange('light');

    expect(TestBed.inject(AppearancePreferences).axes.mode.value()).toBe(
      'light',
    );
    expect(storageWrite).toHaveBeenCalledOnce();
  });

  it('surfaces one recoverable warning when one Appearance axis fails hydration', async () => {
    storageRead.mockImplementation((request) =>
      of(
        request.key === THEME_PREFERENCE.persistence.key
          ? {
              kind: 'found',
              payload: JSON.stringify({
                version: 1,
                value: 'removed-theme',
              }),
            }
          : { kind: 'missing' },
      ),
    );

    const { container } = await renderPage();

    expect(
      container.querySelectorAll('[data-testid=appearance-hydration-warning]'),
    ).toHaveLength(1);
    expect(
      container.querySelector('[data-testid=appearance-hydration-recover]'),
    ).not.toBeNull();
  });

  it('gives every enumerated control an accessible name via aria-labelledby', async () => {
    const { container } = await renderPage();

    const labelled = [
      container.querySelector('[role=radiogroup]'),
      ...Array.from(container.querySelectorAll('trn-select [role=combobox]')),
    ];
    // Every entry must actually be present, or a missing control would pass this sweep by
    // being null. `text-scale-select` was absent from this list until the code-size block
    // was added beside it.
    expect(labelled.every(Boolean)).toBe(true);
    for (const control of labelled) {
      const id = control?.getAttribute('aria-labelledby');
      expect(id).toBeTruthy();
      expect(
        container.querySelector(`#${id}`)?.textContent?.trim(),
      ).toBeTruthy();
    }
  });

  // The option lists render in a CDK overlay only once opened (jsdom has no
  // ResizeObserver/scrollIntoView), so the open→select round-trip is covered in e2e — same as
  // the Theme dropdown above. Here: the controls exist, are bound, and validate what they
  // are handed.
  it('offers every registered text size, bound to the current one', async () => {
    const { container, fixture } = await renderPage();
    fixture.componentInstance.appearance.update('textSize', 'large');
    fixture.detectChanges();

    const trigger = container.querySelector('[data-testid=text-scale-select]');
    expect(trigger).not.toBeNull();
    expect(trigger!.textContent).toContain('Large');
  });

  it('applies a chosen text size through the descriptor command', async () => {
    const { fixture } = await renderPage();
    fixture.componentInstance.appearance.update('textSize', 'larger');

    expect(TestBed.inject(AppearancePreferences).axes.textSize.value()).toBe(
      'larger',
    );
  });

  describe('date and time', () => {
    // Presence and shape only — what each dropdown SHOWS for the stored preference is the
    // test below, which is the one #168 is about.
    it('renders both format dropdowns as select controls', async () => {
      const { container } = await renderPage();

      for (const testid of ['time-format-select', 'date-format-select']) {
        const select = container.querySelector(`[data-testid=${testid}]`);
        expect(select?.tagName.toLowerCase(), testid).toBe('trn-select');
        expect(select?.querySelector('button'), testid).not.toBeNull();
      }
    });

    // #168. The trigger renders from the bound VALUE, not from the chosen item's markup, so
    // a select with no label lookup showed `h24` and `dmy` — identifiers that appear nowhere
    // else in the UI, in place of the worked example the reader had just clicked.
    // `<trn-select>` derives the label from the options it already holds, and this pins the
    // user-visible result for the two dropdowns that were wrong.
    //
    // `h24`/`dmy` rather than the default `system` on purpose: 'Match system' CONTAINS
    // 'system', so the negative half of the assertion would pass on the defect itself.
    // Only the label's stable half is asserted — the parenthetical sample is locale-derived
    // and belongs to the sample-instant test above.
    it('shows each chosen format’s label on the collapsed trigger, not the stored id', async () => {
      const { fixture, container } = await renderPage();
      const format = TestBed.inject(DateTimeFormatService);

      format.setTimeFormat('h24');
      format.setDateFormat('dmy');
      fixture.detectChanges();

      const triggerText = (testid: string) =>
        container.querySelector(`[data-testid=${testid}] hlm-select-trigger`)
          ?.textContent ?? '';

      expect(triggerText('time-format-select')).toContain('24-hour');
      expect(triggerText('time-format-select')).not.toContain('h24');
      expect(triggerText('date-format-select')).toContain('Day first');
      expect(triggerText('date-format-select')).not.toContain('dmy');
    });

    it('re-previews the options when the system locale changes', async () => {
      // The regression this pins. The option lists were built once, in a field initializer,
      // so their preview text froze at construction. `sample` is a fixed instant on purpose,
      // but the preview formats it through `prefs()`, whose locales come from a
      // `languagechange` listener — and Android keeps the WebView alive across an OS
      // language change (`locale` sits in the Activity's `configChanges`). The paragraph
      // below the dropdowns stayed a live template call, so the same screen ended up
      // previewing "Match system" two contradictory ways.
      //
      // Driven through the real mechanism — stub the chain `systemLocales()` reads, then
      // fire the event the service listens for — rather than poking a setter, because the
      // service exposes none and the event is what actually happens on device.
      const languages = vi.spyOn(navigator, 'languages', 'get');

      languages.mockReturnValue(['en-US']);
      const { fixture, container } = await renderPage();
      window.dispatchEvent(new Event('languagechange'));
      fixture.detectChanges();
      const before =
        container.querySelector('[data-testid=time-format-select]')
          ?.textContent ?? '';

      languages.mockReturnValue(['de-DE']);
      window.dispatchEvent(new Event('languagechange'));
      fixture.detectChanges();

      expect(before).not.toBe('');
      expect(
        container.querySelector('[data-testid=time-format-select]')
          ?.textContent,
      ).not.toBe(before);
    });

    it('shows the current formats applied to a sample instant', async () => {
      const { fixture, container } = await renderPage();
      const format = TestBed.inject(DateTimeFormatService);

      format.setTimeFormat('h24');
      format.setDateFormat('iso');
      fixture.detectChanges();

      expect(
        container.querySelector('[data-testid=date-time-showing]')?.textContent,
      ).toContain('2026-07-24, 15:45');
    });

    // Each handler is a separate binding, so a copy-paste slip (date bound to setTimeFormat)
    // would otherwise ship green — nothing else covers this wiring.
    it('persists each axis independently', async () => {
      const { fixture } = await renderPage();
      const format = TestBed.inject(DateTimeFormatService);

      fixture.componentInstance.onTimeFormatChange('h12');
      expect(format.timeFormat()).toBe('h12');
      expect(format.dateFormat()).toBe('system');

      fixture.componentInstance.onDateFormatChange('dmy');
      expect(format.dateFormat()).toBe('dmy');
      expect(format.timeFormat()).toBe('h12');
    });

    // the kit select's valueChange is typed `string | null | undefined`, so the handlers guard
    // rather than cast — a stray value must not become the app-wide format.
    it('ignores a value that is not one of the offered ids', async () => {
      const { fixture } = await renderPage();
      const format = TestBed.inject(DateTimeFormatService);
      format.setTimeFormat('h24');

      fixture.componentInstance.onTimeFormatChange(null);
      fixture.componentInstance.onTimeFormatChange('nonsense');

      expect(format.timeFormat()).toBe('h24');
    });
  });

  // Same jsdom caveat as the Theme dropdown: the option list lives in a CDK overlay that
  // only renders once opened, so the open→select round-trip is covered in e2e.
  describe('room order in spaces', () => {
    it('renders a select bound to this account’s default', async () => {
      spaceOrderDefault.set('alphabetical');
      const { container } = await renderPage();

      const select = container.querySelector(
        '[data-testid=space-order-select]',
      );
      expect(select).not.toBeNull();
      expect(select?.querySelector('button')).not.toBeNull();
    });

    it('shows the label on the collapsed trigger, not the stored id', async () => {
      // The select renders the trigger from the bound VALUE rather than the chosen option's
      // markup, so a control that just echoed the value would read "recent" here. This used
      // to be asserted through the component's own `spaceOrderLabel` lookup, which existed
      // only to feed the kit's `itemToString`; `<trn-select>` derives it from the options it
      // already holds, so the lookup is gone and the rendered trigger is the thing to check.
      const { container } = await renderPage();
      const trigger = container.querySelector(
        '[data-testid="space-order-select"] hlm-select-trigger',
      );

      expect(trigger?.textContent).toContain('Recent activity');
      expect(trigger?.textContent).not.toContain('recent');
    });

    it('applies the chosen default', async () => {
      const { fixture } = await renderPage();

      fixture.componentInstance.onSpaceOrderChange('space');

      expect(setDefault).toHaveBeenCalledWith('space');
    });

    it('ignores a value that is not one of the offered ids', async () => {
      const { fixture } = await renderPage();

      fixture.componentInstance.onSpaceOrderChange(null);
      fixture.componentInstance.onSpaceOrderChange(undefined);
      fixture.componentInstance.onSpaceOrderChange('a-z');

      expect(setDefault).not.toHaveBeenCalled();
    });

    it('says the preference is per account and device-local', async () => {
      // The page's other controls are device-wide, so the copy has to carry the difference.
      const { container } = await renderPage();

      expect(container.textContent).toContain(
        'Saved per account on this device',
      );
    });
  });

  it('renders the Theme dropdown as a select control', async () => {
    // The option list renders in a CDK overlay only once opened (needs a real browser —
    // ResizeObserver/scrollIntoView are absent in jsdom), so the open→select round-trip
    // is covered in e2e (settings.spec.mts). Here: the control is present and is an
    // trn-select with a trigger button.
    const { container } = await renderPage();

    const select = container.querySelector('[data-testid=theme-select]');
    expect(select?.tagName.toLowerCase()).toBe('trn-select');
    expect(select?.querySelector('button')).not.toBeNull();
  });

  it('offers Spacious in the density select', async () => {
    const { fixture } = await renderPage();

    expect(
      selectFor(fixture, 'density-select')
        ?.options()
        .map(({ value, label }) => [value, label]),
    ).toContainEqual(['spacious', 'Spacious']);
  });

  it('offers Rich and Compact in the room list select', async () => {
    const { fixture } = await renderPage();

    expect(
      selectFor(fixture, 'room-list-select')
        ?.options()
        .map(({ value, label }) => [value, label]),
    ).toEqual([
      ['rich', 'Rich'],
      ['compact', 'Compact'],
    ]);
  });

  // #168, and the quietest of the three: the Theme dropdown lost only a capital letter,
  // reading `amethyst` under an option labelled 'Amethyst'. `toContain` is case-sensitive,
  // which is the whole reason the negative half of this assertion can still fail.
  it('shows the chosen Theme label on the collapsed trigger, not the stored id', async () => {
    const { container, fixture } = await renderPage();
    selectFor(fixture, 'theme-select')?.value.set('amethyst');
    fixture.detectChanges();

    const trigger = container.querySelector(
      '[data-testid="theme-select"] hlm-select-trigger',
    );

    expect(trigger?.textContent).toContain('Amethyst');
    expect(trigger?.textContent).not.toContain('amethyst');
  });

  it('applies the chosen Theme when the dropdown emits a value', async () => {
    const { fixture } = await renderPage();

    fixture.componentInstance.appearance.update('theme', 'amethyst');

    expect(TestBed.inject(AppearancePreferences).axes.theme.value()).toBe(
      'amethyst',
    );
  });

  it('keeps the committed Theme visible and renders inline Retry after a failed write', async () => {
    storageWrite
      .mockReturnValueOnce(
        of({
          kind: 'unavailable',
          diagnostic: { code: 'device-storage-unavailable' },
        }),
      )
      .mockReturnValueOnce(of({ kind: 'completed' }));
    const { container, fixture } = await renderPage();

    fixture.componentInstance.appearance.update('theme', 'amethyst');
    fixture.detectChanges();

    const trigger = container.querySelector(
      '[data-testid="theme-select"] hlm-select-trigger',
    );
    expect(trigger?.textContent).toContain('Graphite');
    expect(
      container.querySelector('[data-testid=theme-select-failure]'),
    ).not.toBeNull();

    container
      .querySelector<HTMLButtonElement>('[data-testid=theme-select-retry]')
      ?.click();
    fixture.detectChanges();

    expect(trigger?.textContent).toContain('Amethyst');
    expect(
      container.querySelector('[data-testid=theme-select-failure]'),
    ).toBeNull();
  });

  /** The `trn-switch` inside the labelled toggle with the given testid. */
  function componentFor<T>(
    fixture: ComponentFixture<AppearanceSettingsComponent>,
    directive: Type<T>,
    matches: (element: HTMLElement) => boolean,
  ): T | undefined {
    const control = fixture.debugElement
      .queryAll(By.directive(directive))
      .find((candidate) => matches(candidate.nativeElement as HTMLElement));
    return control?.componentInstance as T | undefined;
  }

  function switchFor(
    fixture: ComponentFixture<AppearanceSettingsComponent>,
    testid: string,
  ): TrnSwitchComponent | undefined {
    return componentFor(fixture, TrnSwitchComponent, (element) =>
      Boolean(element.closest(`[data-testid=${testid}]`)),
    );
  }

  function selectFor(
    fixture: ComponentFixture<AppearanceSettingsComponent>,
    testid: string,
  ): TrnSelectComponent<string> | undefined {
    return componentFor<TrnSelectComponent<string>>(
      fixture,
      TrnSelectComponent,
      (element) => element.matches(`[data-testid=${testid}]`),
    );
  }

  // Each switch is a separate binding, so a copy-paste slip (profile bound to
  // showMembership) would otherwise ship green — nothing else covers this wiring.
  it('reflects each timeline category independently', async () => {
    showProfile.set(false);
    const { fixture } = await renderPage();

    expect(switchFor(fixture, 'timeline-show-membership')!.checked()).toBe(
      true,
    );
    expect(switchFor(fixture, 'timeline-show-profile')!.checked()).toBe(false);
    expect(switchFor(fixture, 'timeline-show-room-changes')!.checked()).toBe(
      true,
    );
  });

  it('offers presence on message avatars in the Timeline group, on by default', async () => {
    const { container, fixture } = await renderPage();

    const group = [...container.querySelectorAll('trn-settings-group')].find(
      (candidate) => candidate.textContent?.includes('Show joins and leaves'),
    );
    expect(
      group?.querySelector('[data-testid=timeline-avatar-presence]')
        ?.textContent,
    ).toContain('Show presence on message avatars');
    expect(switchFor(fixture, 'timeline-avatar-presence')!.checked()).toBe(
      true,
    );
  });

  it('writes each timeline toggle to its own setter', async () => {
    const { fixture } = await renderPage();

    switchFor(fixture, 'timeline-show-profile')!.checkedChange.emit(false);
    expect(setShowProfile).toHaveBeenCalledWith(false);
    // The neighbouring switches must not move — they are separate preferences.
    expect(setShowMembership).not.toHaveBeenCalled();
    expect(setShowRoomChanges).not.toHaveBeenCalled();

    switchFor(fixture, 'timeline-show-membership')!.checkedChange.emit(false);
    expect(setShowMembership).toHaveBeenCalledWith(false);

    switchFor(fixture, 'timeline-show-room-changes')!.checkedChange.emit(false);
    expect(setShowRoomChanges).toHaveBeenCalledWith(false);
  });
});
