import { TestBed } from '@angular/core/testing';
import { Component, inject, signal, type Provider } from '@angular/core';
import { RoomLibraryService } from '@trinity/data-access/room-library';
import {
  ConversationRuntime,
  TimelineActionsService,
  type ConversationMessageOutcome,
  type ConversationTextSendOutcome,
} from '@trinity/data-access/timeline';
import { type MediaTransferEvent } from '@trinity/data-access/media';
import { TrnToastService } from '@trinity/components/overlay';
import { MockProvider } from 'ng-mocks';
import { Observable, Subject, finalize, of, throwError } from 'rxjs';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type Mock,
  vi,
} from 'vitest';
import { AccountRoutingService } from './account-routing.service';
import { MemberActionsService } from './member-actions.service';
import { MessageActionsService } from './message-actions.service';
import { RoomShellStore } from './room-shell-store';
import { RoomSurfaceLifecycle } from './room-surface-lifecycle';
import { ShellStatusService } from './shell-status.service';
import { JumpToDateService } from '../jump-to-date/jump-to-date.service';
import { ConversationTimelineStub } from '../testing/conversation-timeline.stub';
import type { Mention } from '@trinity/util/matrix';
import {
  WorkspaceNavigationService,
  type WorkspacePanel,
} from '@trinity/application/workspace';

/**
 * The composer and timeline half of MessageActionsService.
 *
 * These nine methods were the largest coverage hole left by the #62 decomposition: the
 * page spec drives editing, pinning and search, but never sending, replying, reacting,
 * deleting, voting, typing or paginating. They are also the methods where a silent
 * regression is most expensive, since the timeline's local echo is what a user sees
 * instead of an error.
 *
 * The service is page-scoped, so it is instantiated through a host component rather than
 * `TestBed.inject` — the same reason `shell-invariants.spec.ts` renders.
 */
@Component({
  template: '',
  providers: [
    RoomShellStore,
    RoomSurfaceLifecycle,
    ShellStatusService,
    MessageActionsService,
  ],
})
class HostComponent {
  // Read off the component, not TestBed.inject: a component `providers:` entry lives in
  // the element injector and the TestBed module injector cannot see it.
  readonly actions = inject(MessageActionsService);
}

describe('MessageActionsService', () => {
  const applied = (operation: 'redaction' | 'reaction' | 'retry' | 'cancel') =>
    of({ kind: 'applied', operation } satisfies ConversationMessageOutcome);
  const redact = vi.fn<() => Observable<ConversationMessageOutcome>>(() =>
    applied('redaction'),
  );
  const toggleReaction = vi.fn<() => Observable<ConversationMessageOutcome>>(
    () => applied('reaction'),
  );
  const retry = vi.fn<() => Observable<ConversationMessageOutcome>>(() =>
    applied('retry'),
  );
  const cancel = vi.fn<() => Observable<ConversationMessageOutcome>>(() =>
    applied('cancel'),
  );
  const toComposer = vi.fn<() => Observable<ConversationMessageOutcome>>(() =>
    applied('cancel'),
  );
  const isPinned = vi.fn(() => false);
  const pin = vi.fn(() =>
    of({ kind: 'applied' as const, operation: 'pin' as const }),
  );
  const unpin = vi.fn(() =>
    of({ kind: 'applied' as const, operation: 'unpin' as const }),
  );
  const votePoll = vi.fn(() => of(undefined));
  const endPoll = vi.fn(() => of(undefined));
  const sendSticker = vi.fn(() => of(undefined));
  const loadOlder = vi.fn(() => of(undefined));
  const loadEvent = vi.fn<() => Observable<boolean>>(() => of(true));
  const jumpToDate = vi.fn<() => Observable<{ kind: 'too-far' }>>(() =>
    of({ kind: 'too-far' }),
  );
  const setTyping = vi.fn();
  const setDraft = vi.fn();
  const draft = signal('');
  const cancelIntent = vi.fn();
  const timelineMessages = signal<
    { id: string; body: string; status: 'failed' | null; isOwn: boolean }[]
  >([]);
  const submitText = vi.fn<() => Observable<ConversationTextSendOutcome>>(() =>
    of({ kind: 'sent', eventId: '$sent' }),
  );
  const intent = signal<ReturnType<ConversationRuntime['compose']['intent']>>({
    kind: 'message',
  });
  const toastShow = vi.fn();
  const mediaSend = vi.fn<() => Observable<MediaTransferEvent>>();
  const sendMessage = vi.fn<
    (
      body: string,
      mentions?: Mention[],
    ) => Observable<ConversationTextSendOutcome>
  >(() => of({ kind: 'sent', eventId: '$caption' }));
  const compose = {
    setDraft,
    draft,
    submit: submitText,
    sendMessage,
    setTyping,
    intent,
    cancelIntent,
  };
  const key = { accountId: '@me:hs', roomId: '!r:hs' };
  const conversation = {
    key,
    media: { send: mediaSend },
    compose,
    messages: { redact, toggleReaction, retry, cancel, toComposer },
    timeline: { messages: timelineMessages },
  };
  // The runtime's `focused()` follows the room the person is in; tests move it to another room.
  let focusedConversation: unknown = conversation;
  const currentCompose = () =>
    (focusedConversation as typeof conversation).compose;
  let roomEncrypted = false;

  const MOCKS: Provider[] = [
    {
      provide: ConversationTimelineStub,
      useValue: {
        loadOlder,
        loadEvent,
        jumpToDate,
        setTyping,
        messages: timelineMessages,
        openRoomId: null,
        get roomEncrypted() {
          return roomEncrypted;
        },
      },
    },
    {
      provide: ConversationRuntime,
      useFactory: () => ({
        timeline: inject(ConversationTimelineStub),
        focused: () => focusedConversation,
        // Like the runtime's proxy, it follows whichever room is focused.
        compose: {
          draft: () => currentCompose().draft(),
          intent: () => currentCompose().intent(),
          setDraft: (text: string) => currentCompose().setDraft(text),
          cancelIntent: () => currentCompose().cancelIntent(),
          submit: (mentions?: Mention[]) =>
            (
              currentCompose().submit as (
                m?: Mention[],
              ) => ReturnType<typeof submitText>
            )(mentions),
          sendMessage: (body: string, mentions?: Mention[]) =>
            currentCompose().sendMessage(body, mentions),
          setTyping: (typing: boolean) => currentCompose().setTyping(typing),
        },
        messages: { redact, toggleReaction, retry, cancel, toComposer },
        pins: { isPinned, pin, unpin },
      }),
    },
    MockProvider(TimelineActionsService, {
      votePoll,
      endPoll,
      sendSticker,
    }),
    MockProvider(RoomLibraryService),
    MockProvider(TrnToastService, { show: toastShow }),
    MockProvider(AccountRoutingService),
    MockProvider(MemberActionsService),
    MockProvider(JumpToDateService, { pick$: () => of(1_000) }),
  ];

  function build(): {
    actions: MessageActionsService;
    store: RoomShellStore;
    surfaces: RoomSurfaceLifecycle;
    openRoom: (roomId: string) => void;
    destroy: () => void;
  } {
    // Workspace, not the route or shell store, owns the complete semantic destination.
    // One signal per build prevents a room opened in one test leaking into the next.
    const activeRoomId = signal<string | null>(null);
    const pane = signal<'list' | 'conversation'>('list');
    const panel = signal<WorkspacePanel | null>(null);
    TestBed.configureTestingModule({
      providers: [
        ...MOCKS,
        {
          provide: WorkspaceNavigationService,
          useValue: {
            activeAccountId: signal<string | null>('@me:hs').asReadonly(),
            activeSpaceId: signal<string | null>(null).asReadonly(),
            activeRoomId: activeRoomId.asReadonly(),
            eventTarget: signal<{ readonly eventId: string } | null>(
              null,
            ).asReadonly(),
            recentView: signal(true).asReadonly(),
            roomsView: signal(false).asReadonly(),
            inboxView: signal(false).asReadonly(),
            pane: pane.asReadonly(),
            placement: signal<'list' | 'conversation' | 'split'>(
              'split',
            ).asReadonly(),
            panel: panel.asReadonly(),
            membersBelow: signal(false).asReadonly(),
            openPanel: (next: WorkspacePanel) => panel.set(next),
            closePanel: () => panel.set(null),
          },
        },
      ],
    });
    const fixture = TestBed.createComponent(HostComponent);
    fixture.detectChanges();
    return {
      actions: fixture.componentInstance.actions,
      // From the HOST's injector: the store is in `HostComponent.providers`, page-scoped
      // exactly as it is in production, so the module injector does not have it.
      store: fixture.debugElement.injector.get(RoomShellStore),
      surfaces: fixture.debugElement.injector.get(RoomSurfaceLifecycle),
      openRoom: (roomId: string) => {
        activeRoomId.set(roomId);
        pane.set('conversation');
      },
      destroy: () => fixture.destroy(),
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    // `clearAllMocks` keeps implementations, which would leak between tests.
    setDraft.mockReset();
    cancelIntent.mockReset();
    retry.mockReset().mockImplementation(() => applied('retry'));
    toComposer.mockReset().mockImplementation(() => applied('cancel'));
    roomEncrypted = false;
    focusedConversation = conversation;
    draft.set('');
    timelineMessages.set([]);
    intent.set({ kind: 'message' });
  });

  describe('sending', () => {
    it('sends the body with its mentions', () => {
      const { actions } = build();

      actions.onSend({ body: 'hello', mentions: [] });

      expect(setDraft).toHaveBeenCalledWith('hello');
      expect(submitText).toHaveBeenCalledWith([]);
    });

    it('does not toast for a typed send rejection because the local echo owns retry UI', () => {
      const { actions } = build();
      submitText.mockReturnValueOnce(
        of({ kind: 'rejected', failure: 'send-rejected', retryable: true }),
      );
      actions.onSend({ body: 'x', mentions: [] });

      expect(toastShow).not.toHaveBeenCalled();
    });

    describe('a batch caption, written before its upload', () => {
      afterEach(() => {
        intent.set({ kind: 'message' });
        draft.set('');
      });

      it('goes out as a new message, not as the edit started since', () => {
        const { actions } = build();
        intent.set({ kind: 'edit', eventId: '$old' });

        actions.onSendCaption({ body: 'holiday', mentions: [] });

        expect(sendMessage).toHaveBeenCalledExactlyOnceWith('holiday', []);
        expect(submitText).not.toHaveBeenCalled();
        expect(setDraft).not.toHaveBeenCalled();
      });

      it('leaves text typed since in the draft', () => {
        const { actions } = build();
        draft.set('next message');

        actions.onSendCaption({ body: 'holiday', mentions: [] });

        expect(sendMessage).toHaveBeenCalledExactlyOnceWith('holiday', []);
        expect(submitText).not.toHaveBeenCalled();
        expect(setDraft).not.toHaveBeenCalled();
      });

      it('goes to the room its files went to when another room is focused as the upload settles', () => {
        const { actions } = build();
        const upload = new Subject<MediaTransferEvent>();
        mediaSend.mockReturnValueOnce(upload);
        const other = { ...conversation, compose: { sendMessage: vi.fn() } };

        actions.onSendMedia({
          items: [
            { id: 'a', file: new File(['x'], 'a.png'), media: {} as never },
          ],
          caption: 'holiday',
          // The composer sends the caption from here, before it has rendered the new room.
          onOutcomes: () =>
            actions.onSendCaption({ body: 'holiday', mentions: [] }),
        });
        focusedConversation = other;
        upload.next({ kind: 'sent', eventId: '$a' });
        upload.complete();

        expect(other.compose.sendMessage).not.toHaveBeenCalled();
        expect(sendMessage).toHaveBeenCalledExactlyOnceWith('holiday', []);
      });

      it('tells the batch when leaving the page stops it', () => {
        const { actions } = build();
        mediaSend.mockReturnValueOnce(new Subject<MediaTransferEvent>());
        const onStopped = vi.fn();
        actions.onSendMedia({
          items: [
            { id: 'a', file: new File(['x'], 'a.png'), media: {} as never },
          ],
          caption: 'holiday',
          onOutcomes: () => undefined,
          onStopped,
        });

        TestBed.resetTestingModule();

        expect(onStopped).toHaveBeenCalledExactlyOnceWith(false);
      });

      it('says so when the caption could not be sent', () => {
        const { actions } = build();
        sendMessage.mockReturnValueOnce(
          of({ kind: 'rejected', failure: 'send-rejected', retryable: true }),
        );

        actions.onSendCaption({ body: 'holiday', mentions: [] });

        expect(toastShow).toHaveBeenCalledExactlyOnceWith(
          'Could not send the caption.',
          expect.objectContaining({ variant: 'danger' }),
        );
      });

      it('says so when sending the caption errors', () => {
        const { actions } = build();
        sendMessage.mockReturnValueOnce(throwError(() => new Error('defect')));

        actions.onSendCaption({ body: 'holiday', mentions: [] });

        expect(toastShow).toHaveBeenCalledExactlyOnceWith(
          'Could not send the caption.',
          expect.objectContaining({ variant: 'danger' }),
        );
      });

      it('stays quiet when the caption was kept as the draft of a room left behind', () => {
        const { actions } = build();
        sendMessage.mockReturnValueOnce(
          of({
            kind: 'rejected',
            failure: 'conversation-unavailable',
            retryable: false,
          }),
        );

        actions.onSendCaption({ body: 'holiday', mentions: [] });

        expect(toastShow).not.toHaveBeenCalled();
      });
    });

    describe('editing', () => {
      const EDIT_FAILED = 'Could not edit the message.';
      const refused = {
        kind: 'rejected',
        failure: 'send-rejected',
        retryable: true,
      } as const;

      beforeEach(() => intent.set({ kind: 'edit', eventId: '$message' }));
      afterEach(() => intent.set({ kind: 'message' }));

      it('toasts once when the edit is refused, as its echo is gone', () => {
        const { actions } = build();
        submitText.mockReturnValueOnce(of(refused));

        actions.onSend({ body: 'x', mentions: [] });

        expect(toastShow).toHaveBeenCalledExactlyOnceWith(
          EDIT_FAILED,
          expect.objectContaining({ variant: 'danger' }),
        );
      });

      it('still toasts a refusal arriving after the edit was cancelled', () => {
        const { actions } = build();
        const outcome = new Subject<ConversationTextSendOutcome>();
        submitText.mockReturnValueOnce(outcome);

        actions.onSend({ body: 'x', mentions: [] });
        intent.set({ kind: 'message' });
        outcome.next(refused);

        expect(toastShow).toHaveBeenCalledExactlyOnceWith(
          EDIT_FAILED,
          expect.anything(),
        );
      });

      it('toasts an edit the closed conversation could not take', () => {
        const { actions } = build();
        submitText.mockReturnValueOnce(
          of({
            kind: 'rejected',
            failure: 'conversation-unavailable',
            retryable: false,
          }),
        );

        actions.onSend({ body: 'x', mentions: [] });

        expect(toastShow).toHaveBeenCalledExactlyOnceWith(
          EDIT_FAILED,
          expect.anything(),
        );
      });

      it('does not toast an edit that lands', () => {
        const { actions } = build();

        actions.onSend({ body: 'x', mentions: [] });

        expect(toastShow).not.toHaveBeenCalled();
      });

      it.each(['send-in-progress', 'empty-draft'] as const)(
        'does not toast a submit refused as %s, which never tried to edit',
        (failure) => {
          const { actions } = build();
          submitText.mockReturnValueOnce(
            of({ kind: 'rejected', failure, retryable: false }),
          );

          actions.onSend({ body: 'x', mentions: [] });

          expect(toastShow).not.toHaveBeenCalled();
        },
      );
    });

    it('warns that sticker media stays public in an encrypted room', () => {
      roomEncrypted = true;
      const { actions } = build();
      const sticker = {
        shortcode: 'party',
        url: 'mxc://hs/party',
        body: 'Party',
        mimetype: 'image/png',
        width: 32,
        height: 32,
        info: { mimetype: 'image/png', w: 32, h: 32 },
        usage: ['sticker'] as const,
        packId: '!pack:hs:fun',
      };

      actions.onSendSticker(sticker);

      expect(toastShow).toHaveBeenCalledWith(
        'Sticker images are public homeserver media, even in encrypted rooms.',
        { duration: 6000, variant: 'warning' },
      );
      expect(sendSticker).toHaveBeenCalledWith(sticker);
    });
  });

  describe('per-message actions report their own failure', () => {
    // Each action turns a failed Observable (or typed message rejection) into one
    // specific danger toast. A shared helper is exactly where a wrong message survives
    // review, so the text is asserted per action.
    const cases: {
      name: string;
      run: (a: MessageActionsService) => void;
      stub: Mock;
      message: string;
    }[] = [
      {
        name: 'delete',
        run: (a) => a.onDelete('$1'),
        stub: redact,
        message: 'Could not delete the message.',
      },
      {
        name: 'react',
        run: (a) => a.onReact({ id: '$1', key: '👍' }),
        stub: toggleReaction,
        message: 'Could not update the reaction.',
      },
      {
        name: 'retry',
        run: (a) => a.onRetry('$1'),
        stub: retry,
        message: 'Could not retry the message.',
      },
      {
        name: 'cancel',
        run: (a) => a.onCancel('$1'),
        stub: cancel,
        message: 'Could not cancel the message.',
      },
      {
        name: 'poll vote',
        run: (a) => a.onPollVote({ pollId: '$p', answerIds: ['a'] }),
        stub: votePoll,
        message: 'Could not cast your vote.',
      },
      {
        name: 'poll end',
        run: (a) => a.onPollEnd('$p'),
        stub: endPoll,
        message: 'Could not end the poll.',
      },
    ];

    for (const { name, run, stub, message } of cases) {
      it(`toasts when ${name} fails`, () => {
        const { actions } = build();
        stub.mockReturnValueOnce(throwError(() => new Error('nope')));

        run(actions);

        expect(toastShow).toHaveBeenCalledWith(
          message,
          expect.objectContaining({ variant: 'danger' }),
        );
      });

      it(`stays quiet when ${name} succeeds`, () => {
        const { actions } = build();

        run(actions);

        expect(toastShow).not.toHaveBeenCalled();
      });
    }

    it('toasts a typed command rejection even though the stream succeeds', () => {
      const { actions } = build();
      redact.mockReturnValueOnce(
        of({
          kind: 'rejected',
          operation: 'redaction',
          failure: 'not-allowed',
          retryable: false,
        } satisfies ConversationMessageOutcome),
      );

      actions.onDelete('$1');

      expect(toastShow).toHaveBeenCalledWith(
        'Could not delete the message.',
        expect.objectContaining({ variant: 'danger' }),
      );
    });
  });

  describe('a failed message', () => {
    // Its text lives in its own row, kept by its id, never in the box: Retry and Delete act on
    // the row alone.
    it('is resent by its id on Retry, leaving the box and an edit in progress alone', () => {
      const { actions } = build();
      intent.set({ kind: 'edit', eventId: '$other' });
      draft.set('edit body');

      actions.onRetry('~!r:hs:txn-1');

      expect(retry).toHaveBeenCalledExactlyOnceWith('~!r:hs:txn-1');
      expect(setDraft).not.toHaveBeenCalled();
      expect(cancelIntent).not.toHaveBeenCalled();
      expect(submitText).not.toHaveBeenCalled();
    });

    it('goes back to the composer on Edit, through the runtime, which owns the draft', () => {
      const { actions } = build();

      actions.onEditUnsent('~!r:hs:txn-1');

      expect(toComposer).toHaveBeenCalledExactlyOnceWith('~!r:hs:txn-1');
      expect(setDraft).not.toHaveBeenCalled();
    });

    it('says so when it cannot take a message back to the composer', () => {
      const { actions } = build();
      toComposer.mockReturnValueOnce(
        of({
          kind: 'rejected',
          operation: 'cancel',
          failure: 'message-unavailable',
          retryable: false,
        }),
      );

      actions.onEditUnsent('~!r:hs:txn-1');

      expect(toastShow).toHaveBeenCalled();
    });

    it('asks to finish or cancel an edit in progress first', () => {
      const { actions } = build();
      toComposer.mockReturnValueOnce(
        of({
          kind: 'rejected',
          operation: 'cancel',
          failure: 'edit-in-progress',
          retryable: false,
        }),
      );

      actions.onEditUnsent('~!r:hs:txn-1');

      expect(toastShow).toHaveBeenCalledWith(
        'Finish or cancel your edit first.',
        expect.anything(),
      );
    });

    it('is removed on Delete without touching the box', () => {
      const { actions } = build();
      draft.set('typed since');

      actions.onDelete('~!r:hs:txn-1');

      expect(redact).toHaveBeenCalledExactlyOnceWith('~!r:hs:txn-1');
      expect(setDraft).not.toHaveBeenCalled();
    });
  });

  describe('threads and pagination', () => {
    it('shows the thread in the shell\u2019s right-hand slot', () => {
      // The thread is no longer a dialog opened for a room id — it is what the one slot is
      // showing, and the panel takes its room from the same open room the timeline renders.
      // So the room is not an argument to assert any more; what is assertable is that the
      // slot holds this thread, and (below) that nothing opens without a room at all.
      const { actions, openRoom, surfaces } = build();
      openRoom('!r:hs');

      actions.onOpenThread('$root');

      expect(surfaces.renderedSurface()).toEqual({
        kind: 'thread',
        rootEventId: '$root',
      });
    });

    it('opens a search hit in its thread, at the reply', () => {
      const { actions, openRoom, surfaces } = build();
      openRoom('!r:hs');

      actions.onSearchHitInThread({ rootEventId: '$root', eventId: '$reply' });

      expect(surfaces.renderedSurface()).toEqual({
        kind: 'thread',
        rootEventId: '$root',
        revealEventId: '$reply',
      });
    });

    it('does nothing when no room is open', () => {
      const { actions, surfaces } = build();

      actions.onOpenThread('$root');

      expect(surfaces.renderedSurface()).toBeNull();
      expect(surfaces.jumpTarget()).toBeNull();
      expect(surfaces.jumpRevision()).toBe(0);
    });

    it('paginates older history', () => {
      const { actions } = build();

      actions.loadOlder();

      expect(loadOlder).toHaveBeenCalled();
    });
  });

  describe('jumping to a message or a date', () => {
    function pending<T>() {
      const outcome = new Subject<T>();
      let stopped = false;
      return {
        source: outcome.pipe(finalize(() => (stopped = true))),
        outcome,
        stopped: () => stopped,
      };
    }

    it('shows nothing in the room switched to and stops paging the one left', () => {
      const { actions, openRoom } = build();
      openRoom('!r:hs');
      TestBed.tick();
      const event = pending<boolean>();
      const date = pending<{ kind: 'too-far' }>();
      loadEvent.mockReturnValueOnce(event.source);
      jumpToDate.mockReturnValueOnce(date.source);

      actions.onPanelJump('$pinned');
      actions.jumpToDate();
      openRoom('!other:hs');
      TestBed.tick();
      event.outcome.next(false);
      date.outcome.next({ kind: 'too-far' });

      expect(event.stopped()).toBe(true);
      expect(date.stopped()).toBe(true);
      expect(toastShow).not.toHaveBeenCalled();
    });

    it('shows nothing for an outcome that lands before the room switch is seen', () => {
      const { actions, openRoom } = build();
      openRoom('!r:hs');
      TestBed.tick();
      const event = new Subject<boolean>();
      const date = new Subject<{ kind: 'too-far' }>();
      loadEvent.mockReturnValueOnce(event);
      jumpToDate.mockReturnValueOnce(date);

      actions.onPanelJump('$pinned');
      actions.jumpToDate();
      openRoom('!other:hs');
      event.next(false);
      date.error(new Error('offline'));

      expect(toastShow).not.toHaveBeenCalled();
    });

    it('reports a jump that fails in the room still open', () => {
      const { actions, openRoom } = build();
      openRoom('!r:hs');
      TestBed.tick();
      loadEvent.mockReturnValueOnce(of(false));

      actions.onPanelJump('$pinned');
      actions.jumpToDate();

      expect(toastShow).toHaveBeenCalledWith(
        'Could not load that message.',
        expect.anything(),
      );
      expect(toastShow).toHaveBeenCalledWith(
        expect.stringContaining('further back'),
        expect.anything(),
      );
    });

    it('reveals a message the timeline reaches, with nothing left in the panel', () => {
      const { actions, surfaces, openRoom } = build();
      openRoom('!r:hs');
      TestBed.tick();
      actions.openMediaPanel();

      actions.onPanelJump('$near');

      expect(surfaces.farTarget()).toBeNull();
      expect(surfaces.renderedSurface()).toBeNull();
      expect(toastShow).not.toHaveBeenCalled();
    });

    it.each([
      ['media', (actions: MessageActionsService) => actions.openMediaPanel()],
      ['pinned', (actions: MessageActionsService) => actions.openPinnedPanel()],
    ] as const)(
      'keeps a message too far back in the %s panel, without a toast',
      (kind, open) => {
        const { actions, surfaces, openRoom } = build();
        openRoom('!r:hs');
        TestBed.tick();
        open(actions);
        loadEvent.mockReturnValueOnce(of(false));

        actions.onPanelJump('$far');

        expect(surfaces.farTarget()).toBe('$far');
        expect(surfaces.renderedSurface()).toEqual({ kind });
        expect(toastShow).not.toHaveBeenCalled();

        actions.closeFarMessage();

        expect(surfaces.farTarget()).toBeNull();
        expect(surfaces.renderedSurface()).toEqual({ kind });
      },
    );

    it('drops the far message with its panel, and with its room', () => {
      const { actions, surfaces, openRoom } = build();
      openRoom('!r:hs');
      TestBed.tick();
      actions.openMediaPanel();
      loadEvent.mockReturnValue(of(false));

      actions.onPanelJump('$far');
      actions.openPinnedPanel();
      expect(surfaces.farTarget()).toBeNull();

      actions.onPanelJump('$far');
      surfaces.transition({ kind: 'clear' });
      TestBed.tick();
      actions.openPinnedPanel();
      expect(surfaces.farTarget()).toBeNull();

      actions.onPanelJump('$far');
      openRoom('!other:hs');
      expect(surfaces.farTarget()).toBeNull();
      loadEvent.mockReset().mockImplementation(() => of(true));
    });

    it('sets no far message once the room has changed during the jump', () => {
      const { actions, surfaces, openRoom } = build();
      openRoom('!r:hs');
      TestBed.tick();
      actions.openMediaPanel();
      const event = new Subject<boolean>();
      loadEvent.mockReturnValueOnce(event);

      actions.onPanelJump('$far');
      openRoom('!other:hs');
      event.next(false);

      expect(surfaces.farTarget()).toBeNull();
      expect(toastShow).not.toHaveBeenCalled();
    });

    it('reports a failed jump from search, which shows messages in context itself', () => {
      const { actions, surfaces, openRoom } = build();
      openRoom('!r:hs');
      TestBed.tick();
      actions.openMessageSearch();
      loadEvent.mockReturnValueOnce(of(false));

      actions.onPanelJump('$far');

      expect(surfaces.farTarget()).toBeNull();
      expect(toastShow).toHaveBeenCalledWith(
        'Could not load that message.',
        expect.anything(),
      );
    });

    it('reports a failed jump whose panel was replaced meanwhile', () => {
      const { actions, surfaces, openRoom } = build();
      openRoom('!r:hs');
      TestBed.tick();
      actions.openMediaPanel();
      const event = new Subject<boolean>();
      loadEvent.mockReturnValueOnce(event);

      actions.onPanelJump('$far');
      actions.openPinnedPanel();
      event.next(false);

      expect(surfaces.farTarget()).toBeNull();
      expect(toastShow).toHaveBeenCalledWith(
        'Could not load that message.',
        expect.anything(),
      );
    });
  });

  describe('uploading attachments', () => {
    it('reports progress for the newest batch only, ignoring a superseded batch', () => {
      const { actions } = build();
      const first = new Subject<MediaTransferEvent>();
      const second = new Subject<MediaTransferEvent>();
      mediaSend.mockReturnValueOnce(first).mockReturnValueOnce(second);
      const item = (id: string) => ({
        id,
        file: new File(['x'], `${id}.png`),
        media: {} as never,
      });

      actions.onSendMedia({
        items: [item('a')],
        caption: '',
        onOutcomes: vi.fn(),
      });
      actions.onSendMedia({
        items: [item('b')],
        caption: '',
        onOutcomes: vi.fn(),
      });
      first.next({ kind: 'progress', phase: 'uploading', fraction: 0.9 });
      expect(actions.uploadProgress()).toEqual({
        index: 1,
        total: 1,
        fraction: 0,
      });

      second.next({ kind: 'progress', phase: 'uploading', fraction: 0.5 });
      first.next({ kind: 'sent', eventId: '$a' });
      first.complete();

      expect(actions.uploadProgress()).toEqual({
        index: 1,
        total: 1,
        fraction: 0.5,
      });
    });
  });

  it('drops an in-flight action when the page is destroyed', () => {
    // Every method here pipes through takeUntilDestroyed(destroyRef), which is only
    // correct because the service is page-provided — a root-provided one would keep the
    // subscription alive past teardown and toast into a dead page. Emitting the failure
    // AFTER destroy is what tells the two apart.
    const { actions, destroy } = build();
    const pending = new Subject<void>();
    redact.mockReturnValueOnce(pending.asObservable() as never);

    actions.onDelete('$1');
    destroy();
    pending.error(new Error('too late'));

    expect(toastShow).not.toHaveBeenCalled();
  });
});
