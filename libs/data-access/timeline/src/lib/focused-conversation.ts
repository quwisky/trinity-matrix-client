import { computed, type Signal } from '@angular/core';
import { defer, of } from 'rxjs';
import { roomVia } from '@trinity/util/matrix';
import type { ConversationCompose } from './conversation-compose';
import type {
  ConversationMessageOperation,
  ConversationMessageOutcome,
  ConversationMessages,
} from './conversation-messages';
import type {
  ConversationPinOperation,
  ConversationPinOutcome,
  ConversationPins,
} from './conversation-pins';
import type {
  ConversationHandle,
  ConversationMedia,
} from './conversation-runtime.service';
import type { ConversationThreads } from './conversation-threads';
import { READY_LOAD_STATE } from './conversation-timeline-readiness';
import type {
  ConversationAttachments,
  ConversationSearch,
  ConversationTimeline,
} from './conversation-timeline-factory';

/**
 * The focused Conversation, or null. Each function below builds one capability surface of
 * {@link ConversationRuntime} over it: the surface forwards to whichever handle is focused
 * and answers as an unavailable Conversation while none is.
 */
type Focused = Signal<ConversationHandle | null>;

export function focusedTimeline(
  focused: Focused,
  setListView: (oldestShownId: string | null) => void,
): ConversationTimeline {
  return {
    messages: computed(() => focused()?.timeline.messages() ?? []),
    loadingOlder: computed(() => focused()?.timeline.loadingOlder() ?? false),
    canLoadOlder: computed(() => focused()?.timeline.canLoadOlder() ?? false),
    loadState: computed(
      () => focused()?.timeline.loadState() ?? READY_LOAD_STATE,
    ),
    retryLoad: () => focused()?.timeline.retryLoad(),
    oldestEventId: computed(() => focused()?.timeline.oldestEventId() ?? null),
    typingNames: computed(() => focused()?.timeline.typingNames() ?? []),
    canSendMessages: computed(
      () => focused()?.timeline.canSendMessages() ?? true,
    ),
    canSendStickers: computed(
      () => focused()?.timeline.canSendStickers() ?? true,
    ),
    canRedactOthers: computed(
      () => focused()?.timeline.canRedactOthers() ?? false,
    ),
    tombstone: computed(() => focused()?.timeline.tombstone() ?? null),
    firstUnreadId: computed(() => focused()?.timeline.firstUnreadId() ?? null),
    get openRoomId() {
      return focused()?.key.roomId ?? null;
    },
    get roomEncrypted() {
      return focused()?.timeline.roomEncrypted ?? false;
    },
    loadOlder: () => defer(() => focused()?.timeline.loadOlder() ?? of(void 0)),
    jumpToDate: (dayStartMs) =>
      defer(
        () =>
          focused()?.timeline.jumpToDate(dayStartMs) ??
          of({ kind: 'no-event' as const }),
      ),
    loadEvent: (eventId) =>
      defer(() => focused()?.timeline.loadEvent(eventId) ?? of(false)),
    setLiveView: (oldestShownId) => {
      setListView(oldestShownId);
      focused()?.timeline.setLiveView(oldestShownId);
    },
    setTyping: (typing, owner) => focused()?.timeline.setTyping(typing, owner),
    rawEvent: (roomId, eventId) =>
      focused()?.timeline.rawEvent(roomId, eventId) ?? null,
    roomVia: (roomId) => focused()?.timeline.roomVia(roomId) ?? roomVia(roomId),
    reactionDetails: (eventId) =>
      focused()?.timeline.reactionDetails(eventId) ?? [],
  };
}

export function focusedSearch(focused: Focused): ConversationSearch {
  const emptyLoaded = {
    hits: [],
    scanned: 0,
    encrypted: false,
    serverAvailable: false,
  } as const;
  const emptyServer = { hits: [], count: 0, nextBatch: null } as const;
  const emptyOlder = {
    state: 'idle',
    reachedTs: null,
    scanned: 0,
    unreadable: 0,
    hits: [],
  } as const;
  return {
    searchLoaded: (query, sender) =>
      focused()?.search.searchLoaded(query, sender) ?? emptyLoaded,
    searchServer: (term, nextBatch, filter) =>
      defer(
        () =>
          focused()?.search.searchServer(term, nextBatch, filter) ??
          of(emptyServer),
      ),
    searchOlder: (query, sender) =>
      focused()?.search.searchOlder(query, sender) ?? emptyOlder,
    startOlderSearch: () => focused()?.search.startOlderSearch(),
    stopOlderSearch: () => focused()?.search.stopOlderSearch(),
  };
}

export function focusedAttachments(focused: Focused): ConversationAttachments {
  return {
    items: computed(() => focused()?.attachments.items() ?? []),
    state: computed(() => focused()?.attachments.state() ?? 'idle'),
    links: computed(() => focused()?.attachments.links() ?? []),
    linksState: computed(() => focused()?.attachments.linksState() ?? 'idle'),
    unreadable: computed(() => focused()?.attachments.unreadable() ?? 0),
    open: () => focused()?.attachments.open(),
    loadMore: (links) => focused()?.attachments.loadMore(links),
  };
}

export function focusedCompose(focused: Focused): ConversationCompose {
  return {
    draft: computed(() => focused()?.compose.draft() ?? ''),
    mentions: computed(() => focused()?.compose.mentions() ?? []),
    intent: computed(
      () => focused()?.compose.intent() ?? ({ kind: 'message' } as const),
    ),
    sending: computed(() => focused()?.compose.sending() ?? false),
    setDraft: (draft) => focused()?.compose.setDraft(draft),
    setMentions: (mentions) => focused()?.compose.setMentions(mentions),
    cancelIntent: () => focused()?.compose.cancelIntent(),
    setTyping: (typing) => focused()?.compose.setTyping(typing),
    submit: (mentions) =>
      defer(
        () =>
          focused()?.compose.submit(mentions) ??
          of({
            kind: 'rejected' as const,
            failure: 'conversation-unavailable' as const,
            retryable: false,
          }),
      ),
    sendMessage: (body, mentions) =>
      defer(
        () =>
          focused()?.compose.sendMessage(body, mentions) ??
          of({
            kind: 'rejected' as const,
            failure: 'conversation-unavailable' as const,
            retryable: false,
          }),
      ),
  };
}

export function focusedMedia(focused: Focused): ConversationMedia {
  return {
    send: (media, caption, mentions) =>
      defer(
        () =>
          focused()?.media.send(media, caption, mentions) ??
          of({
            kind: 'rejected' as const,
            failure: 'conversation-unavailable' as const,
            retryable: false,
          }),
      ),
  };
}

export function focusedThreads(focused: Focused): ConversationThreads {
  return {
    summaries: computed(() => focused()?.threads.summaries() ?? {}),
    list: computed(() => focused()?.threads.list() ?? []),
    forRoot: (rootEventId) => focused()?.threads.forRoot(rootEventId) ?? null,
    loadRoot: (rootEventId) =>
      defer(() => focused()?.threads.loadRoot(rootEventId) ?? of(false)),
  };
}

export function focusedPins(focused: Focused): ConversationPins {
  const unavailable = (
    operation: ConversationPinOperation,
  ): ConversationPinOutcome => ({
    kind: 'rejected',
    operation,
    failure: 'conversation-unavailable',
    retryable: false,
  });
  return {
    eventIds: computed(() => focused()?.pins.eventIds() ?? []),
    messages: computed(() => focused()?.pins.messages() ?? []),
    canMutate: computed(() => focused()?.pins.canMutate() ?? false),
    isPinned: (eventId) => focused()?.pins.isPinned(eventId) ?? false,
    retryFailed: () => focused()?.pins.retryFailed(),
    pin: (eventId) =>
      defer(() => focused()?.pins.pin(eventId) ?? of(unavailable('pin'))),
    unpin: (eventId) =>
      defer(() => focused()?.pins.unpin(eventId) ?? of(unavailable('unpin'))),
  };
}

export function focusedMessages(focused: Focused): ConversationMessages {
  const unavailable = (
    operation: ConversationMessageOperation,
  ): ConversationMessageOutcome => ({
    kind: 'rejected',
    operation,
    failure: 'conversation-unavailable',
    retryable: false,
  });
  return {
    beginReply: (messageId) =>
      focused()?.messages.beginReply(messageId) ?? unavailable('reply'),
    beginEdit: (messageId, draft) =>
      focused()?.messages.beginEdit(messageId, draft) ?? unavailable('edit'),
    toggleReaction: (messageId, reaction) =>
      defer(
        () =>
          focused()?.messages.toggleReaction(messageId, reaction) ??
          of(unavailable('reaction')),
      ),
    redact: (messageId) =>
      defer(
        () =>
          focused()?.messages.redact(messageId) ?? of(unavailable('redaction')),
      ),
    retry: (messageId) =>
      defer(
        () => focused()?.messages.retry(messageId) ?? of(unavailable('retry')),
      ),
    cancel: (messageId) =>
      defer(
        () =>
          focused()?.messages.cancel(messageId) ?? of(unavailable('cancel')),
      ),
    toComposer: (messageId) =>
      defer(
        () =>
          focused()?.messages.toComposer(messageId) ??
          of(unavailable('cancel')),
      ),
    acknowledge: (messageId) =>
      defer(
        () =>
          focused()?.messages.acknowledge(messageId) ??
          of(unavailable('receipt')),
      ),
  };
}
