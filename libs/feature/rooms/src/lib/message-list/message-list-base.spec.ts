import { ChangeDetectionStrategy, Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ConversationRuntime,
  type MessageView,
  type ThreadSummary,
} from '@trinity/data-access/timeline';
import { MessageListBase } from './message-list-base';
import { type MatrixLinkClick } from '../matrix-link/matrix-link.directive';
import { newestMessageReaders } from './message-row-model';
import { TrnFileDropDirective } from '../shared/file-drop.directive';
import {
  ConversationComposeStub,
  ConversationMessagesStub,
} from '../testing/conversation-timeline.stub';
import { provideRoomMessageListCommands } from './message-list-commands';

let compose: ConversationComposeStub;

beforeEach(() => {
  compose = new ConversationComposeStub();
  TestBed.overrideProvider(ConversationRuntime, {
    useValue: { compose, messages: new ConversationMessagesStub(compose) },
  });
  TestBed.configureTestingModule({
    providers: [provideRoomMessageListCommands()],
  });
});

/**
 * A concrete list with no scroll strategy of its own, so what is exercised here is the
 * base's own effects rather than a subclass's anchoring/backfill work.
 */
@Component({
  selector: 'trn-test-message-list',
  template: '<div #scroll></div>',
  changeDetection: ChangeDetectionStrategy.OnPush,
  // The base injects it, so every list must carry it — a subclass that forgets loses
  // drag-and-drop, and this stub standing in for one has to be honest about that.
  hostDirectives: [
    { directive: TrnFileDropDirective, inputs: [], outputs: [] },
  ],
})
class TestMessageListComponent extends MessageListBase {
  override jumpTo(): void {
    // No scroll container to jump within.
  }
  protected override unreadIsBelowWindow(): boolean {
    return false;
  }
}

function msg(id: string): MessageView {
  return {
    id,
    key: id,
    senderId: '@a:hs',
    senderName: 'Alice',
    senderInitial: 'A',
    senderAvatarMxc: null,
    body: `body ${id}`,
    html: null,
    timestamp: 1000,
    isOwn: false,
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
  };
}

/**
 * A controllable frame queue. jsdom has no rAF, and what this spec is about is exactly
 * which scheduled frames survive to run — so the stub hands back real handles and
 * honours the cancellation.
 */
function stubFrames() {
  let nextHandle = 1;
  const pending = new Map<number, FrameRequestCallback>();
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    const handle = nextHandle++;
    pending.set(handle, cb);
    return handle;
  });
  vi.stubGlobal('cancelAnimationFrame', (handle: number) => {
    pending.delete(handle);
  });
  return {
    flush: () => {
      const due = Array.from(pending.values());
      pending.clear();
      for (const cb of due) {
        cb(0);
      }
    },
  };
}

/** Spy on the (protected) measurement the deferred frame performs. */
function spyOnMeasure(cmp: TestMessageListComponent) {
  return vi.spyOn(
    cmp as unknown as { updateJumpToUnread: () => void },
    'updateJumpToUnread',
  );
}

describe('MessageListBase jump-to-unread scheduling', () => {
  afterEach(() => vi.unstubAllGlobals());

  // A detached fixture (not render()) so the only change detection is the explicit
  // detectChanges() below — this is a timing test.
  function create() {
    const fixture = TestBed.createComponent(TestMessageListComponent);
    fixture.componentRef.setInput('firstUnreadId', '$b');
    fixture.componentRef.setInput('messages', [msg('$a')]);
    fixture.detectChanges();
    return fixture;
  }

  // The effect depends on messages(), so a burst of sync ticks between two frames used
  // to queue one forced-layout measurement (scrollTop/clientHeight/offsetTop) per tick,
  // on the hottest surface in the app, each computing the same answer.
  it('measures once for a burst of timeline ticks', () => {
    const frames = stubFrames();
    const fixture = create();
    frames.flush();
    const measure = spyOnMeasure(fixture.componentInstance);

    for (const messages of [
      [msg('$a'), msg('$b')],
      [msg('$a'), msg('$b'), msg('$c')],
      [msg('$a'), msg('$b'), msg('$c'), msg('$d')],
    ]) {
      fixture.componentRef.setInput('messages', messages);
      fixture.detectChanges();
    }
    frames.flush();

    expect(measure).toHaveBeenCalledTimes(1);
  });

  it('still measures on the next frame after the timeline changes', () => {
    const frames = stubFrames();
    const fixture = create();
    frames.flush();
    const measure = spyOnMeasure(fixture.componentInstance);

    fixture.componentRef.setInput('messages', [msg('$a'), msg('$b')]);
    fixture.detectChanges();
    expect(measure).not.toHaveBeenCalled(); // deferred, so the row is laid out first

    frames.flush();

    expect(measure).toHaveBeenCalledTimes(1);
  });

  it('drops the pending frame when the list is destroyed', () => {
    const frames = stubFrames();
    const fixture = create();
    frames.flush();
    const measure = spyOnMeasure(fixture.componentInstance);

    fixture.componentRef.setInput('messages', [msg('$a'), msg('$b')]);
    fixture.detectChanges();
    fixture.destroy();
    frames.flush();

    expect(measure).not.toHaveBeenCalled();
  });
});

describe('MessageListBase batch caption routing', () => {
  it('sends a batch caption plainly, even when an edit is in progress', async () => {
    // The caption was typed before an upload that can take minutes. `onSubmit` routes by the
    // composer's CURRENT state, so putting it through there would apply it as the edit the
    // user has started since — rewriting a message already visible in the room.
    const fixture = TestBed.createComponent(TestMessageListComponent);
    fixture.componentRef.setInput('messages', [msg('$a')]);
    fixture.detectChanges();
    const cmp = fixture.componentInstance;
    const sent: string[] = [];
    const submitted: string[] = [];
    cmp.sendCaption.subscribe((e) => sent.push(e.body));
    cmp.send.subscribe((e) => submitted.push(e.body));

    cmp.startEdit({ ...msg('$a'), showHeader: true });
    cmp['onBatchCaption']({ text: 'check these out', mentions: [] });

    expect(sent).toEqual(['check these out']);
    expect(cmp.editingId()).toBe('$a'); // and the edit the user is writing is untouched

    // Same for a reply started while the files were going out.
    cmp.cancelEdit();
    cmp.startReply({ ...msg('$a'), showHeader: true });
    cmp['onBatchCaption']({ text: 'and these', mentions: [] });

    expect(sent).toEqual(['check these out', 'and these']);
    expect(submitted).toEqual([]); // `send` is routed by what the composer holds now
  });

  it('does not forward another text submit while Conversation delivery is active', () => {
    const fixture = TestBed.createComponent(TestMessageListComponent);
    fixture.detectChanges();
    const sent: string[] = [];
    fixture.componentInstance.send.subscribe(({ body }) => sent.push(body));
    compose.setSending(true);

    fixture.componentInstance['onSubmit']({
      text: 'duplicate',
      mentions: [],
    });

    expect(sent).toEqual([]);
  });
});

describe('MessageListBase read receipts', () => {
  it('reports only the readers of the newest message', () => {
    const reader = (name: string) => ({
      userId: `@${name}:hs`,
      name,
      initial: name[0],
      avatarMxc: null,
    });
    const fixture = TestBed.createComponent(TestMessageListComponent);
    fixture.componentRef.setInput('messages', [
      { ...msg('$older'), readReceipts: [reader('stopped')] },
      { ...msg('$newest'), readReceipts: [reader('caught-up')] },
    ]);

    expect(
      fixture.componentInstance.latestReceipts().map((r) => r.name),
    ).toEqual(['caught-up']);
  });
});

describe('MessageListBase read receipts past a system line', () => {
  it('keeps the readers of the newest message when a system line follows it', () => {
    const rows = [
      {
        ...msg('$newest'),
        readReceipts: [
          { userId: '@b:hs', name: 'Bob', initial: 'B', avatarMxc: null },
        ],
      },
      { ...msg('$join'), kind: 'event', readReceipts: [] },
    ] as never as Parameters<typeof newestMessageReaders>[0];

    expect(newestMessageReaders(rows).map((r) => r.name)).toEqual(['Bob']);
  });
});

describe('MessageListBase thread connectors', () => {
  it('connects intervening rows only as far as the last thread in each sender group', () => {
    const fixture = TestBed.createComponent(TestMessageListComponent);
    fixture.componentRef.setInput('messages', [
      msg('$a'),
      msg('$b'),
      msg('$c'),
      msg('$d'),
      msg('$after'),
      { ...msg('$other'), senderId: '@b:hs' },
      { ...msg('$other-thread'), senderId: '@b:hs' },
    ]);
    const summary: ThreadSummary = {
      rootEventId: '$b',
      rootPreview: 'root',
      rootSenderName: 'Alice',
      replyCount: 1,
      latestReplyTs: 1000,
      latestActivityTs: 1000,
      latestReplyPreview: 'reply',
      latestReplySenderName: 'Bob',
      participants: [],
      rootShield: null,
      latestReplyShield: null,
      unreadCount: 0,
      highlight: false,
    };
    fixture.componentRef.setInput('threadSummaries', {
      $b: summary,
      $d: { ...summary, rootEventId: '$d' },
      '$other-thread': { ...summary, rootEventId: '$other-thread' },
    });
    fixture.detectChanges();
    expect(
      [...fixture.componentInstance.threadContinuationIds()].sort(),
    ).toEqual(['$a', '$b', '$c', '$other']);

    // Removing the final thread shortens the connector; it cannot leak to later rows.
    fixture.componentRef.setInput('threadSummaries', { $b: summary });
    fixture.detectChanges();
    expect([...fixture.componentInstance.threadContinuationIds()]).toEqual([
      '$a',
    ]);
    fixture.componentRef.setInput('threadSummaries', {});
    fixture.detectChanges();
    expect(fixture.componentInstance.threadContinuationIds().size).toBe(0);
  });
});

describe('MessageListBase system runs', () => {
  const event = (id: string): MessageView => ({ ...msg(id), kind: 'event' });

  function create(firstUnreadId: string | null = null) {
    const fixture = TestBed.createComponent(TestMessageListComponent);
    fixture.componentRef.setInput('roomId', '!a:hs');
    fixture.componentRef.setInput('firstUnreadId', firstUnreadId);
    fixture.componentRef.setInput('messages', [
      msg('m1'),
      event('e1'),
      event('e2'),
      event('e3'),
      msg('m2'),
    ]);
    fixture.detectChanges();
    return fixture;
  }

  it('renders adjacent system lines as one group row and maps members to it', () => {
    const list = create().componentInstance;
    expect(list.rows().map((r) => r.id)).toEqual(['m1', 'group:e3', 'm2']);
    expect(list.runOf().get('e2')).toBe('group:e3');
  });

  it('expands and collapses a group', () => {
    const list = create().componentInstance;
    list.toggleRun('group:e3');
    expect(list.expandedRuns().has('group:e3')).toBe(true);
    list.toggleRun('group:e3');
    expect(list.expandedRuns().has('group:e3')).toBe(false);
  });

  it('reveals an event hidden in a collapsed group', () => {
    const list = create().componentInstance;
    expect(list.revealEvent('e2')).toBe('group:e3');
    expect(list.expandedRuns().has('group:e3')).toBe(true);
    expect(list.revealEvent('m1')).toBe('m1');
  });

  it('places the unread divider on the group the first unread event starts', () => {
    const list = create('e2').componentInstance;
    expect(list.rows().map((r) => r.id)).toEqual([
      'm1',
      'e1',
      'group:e3',
      'm2',
    ]);
    expect(list.unreadRowId()).toBe('group:e3');
  });

  it('forgets expanded groups on a room switch', () => {
    const fixture = create();
    fixture.componentInstance.toggleRun('group:e3');
    fixture.componentRef.setInput('roomId', '!b:hs');
    fixture.detectChanges();
    expect(fixture.componentInstance.expandedRuns().size).toBe(0);
  });
});

describe('MessageListBase host hooks', () => {
  /** A host composer standing in for the list's own (the thread panel's). */
  function hostComposer() {
    return {
      insertQuote: vi.fn(),
      stageFiles: vi.fn(),
      insertMention: vi.fn(),
    };
  }

  /** A real file drag on the list's host element; jsdom has no DragEvent or DataTransfer. */
  function dropFiles(host: HTMLElement, files: File[]): Event {
    const event = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'dataTransfer', {
      value: { types: ['Files'], files, dropEffect: 'none' },
    });
    host.dispatchEvent(event);
    return event;
  }

  it('hands a quote to the host composer instead of its own, ending the edit', () => {
    const fixture = TestBed.createComponent(TestMessageListComponent);
    const host = hostComposer();
    fixture.componentRef.setInput('composerHost', host);
    fixture.componentRef.setInput('messages', [msg('$a')]);
    fixture.detectChanges();
    const cmp = fixture.componentInstance;
    cmp.startEdit({ ...msg('$a'), showHeader: true });

    cmp.startQuote({ ...msg('$a'), showHeader: true });

    expect(host.insertQuote).toHaveBeenCalledExactlyOnceWith('> body $a\n\n');
    expect(cmp.editingId()).toBeNull();
  });

  /** A list showing `$a`, and the click its `matrixLink` output carries for a sender click on it. */
  function senderClick(
    options: {
      host?: ReturnType<typeof hostComposer>;
      isOwn?: boolean;
      postUnavailableReason?: string;
    } = {},
  ) {
    const fixture = TestBed.createComponent(TestMessageListComponent);
    fixture.componentRef.setInput(
      'postUnavailableReason',
      options.postUnavailableReason ?? null,
    );
    if (options.host)
      fixture.componentRef.setInput('composerHost', options.host);
    fixture.componentRef.setInput('messages', [msg('$a')]);
    fixture.detectChanges();
    const cmp = fixture.componentInstance;
    const emitted: MatrixLinkClick[] = [];
    cmp.matrixLink.subscribe((click) => emitted.push(click));
    const anchor = document.createElement('button');
    const row = {
      ...msg('$a'),
      showHeader: true,
      isOwn: options.isOwn ?? false,
    };

    cmp.onSenderClick(row, anchor);

    return { click: emitted[0], anchor, row };
  }

  it('routes a sender click as a user link anchored to the clicked element', () => {
    const { click, anchor, row } = senderClick();

    expect(click.target).toEqual({ kind: 'user', userId: row.senderId });
    expect(click.anchor).toBe(anchor);
  });

  it('lets the card mention the sender in the composer the list writes to', () => {
    const host = hostComposer();
    const { click, row } = senderClick({ host });

    click.mention?.();

    expect(host.insertMention).toHaveBeenCalledExactlyOnceWith({
      userId: row.senderId,
      roomDisplayName: row.senderName,
      roomAvatarMxc: row.senderAvatarMxc,
      roomInitial: row.senderInitial,
    });
  });

  it('offers no mention without a composer to write it into', () => {
    expect(senderClick().click.mention).toBeUndefined();
  });

  it('offers no mention where the viewer cannot post, though the composer is mounted', () => {
    const { click } = senderClick({
      host: hostComposer(),
      postUnavailableReason: 'Only admins can post here.',
    });
    expect(click.mention).toBeUndefined();
  });

  it('offers no mention of yourself', () => {
    const { click } = senderClick({ host: hostComposer(), isOwn: true });
    expect(click.mention).toBeUndefined();
  });

  it('stages files dropped on the list into the host composer', () => {
    const fixture = TestBed.createComponent(TestMessageListComponent);
    const host = hostComposer();
    fixture.componentRef.setInput('composerHost', host);
    fixture.detectChanges();
    const file = new File(['x'], 'a.png', { type: 'image/png' });

    const event = dropFiles(fixture.nativeElement as HTMLElement, [file]);

    expect(event.defaultPrevented).toBe(true);
    expect(host.stageFiles).toHaveBeenCalledExactlyOnceWith([file]);
  });

  // Nothing can take the file, but the tab must not navigate away to open it either.
  it('keeps a file drop with no composer from leaving the app, offering nothing', () => {
    const fixture = TestBed.createComponent(TestMessageListComponent);
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    const drop = fixture.debugElement.injector.get(TrnFileDropDirective);
    const dropped: (readonly File[])[] = [];
    drop.filesDropped.subscribe((files) => dropped.push(files));
    const enter = new Event('dragenter', { bubbles: true, cancelable: true });
    Object.defineProperty(enter, 'dataTransfer', {
      value: { types: ['Files'], files: [], dropEffect: 'none' },
    });
    host.dispatchEvent(enter);
    expect(drop.active()).toBe(false);

    const event = dropFiles(host, [
      new File(['x'], 'a.png', { type: 'image/png' }),
    ]);

    expect(event.defaultPrevented).toBe(true);
    expect(drop.active()).toBe(false);
    expect(dropped).toEqual([]);
  });

  it('resets per-conversation state when resetKey changes, keeping roomId', () => {
    const fixture = TestBed.createComponent(TestMessageListComponent);
    fixture.componentRef.setInput('roomId', '!a:hs');
    fixture.componentRef.setInput('resetKey', '$root1');
    fixture.componentRef.setInput('messages', [
      msg('m1'),
      { ...msg('e1'), kind: 'event' },
      { ...msg('e2'), kind: 'event' },
    ]);
    fixture.detectChanges();
    const cmp = fixture.componentInstance;
    cmp.toggleRun('group:e2');
    expect(cmp.expandedRuns().size).toBe(1);

    fixture.componentRef.setInput('resetKey', '$root2');
    fixture.detectChanges();

    expect(cmp.expandedRuns().size).toBe(0);
    expect(cmp.roomId()).toBe('!a:hs');
  });
});

describe('MessageListBase reply banner', () => {
  it('names the sender of the message being replied to', () => {
    const fixture = TestBed.createComponent(TestMessageListComponent);
    fixture.componentRef.setInput('messages', [msg('$a')]);
    fixture.detectChanges();

    compose.beginReply('$a');

    expect(fixture.componentInstance.replyingToName()).toBe(
      msg('$a').senderName,
    );
  });

  it('still says a reply is on when its message is not loaded', () => {
    // A room's history is released while it is left, but its reply is kept for the return.
    const fixture = TestBed.createComponent(TestMessageListComponent);
    fixture.componentRef.setInput('messages', [msg('$a')]);
    fixture.detectChanges();

    compose.beginReply('$older');

    expect(fixture.componentInstance.replyingToName()).toBe(
      'an earlier message',
    );
  });

  it('shows no reply when none is on', () => {
    const fixture = TestBed.createComponent(TestMessageListComponent);
    fixture.componentRef.setInput('messages', [msg('$a')]);
    fixture.detectChanges();

    expect(fixture.componentInstance.replyingToName()).toBe('');
  });
});
