// Shared setup for the ConversationRuntime specs.
//
// conversation-runtime.service.spec.ts and conversation-runtime.drafts.spec.ts drive the same
// runtime over the same fake timeline factory, sender and message adapter.
import { TestBed } from '@angular/core/testing';
import { ErrorHandler, signal } from '@angular/core';
import type { fakeEvent } from './timeline.spec-harness';
import { Subject, of } from 'rxjs';
import {
  DraftStoreService,
  PrivacySettingsService,
} from '@trinity/platform-native';
import {
  MediaPipeline,
  type MediaTransferEvent,
} from '@trinity/data-access/media';
import {
  CONVERSATION_RETENTION_LIMIT,
  CONVERSATION_TEXT_SENDER,
  ConversationRuntime,
  type ConversationTextSender,
} from './conversation-runtime.service';
import {
  CONVERSATION_TIMELINE_FACTORY,
  type ConversationClientStatus,
  type ConversationTimeline,
  type ConversationTimelineController,
  type ConversationTimelineFactory,
} from './conversation-timeline-factory';
import type { ConversationTextDelivery } from './conversation-compose';
import { CONVERSATION_MESSAGE_ADAPTER } from './conversation-message-adapter.service';
import type {
  ConversationMessageAdapter,
  ConversationMessageOperation,
} from './conversation-messages';
import type { TimelineLoadState } from './conversation-timeline-readiness';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import type { MessageView } from './message-presentation';
import type { ThreadsService } from './threads.service';
import type { ConversationPinsController } from './conversation-pins.controller';
import { vi } from 'vitest';

export const ALICE = '@alice:example.org';
export const BOB = '@bob:example.org';

export interface TestConversationTimelineController extends ConversationTimelineController {
  readonly visible: ReturnType<typeof signal<boolean>>;
  readonly released: ReturnType<typeof signal<boolean>>;
  /** Whether the SDK history was released, and if so whether after the listeners were. */
  readonly history: ReturnType<
    typeof signal<'kept' | 'released' | 'released-while-attached'>
  >;
}

export function timeline(
  roomId: string,
  messages: readonly MessageView[] = [],
): ConversationTimeline {
  return {
    messages: signal([...messages]).asReadonly(),
    loadingOlder: signal(false).asReadonly(),
    canLoadOlder: signal(false).asReadonly(),
    oldestEventId: signal<string | null>(null).asReadonly(),
    typingNames: signal([]).asReadonly(),
    canRedactOthers: signal(false).asReadonly(),
    canSendMessages: signal(true).asReadonly(),
    canSendStickers: signal(true).asReadonly(),
    tombstone: signal(null).asReadonly(),
    firstUnreadId: signal<string | null>(null).asReadonly(),
    openRoomId: roomId,
    roomEncrypted: false,
    loadOlder: () => of(void 0),
    jumpToDate: () => of({ kind: 'no-event' }),
    loadEvent: () => of(true),
    setTyping: vi.fn(),
    rawEvent: () => null,
    roomVia: () => [],
    reactionDetails: () => [],
    loadState: signal<TimelineLoadState>({ kind: 'ready' }),
    retryLoad: vi.fn(),
    setLiveView: vi.fn(),
  };
}

export function setup(
  retainedPerAccount = 2,
  senderOverride?: ConversationTextSender,
  messages: readonly MessageView[] = [],
  events: readonly ReturnType<typeof fakeEvent>[] = [],
) {
  const controllers = new Map<string, TestConversationTimelineController[]>();
  const sends = new Subject<ConversationTextDelivery>();
  const sender: ConversationTextSender = senderOverride ?? {
    send: vi.fn(() => ({ outcome: sends, cancel: () => false })),
  };
  const mediaEvents = new Subject<MediaTransferEvent>();
  const keepPhotoMetadata = signal(false);
  const mediaPipeline = {
    transfer: vi.fn(() => mediaEvents.asObservable()),
  };
  const applied = (operation: ConversationMessageOperation) =>
    of({ kind: 'applied' as const, operation });
  const messageAdapter: ConversationMessageAdapter = {
    toggleReaction: vi.fn(() => applied('reaction')),
    redact: vi.fn(() => applied('redaction')),
    retry: vi.fn(() => applied('retry')),
    cancel: vi.fn(() => applied('cancel')),
    acknowledge: vi.fn(() => applied('receipt')),
    flushReceipts: vi.fn(),
  };
  const factory: ConversationTimelineFactory = {
    create: vi.fn((key) => {
      const visible = signal(false);
      const released = signal(false);
      const history = signal<'kept' | 'released' | 'released-while-attached'>(
        'kept',
      );
      const threads = {
        openThreadRootId: signal<string | null>(null),
        summaries: signal({}).asReadonly(),
        threadList: signal([]).asReadonly(),
        threadMessages: signal([...messages]).asReadonly(),
        loadingOlderThread: signal(false).asReadonly(),
        canPaginateThread: signal(false).asReadonly(),
        oldestThreadEventId: signal<string | null>('$oldest').asReadonly(),
        attachThreadRoot: vi.fn(),
        closeThread: vi.fn(),
        paginateOpenThread: vi.fn(() => of(void 0)),
        sendToThread: vi.fn(() => of(void 0)),
        editInThread: vi.fn(() => of(void 0)),
        replyInThread: vi.fn(() => of(void 0)),
      } as unknown as ThreadsService;
      const pins = {
        eventIds: signal([]).asReadonly(),
        messages: signal([]).asReadonly(),
        canMutate: signal(false).asReadonly(),
        isPinned: vi.fn(() => false),
        pin: vi.fn(() => of({ kind: 'applied', operation: 'pin' })),
        unpin: vi.fn(() => of({ kind: 'applied', operation: 'unpin' })),
        release: vi.fn(),
      } as unknown as ConversationPinsController;
      const controller: TestConversationTimelineController = {
        timeline: timeline(key.roomId, messages),
        attachments: {
          items: signal([]).asReadonly(),
          state: signal('idle' as const).asReadonly(),
          links: signal([]).asReadonly(),
          linksState: signal('idle' as const).asReadonly(),
          unreadable: signal(0).asReadonly(),
          open: () => undefined,
          loadMore: () => undefined,
        },
        search: {
          searchLoaded: () => ({
            hits: [],
            scanned: 0,
            encrypted: false,
            serverAvailable: true,
          }),
          searchServer: () => of({ hits: [], count: 0, nextBatch: null }),
          searchOlder: () => ({
            state: 'idle',
            reachedTs: null,
            scanned: 0,
            unreadable: 0,
            hits: [],
          }),
          startOlderSearch: () => undefined,
          stopOlderSearch: () => undefined,
        },
        threads,
        pins,
        setVisible: (next) => {
          visible.set(next);
          if (!next) {
            threads.closeThread();
            pins.release();
          }
        },
        release: () => released.set(true),
        releaseHistory: vi.fn(() =>
          history.set(released() ? 'released' : 'released-while-attached'),
        ),
        trimFocused: vi.fn(),
        liveSettled: signal(false),
        refill: vi.fn(() => of(undefined)),
        resources: () => ({ listenerCount: 11, retainedBytes: 64 }),
        clientStatus: vi.fn((): ConversationClientStatus => 'attached'),
        visible,
        released,
        history,
      };
      const created = controllers.get(key.roomId) ?? [];
      created.push(controller);
      controllers.set(key.roomId, created);
      return controller;
    }),
  };
  const errors = { handleError: vi.fn() };
  const accountIds = signal<readonly string[]>([ALICE, BOB]);
  TestBed.configureTestingModule({
    providers: [
      ConversationRuntime,
      { provide: ErrorHandler, useValue: errors },
      {
        provide: MatrixClientService,
        useValue: {
          accountIds: accountIds.asReadonly(),
          keepsDraftsOf: (accountId: string) =>
            accountIds().includes(accountId),
          clientFor: () => ({
            getRoom: () => ({
              findEventById: (id: string) =>
                events.find((event) => event.getId() === id),
            }),
          }),
        },
      },
      { provide: CONVERSATION_TIMELINE_FACTORY, useValue: factory },
      { provide: CONVERSATION_TEXT_SENDER, useValue: sender },
      { provide: CONVERSATION_MESSAGE_ADAPTER, useValue: messageAdapter },
      { provide: MediaPipeline, useValue: mediaPipeline },
      {
        provide: PrivacySettingsService,
        useValue: { keepPhotoMetadata: keepPhotoMetadata.asReadonly() },
      },
      { provide: CONVERSATION_RETENTION_LIMIT, useValue: retainedPerAccount },
    ],
  });
  const controller = (
    roomId: string,
    index = 0,
  ): TestConversationTimelineController => {
    const found = controllers.get(roomId)?.[index];
    if (!found) {
      throw new Error(`No test timeline controller for ${roomId} at ${index}.`);
    }
    return found;
  };
  return {
    runtime: TestBed.inject(ConversationRuntime),
    drafts: TestBed.inject(DraftStoreService),
    factory,
    controller,
    sender,
    sends,
    mediaEvents,
    mediaPipeline,
    messageAdapter,
    keepPhotoMetadata,
    errors,
    accountIds,
  };
}

export function message(
  id: string,
  overrides: Partial<MessageView> = {},
): MessageView {
  return {
    id,
    key: id,
    senderId: ALICE,
    senderName: 'Alice',
    senderInitial: 'A',
    senderAvatarMxc: null,
    body: 'hello',
    html: null,
    timestamp: 1,
    isOwn: true,
    decryptionFailed: false,
    edited: false,
    reactions: [],
    replyTo: null,
    status: null,
    kind: 'text',
    media: null,
    caption: null,
    captionHtml: null,
    readReceipts: [],
    poll: null,
    ...overrides,
  };
}
