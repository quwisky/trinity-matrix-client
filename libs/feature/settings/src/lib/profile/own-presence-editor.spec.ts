import {
  EnvironmentInjector,
  createEnvironmentInjector,
  signal,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TrnToastService } from '@trinity/components/overlay';
import {
  IdentityPresenceService,
  IdentityService,
} from '@trinity/data-access/identity';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { type PresenceState } from '@trinity/util/matrix';
import { MockProvider } from 'ng-mocks';
import { type Observable, Subject } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { OwnPresenceEditor } from './own-presence-editor';

/**
 * Creates the editor over a presence service that publishes as the real one does: each
 * call stays open until the test settles it, and success updates the published values.
 */
function setup(over: { presence?: PresenceState; status?: string } = {}) {
  const published = signal<PresenceState>(over.presence ?? 'online');
  const publishedStatus = signal(over.status ?? '');
  const activeUserId = signal('@alex:hs');
  const calls: Subject<void>[] = [];
  const loadOwnPresence = vi.fn();
  const showToast = vi.fn();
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
  TestBed.configureTestingModule({
    providers: [
      provideI18nTesting(['common', 'settings']),
      MockProvider(IdentityPresenceService, {
        myPresence: published.asReadonly(),
        myStatusMessage: publishedStatus.asReadonly(),
        loadOwnPresence,
        setOwnPresence,
      }),
      MockProvider(IdentityService, {
        activeUserId: activeUserId.asReadonly(),
      }),
      MockProvider(TrnToastService, { show: showToast }),
    ],
  });
  const page = createEnvironmentInjector(
    [OwnPresenceEditor],
    TestBed.inject(EnvironmentInjector),
  );
  return {
    editor: page.get(OwnPresenceEditor),
    closePage: () => page.destroy(),
    loadOwnPresence,
    setOwnPresence,
    showToast,
    published,
    publishedStatus,
    activeUserId,
    /** Settles the oldest open publish. */
    settle(outcome: 'ok' | 'fail' = 'ok'): void {
      const call = calls.shift()!;
      if (outcome === 'ok') {
        call.complete();
      } else {
        call.error(new Error('rate limited'));
      }
    },
  };
}

/** Everything a status result has reported so far, in order. */
function eventsOf(result: Observable<void>): string[] {
  const events: string[] = [];
  result.subscribe({
    next: () => events.push('saved'),
    error: () => events.push('failed'),
    complete: () => events.push('completed'),
  });
  return events;
}

describe('OwnPresenceEditor', () => {
  it('loads the own presence', () => {
    const { loadOwnPresence } = setup();
    expect(loadOwnPresence).toHaveBeenCalledOnce();
  });

  it('publishes a chosen availability with the published status', () => {
    const { editor, setOwnPresence } = setup({ status: 'Lunch' });
    editor.choose('unavailable');

    expect(setOwnPresence).toHaveBeenCalledExactlyOnceWith(
      'unavailable',
      'Lunch',
    );
  });

  it('shows the choice at once, and the published one again after a failure', () => {
    const { editor, settle, showToast } = setup();
    editor.choose('unavailable');
    expect(editor.selectedState()).toBe('unavailable');
    expect(editor.publishedState()).toBe('online');

    settle('fail');
    expect(editor.selectedState()).toBe('online');
    expect(showToast).toHaveBeenCalledExactlyOnceWith(
      "Couldn't switch to Away, so your availability hasn't changed. Try again.",
      { variant: 'danger' },
    );
  });

  it('does not report a failure when the availability did get published', () => {
    const { editor, published, settle, showToast } = setup();
    editor.choose('unavailable');
    published.set('unavailable');
    settle('fail');

    expect(editor.selectedState()).toBe('unavailable');
    expect(showToast).not.toHaveBeenCalled();
  });

  it('publishes the latest choice after the one in flight, and ends on it', () => {
    const { editor, setOwnPresence, settle, showToast } = setup();
    editor.choose('unavailable');
    editor.choose('offline');
    expect(setOwnPresence).toHaveBeenCalledTimes(1);
    expect(editor.selectedState()).toBe('offline');

    settle('fail');
    expect(setOwnPresence).toHaveBeenLastCalledWith('offline', '');
    expect(showToast).not.toHaveBeenCalled();

    settle();
    expect(setOwnPresence).toHaveBeenCalledTimes(2);
    expect(editor.publishedState()).toBe('offline');
    expect(editor.selectedState()).toBe('offline');
  });

  it('publishes nothing more when the choice returns to the published one', () => {
    const { editor, setOwnPresence, settle, showToast } = setup();
    editor.choose('unavailable');
    editor.choose('online');
    settle('fail');

    expect(setOwnPresence).toHaveBeenCalledTimes(1);
    expect(editor.selectedState()).toBe('online');
    expect(showToast).not.toHaveBeenCalled();
  });

  it('saves a status with the published availability', () => {
    const { editor, setOwnPresence, settle } = setup();
    const events = eventsOf(editor.saveStatus('Back at 3'));
    expect(setOwnPresence).toHaveBeenCalledExactlyOnceWith(
      'online',
      'Back at 3',
    );
    expect(events).toEqual([]);

    settle();
    expect(events).toEqual(['saved', 'completed']);
    expect(editor.publishedStatus()).toBe('Back at 3');
  });

  it('saves without a subscriber, and tells a late one the outcome', () => {
    const { editor, setOwnPresence, settle } = setup();
    const saved = editor.saveStatus('Lunch');
    expect(setOwnPresence).toHaveBeenCalledOnce();
    settle();
    expect(eventsOf(saved)).toEqual(['saved', 'completed']);

    const failed = editor.saveStatus('Back at 3');
    settle('fail');
    expect(eventsOf(failed)).toEqual(['failed']);
  });

  it('counts the published status as saved without a request', () => {
    const { editor, setOwnPresence } = setup({ status: 'Lunch' });

    expect(eventsOf(editor.saveStatus(' Lunch '))).toEqual([
      'saved',
      'completed',
    ]);
    expect(setOwnPresence).not.toHaveBeenCalled();
  });

  it('sends a status after the availability in flight, with the new availability', () => {
    const { editor, setOwnPresence, settle } = setup();
    editor.choose('unavailable');
    const events = eventsOf(editor.saveStatus('Back at 3'));
    expect(setOwnPresence).toHaveBeenCalledTimes(1);

    settle();
    expect(setOwnPresence).toHaveBeenLastCalledWith('unavailable', 'Back at 3');

    settle();
    expect(events).toEqual(['saved', 'completed']);
    expect(editor.publishedState()).toBe('unavailable');
    expect(editor.publishedStatus()).toBe('Back at 3');
  });

  it('sends a waiting availability before a waiting status', () => {
    const { editor, setOwnPresence, settle } = setup();
    editor.saveStatus('Lunch');
    editor.saveStatus('Back at 3');
    editor.choose('offline');

    settle();
    expect(setOwnPresence).toHaveBeenLastCalledWith('offline', 'Lunch');
    settle();
    expect(setOwnPresence).toHaveBeenLastCalledWith('offline', 'Back at 3');
  });

  it('lets a newer status replace a waiting one', () => {
    const { editor, setOwnPresence, settle } = setup();
    editor.choose('unavailable');
    const older = eventsOf(editor.saveStatus('Lunch'));
    const newer = eventsOf(editor.saveStatus('Back at 3'));
    expect(older).toEqual(['completed']);

    settle();
    settle();
    expect(setOwnPresence.mock.calls).toEqual([
      ['unavailable', ''],
      ['unavailable', 'Back at 3'],
    ]);
    expect(newer).toEqual(['saved', 'completed']);
  });

  it('shows the status being saved until it fails', () => {
    const { editor, settle } = setup({ status: 'Lunch' });
    const events = eventsOf(editor.saveStatus('Back at 3'));
    expect(editor.selectedStatus()).toBe('Back at 3');
    expect(editor.publishedStatus()).toBe('Lunch');

    settle('fail');
    expect(editor.selectedStatus()).toBe('Lunch');
    expect(events).toEqual(['failed']);
  });

  // A reopened page has its own queue; what waited here would overwrite a newer choice.
  it('finishes the write on its way after the page closes, and fails what waited', () => {
    const { closePage, editor, published, setOwnPresence, settle, showToast } =
      setup();
    editor.choose('unavailable');
    editor.choose('offline');
    const events = eventsOf(editor.saveStatus('Back at 3'));
    closePage();

    settle();
    expect(published()).toBe('unavailable');
    expect(setOwnPresence).toHaveBeenCalledTimes(1);
    expect(events).toEqual(['failed']);
    expect(showToast).toHaveBeenCalledExactlyOnceWith(
      "Couldn't switch to Offline, so your availability hasn't changed. Try again.",
      { variant: 'danger' },
    );
  });

  it('says nothing after the page closes about a waiting choice that is already published', () => {
    const { closePage, editor, settle, showToast } = setup();
    editor.saveStatus('Back at 3');
    editor.choose('unavailable');
    editor.choose('online');
    closePage();
    settle();

    expect(showToast).not.toHaveBeenCalled();
  });

  it('says nothing after the page closes about a waiting choice of the previous account', () => {
    const { activeUserId, closePage, editor, settle, showToast } = setup();
    editor.saveStatus('Back at 3');
    editor.choose('offline');
    closePage();
    activeUserId.set('@other:hs');
    settle();

    expect(showToast).not.toHaveBeenCalled();
  });

  it('still reports a failed availability after the page closes', () => {
    const { closePage, editor, settle, showToast } = setup();
    editor.choose('unavailable');
    closePage();
    settle('fail');

    expect(showToast).toHaveBeenCalledOnce();
  });

  it('drops what waited when the active account changes', () => {
    const { activeUserId, editor, setOwnPresence, settle, showToast } = setup();
    editor.choose('unavailable');
    editor.choose('offline');
    const events = eventsOf(editor.saveStatus('Back at 3'));
    activeUserId.set('@other:hs');
    expect(editor.selectedState()).toBe('online');
    expect(editor.selectedStatus()).toBe('');

    settle('fail');
    expect(setOwnPresence).toHaveBeenCalledTimes(1);
    expect(showToast).not.toHaveBeenCalled();
    expect(events).toEqual(['completed']);
  });

  it('keeps a failure for the previous account to itself', () => {
    const { activeUserId, editor, settle, showToast } = setup();
    editor.choose('unavailable');
    activeUserId.set('@other:hs');
    settle('fail');
    expect(showToast).not.toHaveBeenCalled();

    const events = eventsOf(editor.saveStatus('Back at 3'));
    activeUserId.set('@alex:hs');
    settle('fail');
    expect(events).toEqual(['completed']);
  });

  it('follows a choice and status made on another device', () => {
    const { editor, published, publishedStatus } = setup();
    published.set('unavailable');
    publishedStatus.set('Back at 3');

    expect(editor.selectedState()).toBe('unavailable');
    expect(editor.selectedStatus()).toBe('Back at 3');
  });
});
