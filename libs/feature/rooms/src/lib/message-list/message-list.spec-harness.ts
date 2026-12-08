// Shared fixtures and DOM helpers for the message-list.component specs.
import { render } from '@trinity/testing';
import { MockComponent } from 'ng-mocks';
import { type MessageView } from '@trinity/data-access/timeline';
import { MessageComposerComponent } from '../message-composer/message-composer.component';
import { MessageListComponent } from './message-list.component';
import { messageView } from '../testing/message-view.fixture';

export function msg(
  id: string,
  senderId: string,
  senderName: string,
  ts: number,
): MessageView {
  return messageView({
    id,
    senderId,
    senderName,
    senderInitial: senderName[0],
    body: `body ${id}`,
    timestamp: ts,
  });
}

// Row height defaults to the 64px estimate here — the ResizeObserver stub in
// test-setup measures nothing, so every row is estimated. With ~800px overscan and
// jsdom's 0-height viewport, the window is a handful of rows regardless.
export const EST = 64;

/** `notAtBottom` drives the jump pill and is protected (template-only); read it
 * through a narrow view rather than widening the component's API for a test. */
export const notAtBottom = (cmp: MessageListComponent): boolean =>
  (cmp as unknown as { notAtBottom: () => boolean }).notAtBottom();

// Render the windowed list with the heavy composer child mocked away; the
// MessageRowComponent stays real because the tests assert its rendered DOM
// (`.msg`, `data-mid`, the flash class).
export function renderList(
  inputs: Partial<{
    messages: MessageView[];
    roomId: string;
    jumpToId: string;
    jumpToNonce: number;
    canLoadOlder: boolean;
    windowed: boolean;
    introShown: boolean;
  }> = {},
) {
  return render(MessageListComponent, {
    inputs,
    imports: [MockComponent(MessageComposerComponent)],
  });
}

export function many(n: number) {
  return Array.from({ length: n }, (_, i) =>
    msg(`$${i}`, '@a:hs', 'A', 1000 + i * 10_000),
  );
}

// Reach the controllable ResizeObserver from test-setup so tests can fire resizes.
export interface TestRO {
  observed: Set<Element>;
  emit(entries: ResizeObserverEntry[]): void;
}
export function rowObserver(): TestRO {
  const ro = (
    ResizeObserver as unknown as { instances: TestRO[] }
  ).instances.find((o) => [...o.observed].some((el) => el.matches?.('.msg')));
  if (!ro) {
    throw new Error('row ResizeObserver not found');
  }
  return ro;
}
export function resizeEntry(
  target: Element,
  height: number,
): ResizeObserverEntry {
  return {
    target,
    borderBoxSize: [{ blockSize: height, inlineSize: 0 }],
    contentRect: { height } as DOMRectReadOnly,
  } as unknown as ResizeObserverEntry;
}
export const rect = (top: number, bottom = top): DOMRect =>
  ({ top, bottom }) as unknown as DOMRect;
