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
  over: { presence?: PresenceState; status?: string; failed?: boolean } = {},
) {
  const published = signal<PresenceState>(over.presence ?? 'online');
  const publishedStatus = signal(over.status ?? '');
  const failed = signal(over.failed ?? false);
  const activeUserId = signal('@alex:hs');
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
        presenceFailed: failed.asReadonly(),
        loadOwnPresence: vi.fn(),
        setOwnPresence,
      }),
      MockProvider(IdentityService, {
        activeUserId: activeUserId.asReadonly(),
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
    failed,
    activeUserId,
    calls,
    choose(state: PresenceState): void {
      radio(state).click();
      fixture.detectChanges();
    },
    type(text: string): void {
      status.value = text;
      status.dispatchEvent(new Event('input'));
      fixture.detectChanges();
    },
    pressEnter(init: KeyboardEventInit = {}): void {
      status.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', ...init }),
      );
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

  it('warns when presence has failed, not while it loads, and keeps the controls usable', async () => {
    const view = await setup();
    expect(view.byId('presence-not-working')).toBeNull();

    view.failed.set(true);
    view.fixture.detectChanges();
    expect(view.byId('presence-not-working')).not.toBeNull();
    expect(view.radio('offline').disabled).toBe(false);
    expect(view.status.disabled).toBe(false);
  });

  it('keeps text typed while its save was on the way, and leaves Save enabled', async () => {
    const view = await setup();
    view.type('lunch');
    view.save.click();
    view.type('lunch, back at 1');
    view.settle();

    expect(view.publishedStatus()).toBe('lunch');
    expect(view.status.value).toBe('lunch, back at 1');
    expect(view.save.disabled).toBe(false);
    expect(view.byId('presence-saved')).toBeNull();
  });

  it('follows another device even while a save is on the way', async () => {
    const view = await setup();
    view.type('lunch');
    view.save.click();
    view.type('lunch, back at 1');
    view.publishedStatus.set('Back at 3');
    view.fixture.detectChanges();
    expect(view.status.value).toBe('Back at 3');

    // The save lands over it: the box shows what is published, not text nobody typed here.
    view.settle();
    expect(view.status.value).toBe('lunch');
    expect(view.save.disabled).toBe(true);
  });

  it('does not report a failed save against text typed since', async () => {
    const view = await setup();
    view.type('lunch');
    view.save.click();
    view.type('lunch, back at 1');
    view.settle('fail');

    expect(view.byId('presence-status-error')).toBeNull();
    expect(view.status.value).toBe('lunch, back at 1');
    expect(view.save.disabled).toBe(false);
    expect(view.save.textContent?.trim()).toBe('Save');
  });

  // WebKit ends the composition before this keydown, so only keyCode 229 marks it.
  it('does not save on the Enter that accepts an input-method candidate', async () => {
    const view = await setup();
    view.type('にほん');
    view.pressEnter({ keyCode: 229 });
    view.pressEnter({ isComposing: true });
    expect(view.setOwnPresence).not.toHaveBeenCalled();

    view.pressEnter();
    expect(view.setOwnPresence).toHaveBeenCalledOnce();
  });

  it('holds a save asked for during an availability change, then sends it', async () => {
    const view = await setup();
    view.choose('unavailable');
    view.type('lunch');
    view.pressEnter();
    expect(view.setOwnPresence).toHaveBeenCalledTimes(1);
    expect(view.save.getAttribute('aria-busy')).toBe('true');

    view.settle();
    expect(view.setOwnPresence).toHaveBeenLastCalledWith(
      'unavailable',
      'lunch',
    );
    view.settle();
    expect(view.byId('presence-saved')).not.toBeNull();
    expect(view.save.getAttribute('aria-busy')).toBeNull();
  });

  // A reopened form has its own queue; this one's waiting choice would overwrite a newer one.
  it('finishes the change on its way after Settings is closed, and drops what waited', async () => {
    const view = await setup();
    view.choose('unavailable');
    view.choose('offline');
    view.type('lunch');
    view.pressEnter();
    view.fixture.destroy();

    expect(view.calls[0].observed).toBe(true);
    view.calls.shift()!.complete();
    expect(view.published()).toBe('unavailable');
    expect(view.setOwnPresence).toHaveBeenCalledTimes(1);
  });

  it('drops a waiting choice and a waiting save when the active account changes', async () => {
    const view = await setup();
    view.choose('unavailable');
    view.choose('offline');
    view.type('lunch');
    view.pressEnter();
    view.activeUserId.set('@other:hs');
    view.settle();

    expect(view.setOwnPresence).toHaveBeenCalledTimes(1);
    expect(view.radio('unavailable').checked).toBe(true);
    expect(view.save.getAttribute('aria-busy')).toBeNull();
  });

  it('keeps an availability error through a status save, until the availability changes', async () => {
    const view = await setup();
    view.choose('unavailable');
    view.type('lunch');
    view.pressEnter();
    view.settle('fail');
    view.settle();
    expect(view.byId('presence-saved')).not.toBeNull();
    expect(view.byId('presence-state-error')).not.toBeNull();

    view.published.set('offline');
    view.fixture.detectChanges();
    expect(view.byId('presence-state-error')).toBeNull();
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
