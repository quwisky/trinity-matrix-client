import {
  EnvironmentInjector,
  createEnvironmentInjector,
  signal,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TrnToastService } from '@trinity/components/overlay';
import {
  ChangeNotConfirmedError,
  ChangeNotSentError,
} from '@trinity/data-access/server-admin';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { HTTPError, MatrixError } from '@trinity/util/matrix';
import { MockProvider } from 'ng-mocks';
import { Observable, Subject, of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AdminAction } from './admin-action';
import { LeftChanges, type AcceptedChange } from './left-changes';

/** The server's own no, whose text may hold IDs. */
const refusal = (errcode = 'M_UNKNOWN', status = 400) =>
  new MatrixError({ errcode, error: 'no to @deals:one.example' }, status);
const rateLimit = () => refusal('M_LIMIT_EXCEEDED', 429);
const TOO_MANY = 'Too many requests. Try again shortly.';
const UNCERTAIN = "It isn't certain whether that was done.";
const ME = '@me:one.example';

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
  const address = signal({ accountId: ME, id: 12 });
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
  const notDone = vi.fn((_result: unknown): string | null => null);
  const change = vi.fn((result: unknown): AcceptedChange => ({
    user: { displayName: String(result) },
  }));
  const reload = vi.fn((_change: AcceptedChange | null): Observable<unknown> =>
    of(null),
  );
  const leftChange = vi.fn();
  TestBed.inject(LeftChanges).made$.subscribe(leftChange);
  const withdrawn = vi.fn();
  const move = () => {
    address.set({ accountId: ME, id: 13 });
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
      notDone,
      done,
      afterLeaving,
      change,
      reload,
      fallback: "Couldn't do that.",
      uncertain: UNCERTAIN,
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
    notDone,
    done,
    afterLeaving,
    change,
    reload,
    leftChange,
    run,
  };
}

describe('AdminAction', () => {
  afterEach(() => vi.restoreAllMocks());

  it('asks, sends the answer, and is done once the request completes', () => {
    const {
      action,
      answer$,
      response$,
      request,
      done,
      reload,
      leftChange,
      run,
    } = setup();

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
    expect(reload).toHaveBeenCalledExactlyOnceWith({
      user: { displayName: 'answer' },
    });
    expect(leftChange).not.toHaveBeenCalled();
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
    const refused = refusal();

    run((error) => (error === refused ? 'The server refused.' : null));
    answer$.next('yes');
    response$.error(refused);

    expect(action.error()).toBe('The server refused.');
    expect(showToast).not.toHaveBeenCalled();
    expect(action.busy()).toBe(false);
    expect(done).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      '[trinity] Matrix request failed',
      {
        operation: 'do something',
        kind: 'http',
        httpStatus: 400,
        errcode: 'M_UNKNOWN',
      },
    );

    run();
    expect(action.error()).toBeNull();
  });

  it('uses the shared text for a failure every page words the same way', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { action, answer$, response$, run } = setup();

    run(() => null, '@deals:one.example');
    answer$.next('yes');
    response$.error(rateLimit());

    expect(action.error()).toBe(TOO_MANY);
  });

  it.each([
    ['on the page', false],
    ['in a toast once the page was left', true],
  ])('says %s why nothing was done, and claims no change', (_where, leaves) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const page = setup();
    page.notDone.mockReturnValue('Not now.');
    page.run();
    page.answer$.next('yes');
    page.answer$.complete();
    if (leaves) page.move();

    page.response$.next('answer');
    page.response$.complete();

    expect(page.action.error()).toBe(leaves ? null : 'Not now.');
    expect(page.showToast.mock.calls).toEqual(
      leaves ? [['Not now.', { variant: 'danger', duration: 0 }]] : [],
    );
    expect(page.action.busy()).toBe(false);
    for (const skipped of [page.done, page.reload, page.leftChange, warn]) {
      expect(skipped).not.toHaveBeenCalled();
    }
  });

  describe('without an answer of the server itself', () => {
    const LOST: [string, unknown][] = [
      ['a lost connection', new TypeError('Failed to fetch')],
      ['a timeout', Object.assign(new Error('x'), { name: 'TimeoutError' })],
      ['a failing server', refusal('M_UNKNOWN', 502)],
      ["a proxy's page", new HTTPError('x', 403)],
      ['a change not seen in time', new ChangeNotConfirmedError()],
    ];

    it.each(LOST)(
      'says that it is uncertain after %s, and is busy until the page read again',
      (_case, error) => {
        const warn = vi
          .spyOn(console, 'warn')
          .mockImplementation(() => undefined);
        const { action, answer$, response$, reload, done, run } = setup();
        const reread$ = new Subject<unknown>();
        reload.mockReturnValue(reread$);

        run(() => 'The server refused.');
        answer$.next('yes');
        response$.error(error);
        expect(action.error()).toBe(UNCERTAIN);
        expect(action.busy()).toBe(true);
        expect(warn).toHaveBeenCalledOnce();

        reread$.complete();
        expect(action.busy()).toBe(false);
        expect(action.error()).toBe(UNCERTAIN);
        expect(reload).toHaveBeenCalledExactlyOnceWith(null);
        expect(done).not.toHaveBeenCalled();
      },
    );

    it('says so in a toast once the page was left, and reads nothing for it', () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const context = setup();
      context.run(undefined, '@deals:one.example');
      context.answer$.next('yes');

      context.move();
      context.response$.error(LOST[0][1]);

      expect(context.showToast).toHaveBeenCalledExactlyOnceWith(
        `About @deals:one.example: ${UNCERTAIN}`,
        { variant: 'danger', duration: 0 },
      );
      expect(context.reload).not.toHaveBeenCalled();
      expect(context.leftChange).toHaveBeenCalledExactlyOnceWith({
        accountId: ME,
        id: '@deals:one.example',
        change: null,
      });
    });

    it('tells no other page when it changes nothing about its subject', () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const { action, move, response$, reload, leftChange } = setup();
      action.run({
        operation: 'do something',
        subject: '@deals:one.example',
        confirm$: () => of(true),
        request: () => response$,
        reload,
        fallback: "Couldn't do that.",
        uncertain: UNCERTAIN,
      });

      move();
      response$.error(LOST[0][1]);

      expect(leftChange).not.toHaveBeenCalled();
    });

    it('is a plain failure when the change was never sent', () => {
      const warn = vi
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      const { action, answer$, response$, reload, run } = setup();
      run();
      answer$.next('yes');

      response$.error(new ChangeNotSentError(refusal('M_UNKNOWN', 502)));

      expect(action.error()).toBe('The homeserver is unavailable. Try again.');
      expect(reload).not.toHaveBeenCalled();
      expect(warn.mock.calls[0][1]).toMatchObject({ httpStatus: 502 });
    });

    it('says what is uncertain of an action without anything to read again', () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const { action, response$ } = setup();
      action.run({
        operation: 'do something',
        subject: null,
        confirm$: () => of(true),
        request: () => response$,
        fallback: "Couldn't do that.",
        uncertain: UNCERTAIN,
      });

      response$.error(LOST[0][1]);

      expect(action.error()).toBe(UNCERTAIN);
      expect(action.busy()).toBe(false);
    });

    it('reads nothing again after a refusal', () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const { answer$, response$, reload, run } = setup();
      run();
      answer$.next('yes');

      response$.error(refusal());

      expect(reload).not.toHaveBeenCalled();
    });
  });

  it('stays busy while the page reloads what it shows', () => {
    const { action, answer$, response$, reload, run } = setup();
    const reload$ = new Subject<unknown>();
    reload.mockReturnValue(reload$);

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
      expect(context.reload).not.toHaveBeenCalled();
    });

    it('tells the page that shows the same by then what was accepted', () => {
      const context = setup();
      context.run(undefined, '@deals:one.example');
      context.answer$.next('yes');

      leave(context);
      context.response$.next('Bob');
      context.response$.complete();

      expect(context.leftChange).toHaveBeenCalledExactlyOnceWith({
        accountId: ME,
        id: '@deals:one.example',
        change: { user: { displayName: 'Bob' } },
      });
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
      context.response$.error(rateLimit());

      expect(context.showToast).toHaveBeenCalledExactlyOnceWith(
        `Couldn't do that. ${TOO_MANY}`,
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
      context.response$.error(refusal());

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
      context.response$.error(refusal());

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
      context.response$.error(refusal());

      expect(context.showToast.mock.calls[0][0]).toBe(
        "About @deals:one.example: Couldn't do that. The server refused.",
      );
      expect(warn).toHaveBeenCalledOnce();
      expect(JSON.stringify(warn.mock.calls)).not.toContain('@deals');
    });

    it('stops reloading what the page showed', () => {
      const context = setup();
      const reload$ = new Subject<unknown>();
      context.reload.mockReturnValue(reload$);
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

    address.set({ accountId: ME, id: 13 });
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
    response$.error(refusal());

    expect(action.error()).toBeNull();
    expect(action.busy()).toBe(true);
  });

  it('leaves its error behind', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { action, answer$, response$, move, run } = setup();
    run();
    answer$.next('yes');
    response$.error(refusal());
    expect(action.error()).toBe("Couldn't do that.");

    move();

    expect(action.error()).toBeNull();
  });
});
