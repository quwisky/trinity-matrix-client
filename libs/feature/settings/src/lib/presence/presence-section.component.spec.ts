import { signal } from '@angular/core';
import { render } from '@trinity/testing';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { MockProvider } from 'ng-mocks';
import { of } from 'rxjs';
import { describe, expect, it, type Mock, vi } from 'vitest';
import { IdentityPresenceService } from '@trinity/data-access/identity';
import { type PresenceState } from '@trinity/util/matrix';
import { PresenceSectionComponent } from './presence-section.component';

function providers(
  over: {
    presence?: PresenceState;
    status?: string;
    setOwnPresence?: Mock;
  } = {},
) {
  const setOwnPresence = over.setOwnPresence ?? vi.fn(() => of(undefined));
  const published = signal<PresenceState>(over.presence ?? 'online');
  const publishedStatus = signal(over.status ?? '');
  return {
    list: [
      provideI18nTesting(['common', 'settings']),
      MockProvider(IdentityPresenceService, {
        myPresence: published.asReadonly(),
        myStatusMessage: publishedStatus.asReadonly(),
        loadOwnPresence: vi.fn(),
        setOwnPresence,
      }),
    ],
    setOwnPresence,
    published,
    publishedStatus,
  };
}

describe('PresenceSectionComponent', () => {
  it('renders a radio option for each presence state', async () => {
    const { container } = await render(PresenceSectionComponent, {
      providers: providers().list,
    });
    for (const state of ['online', 'unavailable', 'offline']) {
      expect(
        container.querySelector(`[data-testid=presence-${state}]`),
      ).not.toBeNull();
    }
  });

  it('disables Save until the form differs from the published state', async () => {
    const { fixture, container } = await render(PresenceSectionComponent, {
      providers: providers({ presence: 'online', status: '' }).list,
    });
    const save = container.querySelector<HTMLButtonElement>(
      '[data-testid=presence-save]',
    )!;
    expect(save.disabled).toBe(true);

    fixture.componentInstance.onStateChange('offline');
    fixture.detectChanges();
    expect(save.disabled).toBe(false);
  });

  it('publishes the chosen state and status, then confirms', async () => {
    const { list, setOwnPresence } = providers();
    const { fixture, container } = await render(PresenceSectionComponent, {
      providers: list,
    });
    const cmp = fixture.componentInstance;

    cmp.onStateChange('unavailable');
    const input = container.querySelector<HTMLInputElement>(
      '[data-testid=presence-status]',
    )!;
    input.value = 'in a meeting';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    container
      .querySelector<HTMLButtonElement>('[data-testid=presence-save]')!
      .click();
    fixture.detectChanges();

    expect(setOwnPresence).toHaveBeenCalledWith('unavailable', 'in a meeting');
    expect(
      container.querySelector('[data-testid=presence-saved]'),
    ).not.toBeNull();
  });

  it('seeds the form from the currently published presence', async () => {
    const { fixture } = await render(PresenceSectionComponent, {
      providers: providers({ presence: 'unavailable', status: 'brb' }).list,
    });
    expect(fixture.componentInstance.stateDraft()).toBe('unavailable');
    expect(fixture.componentInstance.statusDraft()).toBe('brb');
  });

  // Save would otherwise publish the form's old values over the newer choice.
  it('follows a status chosen on another device while the form is open', async () => {
    const { list, published, publishedStatus } = providers();
    const { fixture, container } = await render(PresenceSectionComponent, {
      providers: list,
    });

    published.set('unavailable');
    publishedStatus.set('Back at 3');
    fixture.detectChanges();

    expect(fixture.componentInstance.stateDraft()).toBe('unavailable');
    expect(
      container.querySelector<HTMLInputElement>(
        '[data-testid=presence-status]',
      )!.value,
    ).toBe('Back at 3');
    expect(
      container.querySelector<HTMLButtonElement>('[data-testid=presence-save]')!
        .disabled,
    ).toBe(true);
  });
});
