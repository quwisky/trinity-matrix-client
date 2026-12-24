import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { render } from '@trinity/testing';
import {
  ConversationRuntime,
  type ContextOutcome,
  type MessageView,
} from '@trinity/data-access/timeline';
import { DateTimeFormatService } from '@trinity/platform-native';
import { Observable, Subject, of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ConversationComposeStub,
  ConversationMessagesStub,
} from '../testing/conversation-timeline.stub';
import { messageView } from '../testing/message-view.fixture';
import { MessageListComponent } from '../message-list/message-list.component';
import { MessageContextComponent } from './message-context.component';

/** What the loaded controller is in this spec: a stub the current test builds. */
let controller: object;

vi.mock('@trinity/data-access/timeline', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@trinity/data-access/timeline')>()),
  loadConversationContext: () =>
    Promise.resolve(
      class {
        constructor() {
          return controller;
        }
      },
    ),
}));

const TARGET_TS = Date.UTC(2024, 2, 5, 12);

function window(): MessageView[] {
  return [
    messageView({
      id: '$before',
      body: 'before',
      timestamp: TARGET_TS - 60_000,
    }),
    messageView({
      id: '$target',
      body: 'target',
      timestamp: TARGET_TS,
      reactions: [{ key: '👍', count: 1, reacted: false, reactors: ['@b:hs'] }],
    }),
    messageView({ id: '$after', body: 'after', timestamp: TARGET_TS + 60_000 }),
  ];
}

async function build(
  opens: (eventId: string) => Observable<ContextOutcome> = () =>
    of({ kind: 'opened' }),
  inputs: { canOpenInRoom?: boolean } = {},
) {
  const messages = signal<readonly MessageView[]>([]);
  const targetId = signal<string | null>(null);
  const canLoadNewer = signal(false);
  const context = {
    open: vi.fn<(eventId: string) => Observable<ContextOutcome>>(),
    close: vi.fn(),
    messages: messages.asReadonly(),
    targetId: targetId.asReadonly(),
    canLoadOlder: signal(false).asReadonly(),
    canLoadNewer: canLoadNewer.asReadonly(),
    loading: signal(false).asReadonly(),
    loadOlder: vi.fn(() => of(undefined)),
    loadNewer: vi.fn((): Observable<void> => of(undefined)),
  };
  // An opened window fills the projection the way the controller does.
  context.open.mockImplementation((eventId: string) => {
    const outcome = opens(eventId);
    return new Observable<ContextOutcome>((subscriber) =>
      outcome.subscribe({
        next: (value) => {
          if (value.kind === 'opened') {
            messages.set(window());
            targetId.set(eventId);
          }
          subscriber.next(value);
        },
        complete: () => subscriber.complete(),
      }),
    );
  });
  const compose = new ConversationComposeStub();
  controller = context;

  const rendered = await render(MessageContextComponent, {
    inputs: {
      roomId: '!r:hs',
      eventId: '$target',
      backLabel: 'Back to search',
      ...inputs,
    },
    providers: [
      {
        provide: ConversationRuntime,
        useValue: {
          compose,
          messages: new ConversationMessagesStub(compose),
          timeline: { rawEvent: vi.fn(() => null), roomVia: vi.fn(() => []) },
        },
      },
    ],
  });
  const back = vi.fn();
  const openInRoom = vi.fn();
  rendered.fixture.componentInstance.back.subscribe(back);
  rendered.fixture.componentInstance.openInRoom.subscribe(openInRoom);
  await rendered.fixture.whenStable();
  return { ...rendered, context, canLoadNewer, back, openInRoom };
}

describe('MessageContextComponent', () => {
  // jsdom has no layout; the list's jump scrolls the target row into view.
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
  });
  afterEach(() => {
    delete (Element.prototype as Partial<Element>).scrollIntoView;
  });

  it('opens the context for its event, and again when the event changes', async () => {
    const { fixture, context } = await build();

    expect(context.open).toHaveBeenCalledWith('$target');

    fixture.componentRef.setInput('eventId', '$after');
    await fixture.whenStable();

    expect(context.open).toHaveBeenLastCalledWith('$after');
    expect(context.open).toHaveBeenCalledTimes(2);
  });

  it('renders the window with the target as the jump target', async () => {
    const { fixture, getByText, getByRole } = await build();

    const list = fixture.debugElement.query(By.directive(MessageListComponent))
      .componentInstance as MessageListComponent;
    expect(list.jumpToId()).toBe('$target');
    expect(list.resetKey()).toBe('$target');
    expect(getByText('before')).toBeTruthy();
    expect(getByText('after')).toBeTruthy();
    expect(getByRole('heading', { name: /^Message in context/ })).toBeTruthy();
    const day = TestBed.inject(DateTimeFormatService).dateOnly(TARGET_TS);
    expect(getByText(day)).toBeTruthy();
  });

  it.each([
    ['not-found', 'This message is no longer available.'],
    ['forbidden', "You can't read this part of the room."],
    [
      'suspended',
      "Your account is suspended, so you can't do that. Contact your server's administrator.",
    ],
    ['unreadable', "This message can't be shown on this device."],
    ['failed', 'Could not load this message.'],
  ] as const)('shows the %s failure', async (kind, copy) => {
    const { getByText, container, queryByRole } = await build(() =>
      of({ kind }),
    );

    expect(getByText(copy)).toBeTruthy();
    expect(container.querySelector('trn-side-panel-empty')).not.toBeNull();
    expect(container.querySelector('trn-message-list')).toBeNull();
    expect(queryByRole('button', { name: 'Open in room' })).toBeNull();
    expect(queryByRole('button', { name: 'Try again' }) !== null).toBe(
      kind === 'failed',
    );
  });

  it('opens the message again on Try again', async () => {
    let attempts = 0;
    const { getByRole, getByText, context, fixture } = await build(() =>
      of(attempts++ === 0 ? { kind: 'failed' } : { kind: 'opened' }),
    );

    getByRole('button', { name: 'Try again' }).click();
    await fixture.whenStable();

    expect(context.open).toHaveBeenCalledTimes(2);
    expect(context.open).toHaveBeenLastCalledWith('$target');
    expect(getByText('before')).toBeTruthy();
  });

  it('closes the window and goes back on Back to search', async () => {
    const { getByRole, context, back } = await build();

    getByRole('button', { name: 'Back to search' }).click();

    expect(context.close).toHaveBeenCalled();
    expect(back).toHaveBeenCalledTimes(1);
  });

  it('asks to open the message in the room', async () => {
    const { getByRole, openInRoom } = await build();

    getByRole('button', { name: 'Open in room' }).click();

    expect(openInRoom).toHaveBeenCalledWith('$target');
  });

  it('offers no way into the room where the host rules it out', async () => {
    const { getByText, queryByRole } = await build(undefined, {
      canOpenInRoom: false,
    });

    expect(getByText('target')).toBeTruthy();
    expect(queryByRole('button', { name: 'Open in room' })).toBeNull();
  });

  it('passes on a Matrix link followed in a message', async () => {
    const { fixture } = await build();
    const links: unknown[] = [];
    fixture.componentInstance.matrixLink.subscribe((link) => links.push(link));
    const list = fixture.debugElement.query(By.directive(MessageListComponent))
      .componentInstance as MessageListComponent;
    const link = { target: { kind: 'invalid' as const } };

    list.matrixLink.emit(link);

    expect(links).toEqual([link]);
  });

  it('offers no composer and no row actions', async () => {
    const { container, getByRole } = await build();

    expect(container.querySelector('trn-message-composer')).toBeNull();
    expect(container.querySelector('trn-message-toolbar')).toBeNull();
    // A row with actions is a tab stop that opens its menu.
    expect(container.querySelector('[tabindex="0"].msg')).toBeNull();
    expect(getByRole('button', { name: /👍/ }).hasAttribute('disabled')).toBe(
      true,
    );
  });

  it('keeps the window and pages again after a failed page', async () => {
    const { fixture, context, getByText } = await build();
    context.loadOlder.mockReturnValue(throwError(() => new Error('offline')));
    const list = fixture.debugElement.query(By.directive(MessageListComponent))
      .componentInstance as MessageListComponent;

    list.loadOlder.emit();
    list.loadOlder.emit();
    await fixture.whenStable();

    expect(context.loadOlder).toHaveBeenCalledTimes(2);
    expect(getByText('before')).toBeTruthy();
  });

  it('loads newer messages while there are more, one page at a time', async () => {
    const { fixture, context, canLoadNewer, queryByRole, getByRole } =
      await build();
    expect(queryByRole('button', { name: 'Load newer messages' })).toBeNull();

    canLoadNewer.set(true);
    await fixture.whenStable();
    const page = new Subject<void>();
    context.loadNewer.mockReturnValue(page);
    const button = getByRole('button', { name: 'Load newer messages' });
    button.click();
    await fixture.whenStable();

    expect(context.loadNewer).toHaveBeenCalledTimes(1);
    expect(button.hasAttribute('disabled')).toBe(true);

    page.complete();
    await fixture.whenStable();
    expect(button.hasAttribute('disabled')).toBe(false);
  });

  it('shows the panel loading state while the message opens', async () => {
    const { getByRole, queryByText } = await build(() => new Subject());

    expect(getByRole('group', { name: 'Loading message' })).toBeTruthy();
    expect(queryByText('before')).toBeNull();
  });
});
