import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { render, screen } from '@trinity/testing';
import { MockProvider } from 'ng-mocks';
import { beforeEach, describe, expect, it } from 'vitest';
import { TrnSwitchComponent } from '@trinity/components/controls';
import { FeatureFlagsService } from '@trinity/platform-native';
import { ExperimentalSettingsComponent } from './experimental-settings.component';

describe('ExperimentalSettingsComponent', () => {
  let deferMediaWhileScrolling: ReturnType<typeof signal<boolean>>;
  let flingPlaceholders: ReturnType<typeof signal<boolean>>;
  let slidingSync: ReturnType<typeof signal<boolean>>;

  beforeEach(() => {
    deferMediaWhileScrolling = signal(false);
    flingPlaceholders = signal(false);
    slidingSync = signal(false);
  });

  function renderPage() {
    return render(ExperimentalSettingsComponent, {
      providers: [
        provideI18nTesting(['common', 'settings']),
        MockProvider(FeatureFlagsService, {
          deferMediaWhileScrolling,
          flingPlaceholders,
          slidingSync,
        }),
      ],
    });
  }

  /** The switch inside one flag's row. */
  function switchIn(
    fixture: Awaited<ReturnType<typeof renderPage>>['fixture'],
    testId: string,
  ): TrnSwitchComponent {
    return fixture.debugElement
      .query(By.css(`[data-testid=${testId}]`))
      .query(By.directive(TrnSwitchComponent)).componentInstance;
  }

  it('offers loading images after fast scrolling as an opt-in, and toggles it', async () => {
    const { fixture } = await renderPage();

    // Named by its own label, with the description that says what it is for.
    const control = screen.getByRole('switch', {
      name: 'Load images after fast scrolling',
    });
    expect(control).toHaveAccessibleDescription(
      'Images in the timeline wait until scrolling slows down, which uses less memory.',
    );
    const toggle = switchIn(fixture, 'flag-defer-media');
    expect(toggle.checked()).toBe(false);

    deferMediaWhileScrolling.set(true);
    fixture.detectChanges();
    expect(toggle.checked()).toBe(true);

    toggle.checkedChange.emit(false);
    expect(
      TestBed.inject(FeatureFlagsService).setDeferMediaWhileScrolling,
    ).toHaveBeenCalledWith(false);
  });

  it('offers blank rows while scrolling fast as an opt-in, and toggles it', async () => {
    const { fixture } = await renderPage();

    const control = screen.getByRole('switch', {
      name: 'Blank rows while scrolling fast',
    });
    expect(control).toHaveAccessibleDescription(
      'Messages that fly past show as blank space until scrolling slows down, which uses less memory.',
    );
    const toggle = switchIn(fixture, 'flag-fling-placeholders');
    expect(toggle.checked()).toBe(false);

    flingPlaceholders.set(true);
    fixture.detectChanges();
    expect(toggle.checked()).toBe(true);

    toggle.checkedChange.emit(false);
    expect(
      TestBed.inject(FeatureFlagsService).setFlingPlaceholders,
    ).toHaveBeenCalledWith(false);
  });

  it('offers faster sync as an opt-in, and toggles it', async () => {
    const { fixture } = await renderPage();

    const control = screen.getByRole('switch', {
      name: 'Faster sync (sliding sync)',
    });
    expect(control).toHaveAccessibleDescription(
      "Loads your most recent rooms first and the rest in the background, on servers that support it. Rooms aren't kept between launches yet. Takes effect next time Trinity starts.",
    );
    const toggle = switchIn(fixture, 'flag-sliding-sync');
    expect(toggle.checked()).toBe(false);

    slidingSync.set(true);
    fixture.detectChanges();
    expect(toggle.checked()).toBe(true);

    toggle.checkedChange.emit(false);
    expect(
      TestBed.inject(FeatureFlagsService).setSlidingSync,
    ).toHaveBeenCalledWith(false);
  });
});
