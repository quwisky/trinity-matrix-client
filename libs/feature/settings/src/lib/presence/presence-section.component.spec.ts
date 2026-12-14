import { signal } from '@angular/core';
import { render } from '@trinity/testing';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { MockProvider } from 'ng-mocks';
import { Subject } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import {
  AccountIdentitiesService,
  IdentityPresenceService,
  IdentityService,
} from '@trinity/data-access/identity';
import { type PresenceState } from '@trinity/util/matrix';
import { PresenceSectionComponent } from './presence-section.component';

/**
 * Renders the section over a presence service that publishes as the real one does: each
 * call stays open until the test settles it, and success updates the published values.
 */
async function setup(
  over: { presence?: PresenceState; status?: string; available?: boolean } = {},
) {
  const published = signal<PresenceState>(over.presence ?? 'online');
  const publishedStatus = signal(over.status ?? '');
  const available = signal(over.available ?? true);
  const calls: Subject<void>[] = [];
  const setOwnPresence = vi.fn((state: PresenceState, status: string) => {
    const call = new Subject<void>();
    calls.push(call);
    call.subscribe({
      complete: () => {
        published.set(state);
        publishedStatus.set(status.trim());
      },
      error: () => undefined,
    });
    return call.asObservable();
  });
  const view = await render(PresenceSectionComponent, {
    providers: [
      provideI18nTesting(['common', 'settings']),
      MockProvider(IdentityPresenceService, {
        myPresence: published.asReadonly(),
        myStatusMessage: publishedStatus.asReadonly(),
        presenceAvailable: available.asReadonly(),
        loadOwnPresence: vi.fn(),
        setOwnPresence,
      }),
      MockProvider(IdentityService, {
        activeUserId: signal('@alex:hs').asReadonly(),
      }),
      MockProvider(AccountIdentitiesService, {
        identityOf: (userId: string) => ({
          userId,
          displayName: 'Alexandria',
          avatarMxc: null,
        }),
      }),
    ],
  });
  const { fixture, container } = view;
  const byId = <T extends HTMLElement>(testId: string): T | null =>
    container.querySelector<T>(`[data-testid=${testId}]`);
  const radio = (state: PresenceState): HTMLInputElement =>
    byId(`presence-${state}`)!.querySelector('input')!;
  const status = byId<HTMLInputElement>('presence-status')!;
  const save = byId<HTMLButtonElement>('presence-save')!;
  return {
    fixture,
    container,
    byId,
    radio,
    status,
    save,
    setOwnPresence,
    published,
    publishedStatus,
    available,
    choose(state: PresenceState): void {
      radio(state).click();
      fixture.detectChanges();
    },
    type(text: string): void {
      status.value = text;
      status.dispatchEvent(new Event('input'));
      fixture.detectChanges();
    },
    pressEnter(): void {
      status.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
      fixture.detectChanges();
    },
    /** Settles the oldest open publish. */
    settle(outcome: 'ok' | 'fail' = 'ok'): void {
      const call = calls.shift()!;
      if (outcome === 'ok') {
        call.complete();
      } else {
        call.error(new Error('rate limited'));
      }
      fixture.detectChanges();
    },
  };
}

describe('PresenceSectionComponent', () => {
  it('previews the published availability and status, not the drafts', async () => {
    const view = await setup({ presence: 'unavailable', status: 'brb' });
    const preview = view.byId('presence-preview-text')!;
    expect(view.byId('presence-preview')!.textContent).toContain('Alexandria');
    expect(preview.textContent?.trim()).toBe('Away · brb');

    view.type('something else');
    expect(preview.textContent?.trim()).toBe('Away · brb');
  });

  it('offers each availability with its description', async () => {
    const view = await setup();
    for (const state of ['online', 'unavailable', 'offline'] as const) {
      const described = view.radio(state).getAttribute('aria-describedby')!;
      expect(
        view.container.querySelector(`#${described}`)?.textContent?.trim(),
      ).not.toBe('');
    }
    expect(view.radio('online').checked).toBe(true);
  });

  it('publishes an availability when it is chosen, with the published status', async () => {
    const view = await setup({ status: 'brb' });
    view.type('an unsaved draft');

    view.choose('unavailable');
    expect(view.setOwnPresence).toHaveBeenCalledExactlyOnceWith(
      'unavailable',
      'brb',
    );
    expect(view.radio('unavailable').checked).toBe(true);

    view.settle();
    expect(view.radio('unavailable').checked).toBe(true);
    expect(view.byId('presence-state-error')).toBeNull();
    expect(view.status.value).toBe('an unsaved draft');
  });

  it('returns to the published availability and says so when the change fails', async () => {
    const view = await setup();
    view.choose('unavailable');
    view.settle('fail');

    expect(view.radio('online').checked).toBe(true);
    const error = view.byId('presence-state-error')!;
    expect(error.getAttribute('role')).toBe('alert');
    expect(error.textContent).toContain('Away');

    view.choose('offline');
    expect(view.byId('presence-state-error')).toBeNull();
  });

  it('publishes the latest choice after the one in flight, and ends on it', async () => {
    const view = await setup();
    view.choose('unavailable');
    view.choose('offline');
    expect(view.setOwnPresence).toHaveBeenCalledTimes(1);
    expect(view.radio('offline').checked).toBe(true);

    view.settle('fail');
    expect(view.setOwnPresence).toHaveBeenLastCalledWith('offline', '');
    expect(view.byId('presence-state-error')).toBeNull();

    view.settle();
    expect(view.setOwnPresence).toHaveBeenCalledTimes(2);
    expect(view.published()).toBe('offline');
    expect(view.radio('offline').checked).toBe(true);
  });

  it('publishes nothing more when the choice returns to the published one', async () => {
    const view = await setup();
    view.choose('unavailable');
    view.choose('online');
    view.settle('fail');

    expect(view.setOwnPresence).toHaveBeenCalledTimes(1);
    expect(view.radio('online').checked).toBe(true);
    expect(view.byId('presence-state-error')).toBeNull();
  });

  it('enables Save only when the trimmed text differs from the published one', async () => {
    const view = await setup({ status: 'brb' });
    expect(view.save.disabled).toBe(true);

    view.type(' brb ');
    expect(view.save.disabled).toBe(true);

    view.type('back soon');
    expect(view.save.disabled).toBe(false);
  });

  it('saves the status with the published availability and confirms politely', async () => {
    const view = await setup({ presence: 'unavailable' });
    view.type('in a meeting');
    view.save.click();
    view.fixture.detectChanges();

    expect(view.setOwnPresence).toHaveBeenCalledExactlyOnceWith(
      'unavailable',
      'in a meeting',
    );
    expect(view.byId('presence-saved')).toBeNull();

    view.settle();
    const saved = view.byId('presence-saved')!;
    expect(saved.textContent).toContain('Saved');
    expect(saved.closest('[role=status]')).not.toBeNull();
    expect(view.save.disabled).toBe(true);

    view.type('in a meeting until 3');
    expect(view.byId('presence-saved')).toBeNull();
  });

  it('saves on Enter, and not while the text is unchanged', async () => {
    const view = await setup();
    view.pressEnter();
    expect(view.setOwnPresence).not.toHaveBeenCalled();

    view.type('lunch');
    view.pressEnter();
    expect(view.setOwnPresence).toHaveBeenCalledExactlyOnceWith(
      'online',
      'lunch',
    );
  });

  it('clears the box, and Save then publishes the empty status', async () => {
    const view = await setup({ status: 'brb' });
    view.byId<HTMLButtonElement>('presence-status-clear')!.click();
    view.fixture.detectChanges();

    expect(view.status.value).toBe('');
    expect(view.byId('presence-status-clear')).toBeNull();
    expect(view.container.ownerDocument.activeElement).toBe(view.status);

    view.save.click();
    view.settle();
    expect(view.setOwnPresence).toHaveBeenCalledExactlyOnceWith('online', '');
    expect(view.publishedStatus()).toBe('');
  });

  it('counts the typed characters against the limit', async () => {
    const view = await setup({ status: 'brb' });
    const count = view.byId('presence-status-count')!;
    expect(count.textContent?.trim()).toBe('3 / 60');

    view.type('back at 3');
    expect(count.textContent?.trim()).toBe('9 / 60');
    expect(view.status.getAttribute('maxlength')).toBe('60');
  });

  it('keeps the typed text and reports a failed save', async () => {
    const view = await setup();
    view.type('lunch, back at 1');
    view.save.click();
    view.settle('fail');

    expect(view.byId('presence-status-error')!.getAttribute('role')).toBe(
      'alert',
    );
    expect(view.byId('presence-saved')).toBeNull();
    expect(view.status.value).toBe('lunch, back at 1');
    expect(view.save.disabled).toBe(false);
    expect(view.save.textContent?.trim()).toBe('Try again');

    view.type('lunch');
    expect(view.byId('presence-status-error')).toBeNull();
  });

  it('holds an availability chosen during a save until the save has finished', async () => {
    const view = await setup();
    view.type('lunch');
    view.save.click();
    view.choose('offline');
    expect(view.setOwnPresence).toHaveBeenCalledTimes(1);

    view.settle();
    expect(view.setOwnPresence).toHaveBeenLastCalledWith('offline', 'lunch');
  });

  it('warns when presence is unavailable and keeps the controls usable', async () => {
    const view = await setup({ available: false });
    expect(view.byId('presence-server-off')).not.toBeNull();
    expect(view.radio('offline').disabled).toBe(false);
    expect(view.status.disabled).toBe(false);

    view.available.set(true);
    view.fixture.detectChanges();
    expect(view.byId('presence-server-off')).toBeNull();
  });

  // Save would otherwise publish the form's old values over the newer choice.
  it('follows an availability and status chosen on another device', async () => {
    const view = await setup();
    view.published.set('unavailable');
    view.publishedStatus.set('Back at 3');
    view.fixture.detectChanges();

    expect(view.radio('unavailable').checked).toBe(true);
    expect(view.status.value).toBe('Back at 3');
    expect(view.save.disabled).toBe(true);
    expect(view.byId('presence-preview-text')!.textContent?.trim()).toBe(
      'Away · Back at 3',
    );
  });

  it('shows the caveat about homeservers beside every other message', async () => {
    const view = await setup();
    const caveat = 'Some homeservers disable or rate-limit presence';
    expect(view.container.textContent).toContain(caveat);

    view.type('lunch');
    view.save.click();
    view.settle('fail');
    expect(view.container.textContent).toContain(caveat);
  });
});
