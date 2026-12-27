// Shared fakes and setup for the ThreadsService specs.
//
// threads.service.spec.ts, threads.composing.spec.ts and threads.pagination.spec.ts drive the
// same service over the same fake room, client and threads.
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MockProvider } from 'ng-mocks';
import { of } from 'rxjs';
import { MatrixEvent, type MatrixClient } from 'matrix-js-sdk';
import { type Mock, vi } from 'vitest';
import { ThreadsService } from './threads.service';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import {
  ImagePackEditorService,
  MediaService,
  type UploadedMedia,
} from '@trinity/data-access/media';
import { fakeEmitter } from '@trinity/testing';
import { CONVERSATION_MESSAGE_ADAPTER } from './conversation-message-adapter.service';
import type { ConversationMessageOutcome } from './conversation-messages';
import { DraftStoreService } from '@trinity/platform-native';

export const MEMBERS: Record<string, string> = {
  '@me:hs': 'Me',
  '@a:hs': 'Alice',
  '@b:hs': 'Bob',
};

/** A settled edit as `replacingEvent()` returns it, in the clear unless told otherwise. */
export function fakeEdit(id: string, encrypted = false) {
  return {
    getId: () => `${id}~edit`,
    isEncrypted: () => encrypted,
    // Settled: an encrypted edit has been decrypted.
    getClearContent: () => (encrypted ? {} : null),
    isDecryptionFailure: () => false,
    isRedacted: () => false,
    isState: () => false,
    status: null,
  };
}

export function fakeEvent(o: {
  id: string;
  sender: string;
  body?: string;
  /** Its `formatted_body`. */
  html?: string;
  msgtype?: string;
  ts?: number;
  type?: string;
  redacted?: boolean;
  decryptFail?: boolean;
  encrypted?: boolean;
  replyTo?: string;
  status?: string | null;
  editRelation?: boolean;
  stateKey?: string;
  /** The event `replacingEvent()` returns: the latest edit of this one. */
  replacement?: ReturnType<typeof fakeEdit> & Record<string, unknown>;
}) {
  const type = o.type ?? 'm.room.message';
  const content = {
    body: o.body ?? '',
    msgtype: o.msgtype ?? 'm.text',
    ...(o.html && { formatted_body: o.html }),
  };
  // A valid edit of this event in whatever parts the test left out, filled in place so
  // `replacingEvent()` keeps returning the test's own object.
  // Read on every call, so a test can attach an edit later.
  const replacement = () =>
    o.replacement &&
    Object.assign(o.replacement, {
      getSender: () => o.sender,
      getType: () => type,
      getRelation: () => ({ rel_type: 'm.replace', event_id: o.id }),
      getContent: () => ({ 'm.new_content': content }),
      getOriginalContent: () => ({ 'm.new_content': content }),
      ...o.replacement,
    });
  return {
    getId: () => o.id,
    getSender: () => o.sender,
    getTs: () => o.ts ?? 0,
    getType: () => type,
    isState: () => o.stateKey !== undefined,
    getRoomId: () => '!r:hs',
    // As the SDK does: an attached edit's m.new_content, checked or not.
    getContent: () => {
      const edit = replacement();
      return edit ? (edit.getContent()['m.new_content'] ?? {}) : content;
    },
    getOriginalContent: () => content,
    isRedacted: () => o.redacted ?? false,
    isDecryptionFailure: () => o.decryptFail ?? false,
    isEncrypted: () => o.encrypted ?? false,
    // Settled: an encrypted event has been decrypted.
    getClearContent: () => (o.encrypted ? content : null),
    isRelation: (relType?: string) =>
      o.editRelation === true &&
      (relType === undefined || relType === 'm.replace'),
    replacingEvent: () => replacement() ?? null,
    replyEventId: o.replyTo,
    status: o.status ?? null,
  };
}

export type FakeEvent = ReturnType<typeof fakeEvent>;

type FakeRelations = {
  getSortedAnnotationsByKey: () => [string, Set<unknown>][];
};

export function fakeThread(o: {
  id: string;
  rootEvent?: FakeEvent;
  events?: FakeEvent[];
  replyToEvent?: FakeEvent | null;
  length?: number;
  paginationToken?: string | null;
}) {
  const events = o.events ?? [];
  // A minimal EventTimeline shim: the service paginates `liveTimeline` and reads
  // its backward pagination token to drive `canPaginateThread`.
  const liveTimeline = {
    _token: o.paginationToken ?? null,
    getEvents: () => events,
    getPaginationToken: () => liveTimeline._token,
  };
  return {
    id: o.id,
    rootEvent: o.rootEvent,
    events,
    replyToEvent: o.replyToEvent ?? null,
    length: o.length ?? o.events?.length ?? 0,
    liveTimeline,
    ...fakeEmitter(),
  };
}

type FakeThread = ReturnType<typeof fakeThread>;

/** A MediaService stub whose uploadMedia echoes a plaintext-url image descriptor. */
export function fakeMediaService() {
  return {
    uploadMedia: () =>
      of<UploadedMedia>({
        msgtype: 'm.image' as UploadedMedia['msgtype'],
        body: 'pic.png',
        mxc: 'mxc://hs/up',
        file: null,
        info: { mimetype: 'image/png', size: 4 },
      }),
  } as unknown as MediaService;
}

export function setup(
  threads: FakeThread[],
  sent: unknown[][] = [],
  reactions: Record<string, FakeRelations> = {},
  extraEvents: FakeEvent[] = [],
  _sendReadReceipts = true,
  getEncryptionInfoForEvent?: Mock,
  roomEncrypted = false,
  storeEncrypted = false,
  encryptionTs?: number,
) {
  const all = [
    ...extraEvents,
    ...threads.flatMap((t) => [
      ...(t.rootEvent ? [t.rootEvent] : []),
      ...t.events,
    ]),
  ];
  // Thread replies live on their thread; only roots and plain messages are in the
  // room's main timeline.
  const mainTimeline = [
    ...extraEvents,
    ...threads.flatMap((t) => (t.rootEvent ? [t.rootEvent] : [])),
  ];
  const room = {
    roomId: '!r:hs',
    getLiveTimeline: () => ({
      getEvents: () => mainTimeline,
      // The room's current `m.room.encryption` state event, dated `encryptionTs`.
      getState: () =>
        encryptionTs === undefined
          ? undefined
          : {
              getStateEvents: (type: string) =>
                type === 'm.room.encryption'
                  ? { getTs: () => encryptionTs }
                  : null,
            },
    }),
    getThreads: () => threads,
    // Every fake thread event is a thread message, unless a test says otherwise.
    eventShouldLiveIn: (_event: { getId: () => string }) => ({
      shouldLiveInRoom: false,
    }),
    getThread: (id: string) => threads.find((t) => t.id === id) ?? null,
    findEventById: (id: string) => all.find((e) => e.getId() === id),
    getEventForTxnId: (_txnId: string): MatrixEvent | undefined => undefined,
    // Mirrors Room.createThread: registers a new Thread so a later getThread finds
    // it — matches openThread eagerly creating a thread for a brand-new reply.
    createThread: (
      threadId: string,
      rootEvent: FakeEvent | undefined,
      events: FakeEvent[] | undefined,
    ) => {
      const created = fakeThread({
        id: threadId,
        rootEvent,
        events: events?.length ? events : rootEvent ? [rootEvent] : [],
      });
      threads.push(created);
      return created;
    },
    getMember: (id: string) => ({
      name: MEMBERS[id] ?? id,
      getMxcAvatarUrl: () => null,
    }),
    // Typed with its parameter (rather than `() => []`) so a test can re-point it at a
    // per-event reader list without fighting the inferred signature.
    getUsersReadUpTo: (_event: { getId: () => string }): string[] => [],
    relations: {
      getChildEventsForEvent: (
        id: string,
        relType?: string,
        evType?: string,
      ) =>
        relType === 'm.annotation' && evType === 'm.reaction'
          ? reactions[id]
          : undefined,
    },
    hasEncryptionStateEvent: () => roomEncrypted,
    ...fakeEmitter(),
  };
  const client = {
    getRoom: () => room,
    getUserId: () => '@me:hs',
    makeTxnId: () => 'txn-1',
    getEventMapper: () => (raw: object) => new MatrixEvent(raw),
    // Fetch a thread root that isn't in memory (raw IEvent, as the SDK returns).
    fetchRelations: () => Promise.resolve({ chunk: [] }),
    fetchRoomEvent: vi.fn((_rid: string, eventId: string) =>
      Promise.resolve({
        event_id: eventId,
        type: 'm.room.message',
        sender: '@a:hs',
        room_id: '!r:hs',
        origin_server_ts: 0,
        content: { body: 'fetched root', msgtype: 'm.text' },
      }),
    ),
    sendTextMessage: (_rid: string, threadId: string, body: string) => {
      sent.push(['text', threadId, body]);
      return Promise.resolve({});
    },
    sendHtmlMessage: (
      _rid: string,
      threadId: string,
      body: string,
      html: string,
    ) => {
      sent.push(['html', threadId, body, html]);
      return Promise.resolve({});
    },
    sendMessage: (
      _rid: string,
      threadId: string,
      content: unknown,
      _txnId?: string,
    ): Promise<unknown> => {
      sent.push(['message', threadId, content]);
      return Promise.resolve({});
    },
    redactEvent: (_rid: string, threadId: string, eventId: string) => {
      sent.push(['redact', threadId, eventId]);
      return Promise.resolve({});
    },
    sendEvent: (
      _rid: string,
      threadId: string,
      type: string,
      content: unknown,
    ) => {
      sent.push(['event', threadId, type, content]);
      return Promise.resolve({});
    },
    resendEvent: (event: FakeEvent) => {
      sent.push(['resend', event.getId()]);
      return Promise.resolve({});
    },
    ...(getEncryptionInfoForEvent || storeEncrypted
      ? {
          getCrypto: () => ({
            getEncryptionInfoForEvent:
              getEncryptionInfoForEvent ?? vi.fn(() => Promise.resolve(null)),
            isEncryptionEnabledInRoom: () => Promise.resolve(storeEncrypted),
          }),
        }
      : {}),
    ...fakeEmitter(),
  };
  const acknowledge = vi.fn(() =>
    of<ConversationMessageOutcome>({
      kind: 'applied',
      operation: 'receipt',
    }),
  );
  const drafts = { holdWaiting: vi.fn(), releaseWaiting: vi.fn() };
  const keepsDraftsOf = vi.fn((_accountId: string | null) => true);
  TestBed.configureTestingModule({
    providers: [
      ThreadsService,
      { provide: DraftStoreService, useValue: drafts },
      // `isInitialized` and `instance` are getters on the real service; MockProvider
      // overrides them so the service reads our SDK-shaped fakes.
      MockProvider(MatrixClientService, {
        isInitialized: true,
        instance: client as unknown as MatrixClient,
        keepsDraftsOf,
      }),
      MockProvider(MediaService, {
        uploadMedia: fakeMediaService().uploadMedia,
      }),
      MockProvider(ImagePackEditorService, {
        emoticons: signal(new Map([['wave', 'mxc://hs/wave']])),
      }),
      { provide: CONVERSATION_MESSAGE_ADAPTER, useValue: { acknowledge } },
    ],
  });
  const svc = TestBed.inject(ThreadsService);
  svc.attach(
    { accountId: '@me:hs', roomId: '!r:hs' },
    client as unknown as MatrixClient,
  );
  return { svc, room, client, sent, acknowledge, drafts, keepsDraftsOf };
}
