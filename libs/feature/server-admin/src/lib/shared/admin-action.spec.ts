import {
  EnvironmentInjector,
  createEnvironmentInjector,
  signal,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TrnToastService } from '@trinity/components/overlay';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { MockProvider } from 'ng-mocks';
import { Observable, Subject, of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AdminAction } from './admin-action';

/** An action whose question and request are answered by hand. */
function setup() {
  const showToast = vi.fn();
  TestBed.configureTestingModule({
    providers: [
      provideI18nTesting(['common', 'serverAdmin']),
      MockProvider(TrnToastService, { show: showToast }),
    ],
  });
  const injector = createEnvironmentInjector(
    [],
    TestBed.inject(EnvironmentInjector),
  );
  const address = signal('12');
  const action = injector.runInContext(() => new AdminAction(address));
  TestBed.tick();
  const asked = vi.fn();
  const answer$ = new Subject<string | null>();
  const response$ = new Subject<unknown>();
  const request = vi.fn((_answer: string) => response$);
  const done = vi.fn(
    (_result: unknown): Observable<unknown> | void => undefined,
  );
  const afterLeaving = vi.fn((_result: unknown): string | null => null);
  const withdrawn = vi.fn();
  const move = () => {
    address.set('13');
    TestBed.tick();
  };
  const run = (
    reason?: (error: unknown) => string | null,
    subject: string | null = null,
  ) =>
    action.run({
      operation: 'do something',
      subject,
      confirm$: (left$) =>
        new Observable<string | null>((subscriber) => {
          asked();
          left$.subscribe(withdrawn);
          return answer$.subscribe(subscriber);
        }),
      request,
      done,
      afterLeaving,
      fallback: "Couldn't do that.",
      reason,
    });
  return {
    action,
    showToast,
    injector,
    address,
    move,
    asked,
    withdrawn,
    answer$,
    response$,
    request,
    done,
    afterLeaving,
    run,
  };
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

    response$.next('answer');
    response$.complete();
    expect(done).toHaveBeenCalledExactlyOnceWith('answer');
    expect(action.busy()).toBe(false);
    expect(action.error()).toBeNull();
  });

  it.each([null, false] as const)(
    'sends nothing when the answer is %s',
    (declined) => {
      const { action, request, done } = setup();

      action.run({
        operation: 'do something',
        subject: null,
        confirm$: () => of(declined),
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

  it('says why it failed, in the words of the action when it has some', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { action, showToast, answer$, response$, done, run } = setup();
    const refusal = new Error('https://one.example/@deals');

    run((error) => (error === refusal ? 'The server refused.' : null));
    answer$.next('yes');
    response$.error(refusal);

    expect(action.error()).toBe('The server refused.');
    expect(showToast).not.toHaveBeenCalled();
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

    run(() => null, '@deals:one.example');
    answer$.next('yes');
    response$.error(Object.assign(new Error('x'), { name: 'TimeoutError' }));

    expect(action.error()).toBe('The request timed out. Try again.');
  });

  it('stays busy while the page reloads what it shows', () => {
    const { action, answer$, response$, done, run } = setup();
    const reload$ = new Subject<unknown>();
    done.mockReturnValue(reload$);

    run();
    answer$.next('yes');
    answer$.complete();
    response$.complete();
    expect(action.busy()).toBe(true);

    reload$.complete();
    expect(action.busy()).toBe(false);
  });

  describe.each([
    ['its page has moved on', (s: ReturnType<typeof setup>) => s.move()],
    ['its page is gone', (s: ReturnType<typeof setup>) => s.injector.destroy()],
  ])('once %s', (_case, leave) => {
    it('withdraws the question and ignores an answer to it', () => {
      const context = setup();
      context.run();

      leave(context);
      expect(context.withdrawn).toHaveBeenCalledOnce();
      context.answer$.next('yes');

      expect(context.request).not.toHaveBeenCalled();
    });

    it('lets the request finish, but shows nothing of it', () => {
      const context = setup();
      context.run();
      context.answer$.next('yes');

      leave(context);
      expect(context.response$.observed).toBe(true);
      context.response$.complete();

      expect(context.done).not.toHaveBeenCalled();
      expect(context.showToast).not.toHaveBeenCalled();
    });

    it('says what the action has to say of the answer', () => {
      const context = setup();
      context.afterLeaving.mockReturnValue('That may have been done.');
      context.run(undefined, '@deals:one.example');
      context.answer$.next('yes');

      leave(context);
      context.response$.next('answer');
      context.response$.complete();

      expect(context.afterLeaving).toHaveBeenCalledExactlyOnceWith('answer');
      expect(context.showToast).toHaveBeenCalledExactlyOnceWith(
        'About @deals:one.example: That may have been done.',
        { variant: 'danger', duration: 0 },
      );
    });

    it('says in a toast that stays what failed, and why', () => {
      const warn = vi
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      const context = setup();
      context.run();
      context.answer$.next('yes');

      leave(context);
      context.response$.error(
        Object.assign(new Error('x'), { name: 'TimeoutError' }),
      );

      expect(context.showToast).toHaveBeenCalledExactlyOnceWith(
        "Couldn't do that. The request timed out. Try again.",
        { variant: 'danger', duration: 0 },
      );
      expect(warn).toHaveBeenCalledOnce();
    });

    it("puts what failed before the action's own reason", () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const context = setup();
      context.run(() => 'The server refused.');
      context.answer$.next('yes');

      leave(context);
      context.response$.error(new Error('x'));

      expect(context.showToast.mock.calls[0][0]).toBe(
        "Couldn't do that. The server refused.",
      );
    });

    it('says once what failed when there is no more to say', () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const context = setup();
      context.run();
      context.answer$.next('yes');

      leave(context);
      context.response$.error(new Error('x'));

      expect(context.showToast.mock.calls[0][0]).toBe("Couldn't do that.");
    });

    it('says whom it failed for, in the toast alone', () => {
      const warn = vi
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      const context = setup();
      context.run(() => 'The server refused.', '@deals:one.example');
      context.answer$.next('yes');

      leave(context);
      context.response$.error(new Error('x'));

      expect(context.showToast.mock.calls[0][0]).toBe(
        "About @deals:one.example: Couldn't do that. The server refused.",
      );
      expect(warn).toHaveBeenCalledOnce();
      expect(JSON.stringify(warn.mock.calls)).not.toContain('@deals');
    });

    it('stops reloading what the page showed', () => {
      const context = setup();
      const reload$ = new Subject<unknown>();
      context.done.mockReturnValue(reload$);
      context.run();
      context.answer$.next('yes');
      context.response$.complete();
      expect(reload$.observed).toBe(true);

      leave(context);

      expect(reload$.observed).toBe(false);
    });
  });

  it('ignores an answer given before the page has caught up with its address', () => {
    const { address, answer$, request, run } = setup();
    run();

    address.set('13');
    answer$.next('yes');

    expect(request).not.toHaveBeenCalled();
  });

  it('starts afresh where the page moved to, whatever becomes of the old run', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { action, answer$, response$, asked, move, run } = setup();
    run();
    answer$.next('yes');

    move();
    expect(action.busy()).toBe(false);
    run();
    expect(asked).toHaveBeenCalledTimes(2);
    response$.error(new Error('x'));

    expect(action.error()).toBeNull();
    expect(action.busy()).toBe(true);
  });

  it('leaves its error behind', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { action, answer$, response$, move, run } = setup();
    run();
    answer$.next('yes');
    response$.error(new Error('x'));
    expect(action.error()).toBe("Couldn't do that.");

    move();

    expect(action.error()).toBeNull();
  });
});
