import { signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { TranslocoService } from '@jsverse/transloco';
import { TrnSelectComponent } from '@trinity/components/controls';
import {
  AppearanceEffects,
  AppearancePreferences,
  provideAppearancePreferences,
  type ResolvedAppearance,
} from '@trinity/application/appearance';
import {
  PREFERENCE_STORAGE_ADAPTER,
  type PreferenceStorageAdapter,
} from '@trinity/runtime/preferences';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { render } from '@trinity/testing';
import { NEVER, firstValueFrom, of, type Observable } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { AppearanceSettingsController } from '../appearance-settings.controller';
import {
  AppearancePreferenceFieldComponent,
  type AppearancePreferenceField,
} from './appearance-preference-field.component';

const THEME_FIELD = {
  axis: 'theme',
  headingId: 'appearance-theme-heading',
  testId: 'theme-select',
  optionTestIdPrefix: 'theme',
} as const satisfies AppearancePreferenceField;

describe('AppearancePreferenceFieldComponent', () => {
  it('renders descriptor metadata and the committed value through stable hooks', async () => {
    const { container } = await renderField(() =>
      of({ kind: 'missing' as const }),
    );

    expect(
      container.querySelector(`#${THEME_FIELD.headingId}`)?.textContent,
    ).toContain('Theme');
    expect(
      container.querySelector('[data-testid=theme-select]')?.textContent,
    ).toContain('Graphite');
    expect(
      container
        .querySelector('[data-testid=theme-select]')
        ?.getAttribute('aria-labelledby'),
    ).toBeNull();
    expect(
      container
        .querySelector('[role=combobox]')
        ?.getAttribute('aria-labelledby'),
    ).toBe(THEME_FIELD.headingId);
  });

  it('does not start a second hydration lifetime from the routed field', async () => {
    const read = vi.fn<PreferenceStorageAdapter['read']>(() => NEVER);
    const { container } = await renderField(read, false);

    expect(read).not.toHaveBeenCalled();
    expect(container.querySelector('[role=combobox][disabled]')).toBeNull();
  });

  it('builds the placeholder as one translated message', async () => {
    const { fixture } = await renderField(() =>
      of({ kind: 'missing' as const }),
    );
    expect(placeholderOf(fixture)).toBe('Select Theme');

    const transloco = TestBed.inject(TranslocoService);
    transloco.setAvailableLangs(['en', 'de']);
    // English underneath, so the keys this test does not stub still resolve.
    transloco.setTranslation(transloco.getTranslation('en'), 'de');
    transloco.setTranslation(
      {
        preference: {
          select: { placeholder: '{label} auswählen' },
          'design-system': { appearance: { theme: { label: 'Design' } } },
        },
      },
      'settings/de',
    );
    transloco.setActiveLang('de');
    await fixture.whenStable();
    fixture.detectChanges();

    expect(placeholderOf(fixture)).toBe('Design auswählen');
  });
});

function placeholderOf(fixture: ComponentFixture<unknown>): string {
  return (
    fixture.debugElement.query(By.directive(TrnSelectComponent))
      .componentInstance as TrnSelectComponent<string>
  ).placeholder();
}

async function renderField(
  read: PreferenceStorageAdapter['read'],
  hydrate = true,
) {
  const resolved = signal<ResolvedAppearance | undefined>(undefined);
  const rendered = await render(AppearancePreferenceFieldComponent, {
    inputs: { field: THEME_FIELD },
    providers: [
      provideI18nTesting(['common', 'settings']),
      AppearanceSettingsController,
      provideAppearancePreferences(),
      {
        provide: PREFERENCE_STORAGE_ADAPTER,
        useValue: {
          read,
          write: () => of({ kind: 'completed' }),
        } satisfies PreferenceStorageAdapter,
      },
      {
        provide: AppearanceEffects,
        useValue: {
          resolved: resolved.asReadonly(),
          run: (): Observable<never> => NEVER,
        } satisfies Pick<AppearanceEffects, 'resolved' | 'run'>,
      },
    ],
  });
  if (hydrate) {
    await firstValueFrom(TestBed.inject(AppearancePreferences).hydrate());
    await rendered.fixture.whenStable();
  }
  return rendered;
}
