import { signal } from '@angular/core';
import type {
  MediaPipeline,
  StagedMediaReference,
} from '@trinity/data-access/media';
import { firstValueFrom, of, throwError, type Observable } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import type { ConversationMessageAdapter } from './conversation-messages';
import { createConversationThreadChildren } from './conversation-thread-children';
import type { MessageView } from './message-presentation';
import type { ThreadsService } from './threads.service';

const KEY = { accountId: '@alice:example.org', roomId: '!room:example.org' };

function setup(presented: readonly Partial<MessageView>[] = []) {
  const focused = signal(true);
  const projection = {
    summaries: signal({}).asReadonly(),
    threadList: signal([]).asReadonly(),
    threadMessages: signal(presented as readonly MessageView[]),
    loadingOlderThread: signal(true),
    canPaginateThread: signal(true),
    oldestThreadEventId: signal<string | null>('$oldest'),
    threadRootState: signal('loading'),
    attachThreadRoot: vi.fn(),
    closeThread: vi.fn(),
    loadThreadRoot: vi.fn(() => of(true)),
    paginateOpenThread: vi.fn(() => of(void 0)),
    sendToThread: vi.fn(() => of(void 0)),
    editInThread: vi.fn(() => of(void 0)),
    replyInThread: vi.fn(() => of(void 0)),
  };
  const applied = (operation: string) => () =>
    of({ kind: 'applied' as const, operation });
  const messages = {
    toggleReaction: vi.fn(applied('reaction')),
    redact: vi.fn(applied('redaction')),
    retry: vi.fn(applied('retry')),
    cancel: vi.fn(applied('cancel')),
  };
  const transfer = vi.fn(() => of({ kind: 'accepted' }));
  const children = createConversationThreadChildren({
    key: KEY,
    isFocused: focused,
    projection: projection as unknown as ThreadsService,
    messages: messages as unknown as ConversationMessageAdapter,
    media: { transfer } as unknown as Pick<MediaPipeline, 'transfer'>,
  });
  return { ...children, focused, projection, messages, transfer };
}

const own = { id: '$own', isOwn: true, kind: 'text' } as const;
const theirs = { id: '$theirs', isOwn: false, kind: 'text' } as const;
const unavailable = {
  kind: 'rejected',
  failure: 'conversation-unavailable',
  retryable: false,
};

describe('conversation thread children', () => {
  it('opens a thread only for a root of the focused Conversation', () => {
    const { threads, focused, projection } = setup();

    expect(threads.forRoot('')).toBeNull();
    focused.set(false);
    expect(threads.forRoot('$root')).toBeNull();

    expect(projection.attachThreadRoot).not.toHaveBeenCalled();
  });

  it('loads a root only while the Conversation is focused', async () => {
    const { threads, focused, projection } = setup();

    expect(await firstValueFrom(threads.loadRoot('$root'))).toBe(true);
    focused.set(false);
    expect(await firstValueFrom(threads.loadRoot('$root'))).toBe(false);

    expect(projection.loadThreadRoot).toHaveBeenCalledExactlyOnceWith('$root');
  });

  it('keeps one child per root and closes it when another root opens', () => {
    const { threads, projection } = setup();
    const first = threads.forRoot('$one');

    expect(threads.forRoot('$one')).toBe(first);
    expect(projection.attachThreadRoot).toHaveBeenCalledTimes(1);

    const second = threads.forRoot('$two');
    expect(second).not.toBe(first);
    expect(projection.closeThread).toHaveBeenCalledTimes(1);

    // The replaced child no longer owns the open thread, so it cannot close its successor.
    first?.release();
    expect(projection.closeThread).toHaveBeenCalledTimes(1);
    expect(second?.canLoadOlder()).toBe(true);
  });

  it('shows the open thread', () => {
    const { threads } = setup([own]);
    const thread = threads.forRoot('$root');

    expect(thread?.messages()).toEqual([own]);
    expect(thread?.loadingOlder()).toBe(true);
    expect(thread?.canLoadOlder()).toBe(true);
    expect(thread?.oldestEventId()).toBe('$oldest');
    expect(thread?.rootState()).toBe('loading');
  });

  it('shows nothing of a thread that was released, and closes it once', () => {
    const { threads, release, projection } = setup([own]);
    const thread = threads.forRoot('$root');

    release();
    release();

    expect(projection.closeThread).toHaveBeenCalledTimes(1);
    expect(thread?.messages()).toEqual([]);
    expect(thread?.loadingOlder()).toBe(false);
    expect(thread?.canLoadOlder()).toBe(false);
    expect(thread?.oldestEventId()).toBeNull();
    expect(thread?.rootState()).toBe('ready');
  });

  it('rejects every command of a thread whose Conversation lost focus', async () => {
    const { threads, focused, projection, messages, transfer } = setup([own]);
    const thread = threads.forRoot('$root')!;
    focused.set(false);

    const commands: Observable<unknown>[] = [
      thread.loadOlder(),
      thread.send('hi'),
      thread.edit('$own', 'hi'),
      thread.reply('$own', 'hi'),
      thread.toggleReaction('$own', '👍'),
      thread.redact('$own'),
      thread.retry('$own'),
      thread.cancel('$own'),
      thread.media.send({} as StagedMediaReference, ''),
    ];
    for (const command of commands) {
      expect(await firstValueFrom(command)).toMatchObject(unavailable);
    }

    expect(projection.sendToThread).not.toHaveBeenCalled();
    expect(messages.redact).not.toHaveBeenCalled();
    expect(transfer).not.toHaveBeenCalled();
  });

  it('sends text with its mentions, and nothing for a blank body', async () => {
    const { threads, projection } = setup();
    const thread = threads.forRoot('$root')!;
    const mention = { userId: '@bob:example.org', display: '@Bob' };

    expect(await firstValueFrom(thread.send('  \n'))).toMatchObject({
      kind: 'rejected',
      operation: 'send',
      failure: 'invalid-content',
    });
    expect(projection.sendToThread).not.toHaveBeenCalled();

    expect(await firstValueFrom(thread.send('hi', [mention]))).toEqual({
      kind: 'applied',
      operation: 'send',
    });
    expect(projection.sendToThread).toHaveBeenCalledWith('hi', [mention]);
  });

  it('reports a request the server refused as retryable', async () => {
    const { threads, projection } = setup();
    projection.sendToThread.mockReturnValueOnce(
      throwError(() => new Error('M_LIMIT_EXCEEDED')),
    );

    expect(await firstValueFrom(threads.forRoot('$root')!.send('hi'))).toEqual({
      kind: 'rejected',
      operation: 'send',
      failure: 'request-rejected',
      retryable: true,
    });
  });

  it('pages older replies of the open thread', async () => {
    const { threads, projection } = setup();

    expect(await firstValueFrom(threads.forRoot('$root')!.loadOlder())).toEqual(
      { kind: 'applied', operation: 'paginate' },
    );
    expect(projection.paginateOpenThread).toHaveBeenCalledOnce();
  });

  it('edits only an editable message that the thread shows', async () => {
    const { threads, projection } = setup([own, theirs]);
    const thread = threads.forRoot('$root')!;

    expect(await firstValueFrom(thread.edit('$own', ' '))).toMatchObject({
      failure: 'invalid-content',
    });
    for (const id of ['$theirs', '$gone']) {
      expect(await firstValueFrom(thread.edit(id, 'new'))).toMatchObject({
        operation: 'edit',
        failure: 'message-unavailable',
      });
    }
    expect(projection.editInThread).not.toHaveBeenCalled();

    expect(await firstValueFrom(thread.edit('$own', 'new'))).toEqual({
      kind: 'applied',
      operation: 'edit',
    });
    expect(projection.editInThread).toHaveBeenCalledWith('$own', 'new', []);
  });

  it('replies only to a message that the thread shows', async () => {
    const { threads, projection } = setup([theirs]);
    const thread = threads.forRoot('$root')!;

    expect(await firstValueFrom(thread.reply('$theirs', ''))).toMatchObject({
      failure: 'invalid-content',
    });
    expect(await firstValueFrom(thread.reply('$gone', 'hi'))).toMatchObject({
      operation: 'reply',
      failure: 'message-unavailable',
    });
    expect(projection.replyInThread).not.toHaveBeenCalled();

    expect(await firstValueFrom(thread.reply('$theirs', 'hi'))).toEqual({
      kind: 'applied',
      operation: 'reply',
    });
    expect(projection.replyInThread).toHaveBeenCalledWith('$theirs', 'hi', []);
  });

  it('routes redact and retry to the adapter with the thread root', async () => {
    const { threads, messages } = setup();
    const thread = threads.forRoot('$root')!;
    const request = { key: KEY, threadRootId: '$root', messageId: '$reply' };

    expect(await firstValueFrom(thread.redact('$reply'))).toEqual({
      kind: 'applied',
      operation: 'redaction',
    });
    expect(await firstValueFrom(thread.retry('$reply'))).toEqual({
      kind: 'applied',
      operation: 'retry',
    });

    expect(messages.redact).toHaveBeenCalledWith(request);
    expect(messages.retry).toHaveBeenCalledWith(request);
  });

  it('passes an adapter rejection on, naming an edit in progress as not allowed', async () => {
    const { threads, messages } = setup();
    const thread = threads.forRoot('$root')!;
    const refuse = (failure: string, retryable: boolean) =>
      of({
        kind: 'rejected' as const,
        operation: 'cancel',
        failure,
        retryable,
      });

    messages.cancel.mockReturnValueOnce(
      refuse('edit-in-progress', false) as unknown as ReturnType<
        typeof messages.cancel
      >,
    );
    expect(await firstValueFrom(thread.cancel('$reply'))).toEqual({
      kind: 'rejected',
      operation: 'cancel',
      failure: 'not-allowed',
      retryable: false,
    });

    messages.cancel.mockReturnValueOnce(
      refuse('request-rejected', true) as unknown as ReturnType<
        typeof messages.cancel
      >,
    );
    expect(await firstValueFrom(thread.cancel('$reply'))).toEqual({
      kind: 'rejected',
      operation: 'cancel',
      failure: 'request-rejected',
      retryable: true,
    });
  });
});
