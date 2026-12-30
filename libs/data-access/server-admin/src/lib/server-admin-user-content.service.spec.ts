import { TestBed } from '@angular/core/testing';
import { ConnectionError } from 'matrix-js-sdk';
import { MockProvider } from 'ng-mocks';
import {
  NEVER,
  Observable,
  TimeoutError,
  firstValueFrom,
  of,
  throwError,
  toArray,
} from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { READ_TIMEOUT_MS } from './admin-request';
import { ChangeNotSentError, ServerAdminError } from './server-admin-error';
import { ServerAdminRequests } from './server-admin-requests.service';
import {
  ServerAdminUserContentService,
  type MessageRemoval,
} from './server-admin-user-content.service';

const ME = '@me:hs';
const DEALS = '@deals/x?:hs';
const DEALS_PATH = '%40deals%2Fx%3F%3Ahs';
const MEDIA_PATH = `/v1/users/${DEALS_PATH}/media`;

function setup(read: unknown = {}, sent: unknown = {}) {
  const get = vi.fn((..._request: unknown[]): Observable<unknown> => of(read));
  const send = vi.fn((..._request: unknown[]): Observable<unknown> => of(sent));
  TestBed.configureTestingModule({
    providers: [MockProvider(ServerAdminRequests, { get, send } as never)],
  });
  return {
    content: TestBed.inject(ServerAdminUserContentService),
    get,
    send,
  };
}

const failing = (error: unknown) => throwError(() => error);
const deleted = (count: number) =>
  of({ deleted_media: Array(count).fill('a'), total: count });

describe('ServerAdminUserContentService', () => {
  describe('starting to remove messages', () => {
    afterEach(() => void vi.useRealTimers());

    it('names every room, also those the user has left', async () => {
      const { content, get, send } = setup(
        { memberships: { '!a:hs': 'join', '!b:hs': 'leave' } },
        { redact_id: 'r1' },
      );

      expect(await firstValueFrom(content.startMessageRemoval(ME, DEALS))).toBe(
        'r1',
      );
      expect(get).toHaveBeenCalledExactlyOnceWith(
        ME,
        `/v1/users/${DEALS_PATH}/memberships`,
      );
      expect(send).toHaveBeenCalledExactlyOnceWith(
        ME,
        'POST',
        `/v1/user/${DEALS_PATH}/redact`,
        { rooms: ['!a:hs', '!b:hs'], limit: 10_000 },
      );
    });

    it('sends nothing without a room, because the server would only pretend', async () => {
      const { content, send } = setup({ memberships: {} });

      expect(
        await firstValueFrom(content.startMessageRemoval(ME, DEALS)),
      ).toBeNull();
      expect(send).not.toHaveBeenCalled();
    });

    it('says nothing was sent when the rooms could not be read', async () => {
      const cause = new ConnectionError('fetch failed');
      const { content, get, send } = setup();
      get.mockReturnValue(failing(cause));

      const error: unknown = await firstValueFrom(
        content.startMessageRemoval(ME, DEALS),
      ).catch((error: unknown) => error);

      expect(error).toBeInstanceOf(ChangeNotSentError);
      expect((error as ChangeNotSentError).cause).toBe(cause);
      expect(send).not.toHaveBeenCalled();
    });

    it.each([
      {},
      { memberships: null },
      { memberships: 'no' },
      { memberships: ['!a:hs'] },
    ])('does not take %o as the rooms of a user', async (answer) => {
      const { content, send } = setup(answer);

      await expect(
        firstValueFrom(content.startMessageRemoval(ME, DEALS)),
      ).rejects.toBeInstanceOf(ChangeNotSentError);
      expect(send).not.toHaveBeenCalled();
    });

    it('does not take an answer without an ID as a start, nor as a refusal', async () => {
      const { content } = setup({ memberships: { '!a:hs': 'join' } });

      const answer = firstValueFrom(content.startMessageRemoval(ME, DEALS));

      await expect(answer).rejects.toThrow('no ID');
      await expect(answer).rejects.not.toBeInstanceOf(ServerAdminError);
      await expect(answer).rejects.not.toBeInstanceOf(ChangeNotSentError);
    });

    it('gives up on a start the server never answers, without sending it again', () => {
      vi.useFakeTimers();
      const { content, send } = setup({ memberships: { '!a:hs': 'join' } });
      send.mockReturnValue(NEVER);
      const failed = vi.fn();
      content.startMessageRemoval(ME, DEALS).subscribe({ error: failed });

      vi.advanceTimersByTime(READ_TIMEOUT_MS - 1);
      expect(failed).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);

      expect(failed).toHaveBeenCalledExactlyOnceWith(expect.any(TimeoutError));
      expect(send).toHaveBeenCalledOnce();
    });
  });

  describe('finding the latest removal', () => {
    const ended = (timestamp_ms: number, failed_redactions = {}) => ({
      id: `t${timestamp_ms}`,
      status: 'complete',
      timestamp_ms,
      result: { failed_redactions },
    });
    const find = async (tasks: readonly unknown[]) => {
      const { content, get } = setup({ scheduled_tasks: tasks });
      const removal = await firstValueFrom(
        content.latestMessageRemoval(ME, DEALS),
      );
      return { removal, get };
    };

    it.each(['scheduled', 'active'])(
      'prefers a %s one to one that ended',
      async (status) => {
        const { removal, get } = await find([
          ended(9_000),
          { id: 'now', status, timestamp_ms: 2_000 },
        ]);

        expect(removal).toEqual({ kind: 'running', id: 'now' });
        expect(get).toHaveBeenCalledExactlyOnceWith(ME, '/v1/scheduled_tasks', {
          resource_id: DEALS,
          action_name: 'redact_all_events',
        });
      },
    );

    it('answers when and how the last one ended, whatever the order', async () => {
      const { removal } = await find([
        ended(1_000),
        ended(3_000, { $a: 'why', $b: 'why' }),
        ended(2_000),
      ]);

      expect(removal).toEqual({
        kind: 'ended',
        endedAt: 3_000,
        result: { kind: 'done', notRemoved: 2 },
      });
    });

    it.each(['failed', 'cancelled'])('knows a %s one', async (status) => {
      const { removal } = await find([
        { id: 'old', status, timestamp_ms: 1_000, result: null },
      ]);

      expect(removal).toEqual({
        kind: 'ended',
        endedAt: 1_000,
        result: { kind: 'failed' },
      });
    });

    it.each([
      ['an empty list', []],
      ['one without a time', [{ id: 'old', status: 'complete' }]],
      ['one in a state it does not know', [{ ...ended(1_000), status: 'new' }]],
      ['a running one without an ID', [{ status: 'active' }]],
    ])('finds nothing in %s', async (_case, tasks) => {
      expect((await find(tasks)).removal).toBeNull();
    });
  });

  describe('following a removal', () => {
    beforeEach(() => void vi.useFakeTimers());
    afterEach(() => void vi.useRealTimers());

    async function follow(answer: Observable<unknown>) {
      const { content, get } = setup();
      get.mockReturnValue(answer);
      const seen = firstValueFrom(
        content.followMessageRemoval(ME, 'r/1').pipe(toArray()),
      );
      await vi.advanceTimersByTimeAsync(2000);
      expect(get).toHaveBeenCalledExactlyOnceWith(
        ME,
        '/v1/user/redact_status/r%2F1',
      );
      return seen;
    }

    const RUNNING: MessageRemoval = { kind: 'running' };

    it.each([
      [{ status: 'complete', failed_redactions: { $a: 'x', $b: 'y' } }, 2],
      [{ status: 'complete' }, 0],
    ])('counts what %o left', async (answer, notRemoved) => {
      expect(await follow(of(answer))).toEqual([
        RUNNING,
        { kind: 'done', notRemoved },
      ]);
    });

    it.each(['failed', 'cancelled'])('ends on a %s removal', async (status) => {
      expect(await follow(of({ status }))).toEqual([
        RUNNING,
        { kind: 'failed' },
      ]);
    });

    it('keeps following an active removal until it is complete', async () => {
      const { content, get } = setup();
      get
        .mockReturnValueOnce(of({ status: 'active' }))
        .mockReturnValueOnce(of({ status: 'complete' }));
      const seen = firstValueFrom(
        content.followMessageRemoval(ME, 'r1').pipe(toArray()),
      );

      await vi.advanceTimersByTimeAsync(4000);

      expect(await seen).toEqual([RUNNING, { kind: 'done', notRemoved: 0 }]);
      expect(get).toHaveBeenCalledTimes(2);
    });

    it('ends on a removal the server no longer knows', async () => {
      expect(await follow(failing(new ServerAdminError('not-found')))).toEqual([
        RUNNING,
        { kind: 'unknown' },
      ]);
    });
  });

  it('counts the files of a user', async () => {
    const { content, get } = setup({ media: [{}], total: 131 });

    expect(await firstValueFrom(content.fileCount(ME, DEALS))).toBe(131);
    expect(get).toHaveBeenCalledExactlyOnceWith(ME, MEDIA_PATH, { limit: 1 });
  });

  it.each([{}, { total: '3' }])(
    'does not take %o as a number of files',
    async (answer) => {
      const { content } = setup(answer);

      await expect(
        firstValueFrom(content.fileCount(ME, DEALS)),
      ).rejects.toEqual(new ServerAdminError('unsupported'));
    },
  );

  describe('deleting files', () => {
    it('deletes until the server deletes nothing more', async () => {
      const { content, send } = setup({ total: 0 });
      send
        .mockReturnValueOnce(deleted(100))
        .mockReturnValueOnce(deleted(31))
        .mockReturnValueOnce(deleted(0));

      expect(await firstValueFrom(content.deleteFiles(ME, DEALS))).toBe(0);
      expect(send.mock.calls).toEqual(
        Array(3).fill([ME, 'DELETE', MEDIA_PATH]),
      );
    });

    it('never loops over files the server cannot delete', async () => {
      const { content, send } = setup({ total: 3 });
      send.mockReturnValue(deleted(0));

      expect(await firstValueFrom(content.deleteFiles(ME, DEALS))).toBe(3);
      expect(send).toHaveBeenCalledOnce();
    });

    it('fails as a whole and sends no more once a batch fails', async () => {
      const error = new ConnectionError('fetch failed');
      const { content, get, send } = setup({ total: 0 });
      send
        .mockReturnValueOnce(deleted(100))
        .mockReturnValueOnce(failing(error));

      await expect(firstValueFrom(content.deleteFiles(ME, DEALS))).rejects.toBe(
        error,
      );
      expect(send).toHaveBeenCalledTimes(2);
      expect(get).not.toHaveBeenCalled();
    });

    it('says the server cannot delete files when the first batch does', async () => {
      const error = new ServerAdminError('unsupported');
      const { content, send } = setup();
      send.mockReturnValue(failing(error));

      await expect(firstValueFrom(content.deleteFiles(ME, DEALS))).rejects.toBe(
        error,
      );
    });

    it.each(['unsupported', 'not-found', 'not-signed-in'] as const)(
      'does not say nothing happened when a later batch fails as %s',
      async (failure) => {
        const cause = new ServerAdminError(failure);
        const { content, send } = setup({ total: 0 });
        send
          .mockReturnValueOnce(deleted(100))
          .mockReturnValueOnce(failing(cause));

        const error: unknown = await firstValueFrom(
          content.deleteFiles(ME, DEALS),
        ).catch((error: unknown) => error);

        expect(error).not.toBeInstanceOf(ServerAdminError);
        expect((error as Error).cause).toBe(cause);
      },
    );

    it.each([100, 0])(
      'does not call deleting unsupported when only the count is, after %i files',
      async (count) => {
        const { content, send } = setup({});
        send.mockReturnValueOnce(deleted(count)).mockReturnValue(deleted(0));

        const error: unknown = await firstValueFrom(
          content.deleteFiles(ME, DEALS),
        ).catch((error: unknown) => error);

        expect(error).not.toBeInstanceOf(ServerAdminError);
        expect((error as Error).cause).toEqual(
          new ServerAdminError('unsupported'),
        );
      },
    );
  });

  it.each<
    [string, (content: ServerAdminUserContentService) => Observable<unknown>]
  >([
    ['removing messages', (content) => content.startMessageRemoval(ME, ME)],
    ['deleting files', (content) => content.deleteFiles(ME, ME)],
  ])("refuses %s for the admin's own account", async (_case, command) => {
    const { content, get, send } = setup();

    await expect(firstValueFrom(command(content))).rejects.toEqual(
      new ServerAdminError('own-account'),
    );
    expect(get).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });
});
