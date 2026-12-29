import { EnvironmentInjector, createEnvironmentInjector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { Observable, Subject, of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AdminAction } from './admin-action';

/** An action whose question and request are answered by hand. */
function setup() {
  TestBed.configureTestingModule({
    providers: [provideI18nTesting(['common', 'serverAdmin'])],
  });
  const injector = createEnvironmentInjector(
    [],
    TestBed.inject(EnvironmentInjector),
  );
  const action = injector.runInContext(() => new AdminAction());
  const asked = vi.fn();
  const answer$ = new Subject<string | null>();
  const response$ = new Subject<unknown>();
  const request = vi.fn((_answer: string) => response$);
  const done = vi.fn();
  const run = (
    fallback: string | ((error: unknown) => string) = "Couldn't do that.",
  ) =>
    action.run({
      operation: 'do something',
      confirm$: new Observable<string | null>((subscriber) => {
        asked();
        return answer$.subscribe(subscriber);
      }),
      request,
      done,
      fallback,
    });
  return { action, injector, asked, answer$, response$, request, done, run };
}

describe('AdminAction', () => {
  afterEach(() => vi.restoreAllMocks());

  it('asks, sends the answer, and is done once the request completes', () => {
    const { action, answer$, response$, request, done, run } = setup();

    run();
    expect(action.busy()).toBe(true);
    expect(request).not.toHaveBeenCalled();
    answer$.next('yes');
    answer$.complete();
    expect(request).toHaveBeenCalledExactlyOnceWith('yes');
    expect(done).not.toHaveBeenCalled();

    response$.next({});
    response$.complete();
    expect(done).toHaveBeenCalledOnce();
    expect(action.busy()).toBe(false);
    expect(action.error()).toBeNull();
  });

  it.each([null, false] as const)(
    'sends nothing when the answer is %s',
    (declined) => {
      const { action, request, done } = setup();

      action.run({
        operation: 'do something',
        confirm$: of(declined),
        request,
        done,
        fallback: '',
      });

      expect(request).not.toHaveBeenCalled();
      expect(done).not.toHaveBeenCalled();
      expect(action.busy()).toBe(false);
    },
  );

  it('asks and sends once, however often it is run before it settles', () => {
    const { asked, answer$, response$, request, run } = setup();

    run();
    run();
    expect(asked).toHaveBeenCalledOnce();
    answer$.next('yes');
    answer$.complete();
    run();
    expect(asked).toHaveBeenCalledOnce();
    expect(request).toHaveBeenCalledOnce();

    response$.complete();
    run();
    expect(asked).toHaveBeenCalledTimes(2);
  });

  it('says why it failed, in the words of the action when no shared ones fit', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { action, answer$, response$, done, run } = setup();
    const refusal = new Error('https://one.example/@deals');

    run((error) => (error === refusal ? 'The server refused.' : ''));
    answer$.next('yes');
    response$.error(refusal);

    expect(action.error()).toBe('The server refused.');
    expect(action.busy()).toBe(false);
    expect(done).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      '[trinity] Matrix request failed',
      { operation: 'do something', kind: 'unexpected', errorName: 'Error' },
    );

    run();
    expect(action.error()).toBeNull();
  });

  it('uses the shared text for a failure every page words the same way', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { action, answer$, response$, run } = setup();

    run();
    answer$.next('yes');
    response$.error(Object.assign(new Error('x'), { name: 'TimeoutError' }));

    expect(action.error()).toBe('The request timed out. Try again.');
  });

  it('drops the result once its page is gone', () => {
    const { answer$, response$, injector, done, run } = setup();
    run();
    answer$.next('yes');

    injector.destroy();

    expect(response$.observed).toBe(false);
    response$.complete();
    expect(done).not.toHaveBeenCalled();
  });
});
