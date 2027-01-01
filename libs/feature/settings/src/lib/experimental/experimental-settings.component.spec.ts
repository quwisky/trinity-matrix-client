import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { signal } from '@angular/core';
import { of } from 'rxjs';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { render, screen } from '@trinity/testing';
import { MockProvider } from 'ng-mocks';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TrnSwitchComponent } from '@trinity/components/controls';
import { TrnAlertService } from '@trinity/components/overlay';
import { FeatureFlagsService } from '@trinity/platform-native';
import { ExperimentalSettingsComponent } from './experimental-settings.component';

describe('ExperimentalSettingsComponent', () => {
  let deferMediaWhileScrolling: ReturnType<typeof signal<boolean>>;
  let flingPlaceholders: ReturnType<typeof signal<boolean>>;
  let slidingSync: ReturnType<typeof signal<boolean>>;
  let richTextComposer: ReturnType<typeof signal<boolean>>;

  beforeEach(() => {
    deferMediaWhileScrolling = signal(false);
    flingPlaceholders = signal(false);
    slidingSync = signal(false);
    richTextComposer = signal(false);
  });

  function renderPage(confirmAnswer = true) {
    return render(ExperimentalSettingsComponent, {
      providers: [
        provideI18nTesting(['common', 'settings']),
        MockProvider(FeatureFlagsService, {
          deferMediaWhileScrolling,
          flingPlaceholders,
          slidingSync,
          richTextComposer,
        }),
        MockProvider(TrnAlertService, {
          confirm$: vi.fn(() => of(confirmAnswer)),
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

  it('offers the rich text composer as an opt-in, and toggles it', async () => {
    const { fixture } = await renderPage();

    expect(
      screen.getByRole('switch', { name: 'Rich text composer' }),
    ).toHaveAccessibleDescription(
      'Shows bold, lists, links and other formatting as you write, instead of as Markdown. Messages are sent the same way.',
    );
    const toggle = switchIn(fixture, 'flag-rich-text-composer');
    expect(toggle.checked()).toBe(false);

    toggle.checkedChange.emit(true);
    expect(
      TestBed.inject(FeatureFlagsService).setRichTextComposer,
    ).toHaveBeenCalledWith(true);
  });

  it('offers faster sync as an opt-in, and toggles it', async () => {
    const { fixture } = await renderPage();

    const control = screen.getByRole('switch', {
      name: 'Faster sync (sliding sync)',
    });
    expect(control).toHaveAccessibleDescription(
      'Loads your most recent rooms first and the rest in the background, on servers that support it (MSC4186). Rooms are kept between launches, so Trinity Chat shows them straight away, even without a connection. Takes effect next time Trinity Chat starts.',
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

  describe('sliding sync confirmation', () => {
    const syncSwitch = () =>
      screen.getByRole('switch', { name: 'Faster sync (sliding sync)' });

    it('asks before turning sliding sync on', async () => {
      await renderPage();

      syncSwitch().click();

      expect(TestBed.inject(TrnAlertService).confirm$).toHaveBeenCalledWith(
        expect.objectContaining({
          header: 'Turn on sliding sync?',
          message: expect.stringContaining(
            'shows them straight away, even when it starts without a connection',
          ),
          confirmText: 'Turn on',
          variant: 'neutral',
        }),
      );
    });

    it('turns it on when confirmed', async () => {
      await renderPage();

      syncSwitch().click();

      const { setSlidingSync } = TestBed.inject(FeatureFlagsService);
      expect(setSlidingSync).toHaveBeenCalledTimes(1);
      expect(setSlidingSync).toHaveBeenCalledWith(true);
    });

    it('leaves it off when cancelled', async () => {
      const { fixture } = await renderPage(false);

      syncSwitch().click();
      await fixture.whenStable();

      expect(
        TestBed.inject(FeatureFlagsService).setSlidingSync,
      ).not.toHaveBeenCalled();
      expect(syncSwitch()).not.toBeChecked();
    });

    it('asks before turning it off', async () => {
      slidingSync.set(true);
      await renderPage();

      syncSwitch().click();

      expect(TestBed.inject(TrnAlertService).confirm$).toHaveBeenCalledWith(
        expect.objectContaining({
          header: 'Turn off sliding sync?',
          message: expect.stringContaining('goes back to its usual sync'),
          confirmText: 'Turn off',
        }),
      );
      expect(
        TestBed.inject(FeatureFlagsService).setSlidingSync,
      ).toHaveBeenCalledWith(false);
    });

    it('toggles the other flags without a dialog', async () => {
      const { fixture } = await renderPage();

      switchIn(fixture, 'flag-defer-media').checkedChange.emit(true);

      expect(TestBed.inject(TrnAlertService).confirm$).not.toHaveBeenCalled();
    });
  });
});
