import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { lastInputTarget } from '@trinity/components/overlay';
import { render, fireEvent } from '@trinity/testing';
import {
  ConversationRuntime,
  type PinnedMessageView,
} from '@trinity/data-access/timeline';
import { MockComponent } from 'ng-mocks';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { MessageContextComponent } from '../message-context/message-context.component';
import { PinnedMessagesPanelComponent } from './pinned-messages-panel.component';

function pin(over: Partial<PinnedMessageView> = {}): PinnedMessageView {
  return {
    id: '$a',
    status: 'loaded',
    sender: '@a:hs',
    senderName: 'Alice',
    senderAvatarMxc: null,
    body: 'hello world',
    ts: 0,
    shield: null,
    ...over,
  };
}

/**
 * Render the panel with a stubbed exact-Conversation pins child, capturing what it
 * announces. The panel reads the live projection directly, so the signals ARE the
 * inputs — there is nothing to thread in.
 * It is presentational: `selected` / `dismissed` are the whole contract with the host.
 */
async function renderPanel(
  options: {
    pinned?: PinnedMessageView[];
    canPin?: boolean;
    farTarget?: string | null;
  } = {},
) {
  const retryFailed = vi.fn();
  const selected: string[] = [];
  let dismissals = 0;
  const unpin = vi.fn(() =>
    of({ kind: 'applied' as const, operation: 'unpin' as const }),
  );
  let farTargetClosed = 0;
  // The view has its own spec; here only its inputs and outputs matter.
  TestBed.overrideComponent(PinnedMessagesPanelComponent, {
    remove: { imports: [MessageContextComponent] },
    add: { imports: [MockComponent(MessageContextComponent)] },
  });
  const { fixture, container } = await render(PinnedMessagesPanelComponent, {
    inputs: { roomId: '!r:hs', farTarget: options.farTarget ?? null },
    on: {
      farTargetClosed: () => {
        farTargetClosed += 1;
      },
      selected: (eventId: string) => selected.push(eventId),
      dismissed: () => {
        dismissals += 1;
      },
    },
    providers: [
      {
        provide: ConversationRuntime,
        useValue: {
          pins: {
            messages: signal(options.pinned ?? []).asReadonly(),
            canMutate: signal(options.canPin ?? true).asReadonly(),
            unpin,
            retryFailed,
          },
        },
      },
    ],
  });
  return {
    fixture,
    container,
    selected,
    unpin,
    retryFailed,
    dismissals: () => dismissals,
    farTargetClosed: () => farTargetClosed,
    contextView: () =>
      fixture.debugElement.query(By.directive(MessageContextComponent)),
  };
}

/** The row buttons, identified by the aria-label the template builds. */
function jumpButton(container: HTMLElement, senderName: string) {
  return container.querySelector<HTMLButtonElement>(
    `[aria-label="Jump to pinned message from ${senderName}"]`,
  );
}
function unpinButton(container: HTMLElement, senderName: string) {
  return container.querySelector<HTMLButtonElement>(
    `[aria-label="Unpin message from ${senderName}"]`,
  );
}

describe('PinnedMessagesPanelComponent', () => {
  // Closing the panel or replacing it with another destroys it; the CDK's input-modality
  // detector kept the pressed row, and through it the whole detached panel.
  it('lets go of the last pressed element inside it when it goes', async () => {
    const { fixture, container } = await renderPanel({ pinned: [pin()] });
    const row = jumpButton(container, 'Alice') as HTMLElement;
    const last = () => TestBed.runInInjectionContext(lastInputTarget);
    row.dispatchEvent(
      new MouseEvent('mousedown', { bubbles: true, buttons: 1, detail: 1 }),
    );
    expect(last()).toBe(row);

    fixture.destroy();

    expect(last()).toBeNull();
  });

  it('retries failed pins when the panel opens', async () => {
    const { retryFailed } = await renderPanel();

    expect(retryFailed).toHaveBeenCalledTimes(1);
  });

  it('tells the reader a failed pin could not be loaded', async () => {
    const { container } = await renderPanel({
      pinned: [
        pin({
          id: '$p',
          status: 'failed',
          sender: '',
          senderName: '',
          body: '',
        }),
      ],
    });

    expect(
      container.querySelector('[data-testid="pinned-failed"]')?.textContent,
    ).toContain('This pinned message couldn’t load.');
  });

  it('retries a failed pin from its own Try again button', async () => {
    const { container, retryFailed } = await renderPanel({
      pinned: [
        pin({
          id: '$p',
          status: 'failed',
          sender: '',
          senderName: '',
          body: '',
        }),
      ],
    });
    retryFailed.mockClear();

    const retry = container.querySelector<HTMLButtonElement>(
      '[data-testid="pinned-retry"]',
    )!;
    expect(retry.textContent?.trim()).toBe('Try again');
    fireEvent.click(retry);
    expect(retryFailed).toHaveBeenCalledTimes(1);
  });

  it("leads a pin with its author's avatar, and keeps Unpin in its row", async () => {
    const { container } = await renderPanel({
      pinned: [pin({ senderAvatarMxc: 'mxc://hs/alice' })],
    });

    const row = container.querySelector('.pin-item')!;
    const avatar = row.querySelector('[data-testid="pinned-item"] trn-avatar');
    expect(avatar).not.toBeNull();
    expect(row.querySelector('[data-testid="pinned-unpin"]')).not.toBeNull();
  });

  it('renders a row per pinned message, in pin order', async () => {
    const { container } = await renderPanel({
      pinned: [
        pin({ id: '$a', senderName: 'Alice', body: 'first' }),
        pin({ id: '$b', senderName: 'Bob', body: 'second' }),
      ],
    });

    const rows = container.querySelectorAll('.pin-item');
    expect(rows).toHaveLength(2);
    // Pin order is the array order — not sorted by timestamp or sender.
    expect(container.textContent).toContain('first');
    expect(container.textContent).toContain('second');
    expect(rows[0].textContent).toContain('Alice');
    expect(rows[1].textContent).toContain('Bob');
  });

  it('marks a pinned message that arrived unencrypted, in the view and its name', async () => {
    const { container } = await renderPanel({
      pinned: [
        pin({
          shield: {
            level: 'unencrypted' as const,
            reasonKey: 'timeline.shield.unencrypted.reason',
            explanationKey: 'timeline.shield.unencrypted.explanation',
          },
        }),
      ],
    });

    expect(
      container.querySelector('[data-testid="unencrypted-mark-unencrypted"]'),
    ).not.toBeNull();
    expect(
      container
        .querySelector('[data-testid="pinned-item"]')
        ?.getAttribute('aria-label'),
    ).toBe('Jump to pinned message from Alice, not encrypted');
  });

  it('shows skeleton rows, named for assistive technology, while every pin loads', async () => {
    const { container } = await renderPanel({
      pinned: [
        pin({ id: '$old', status: 'loading', senderName: '', body: '' }),
      ],
    });

    const loading = container.querySelector(
      '[data-testid="side-panel-loading"]',
    )!;
    expect(loading.getAttribute('aria-busy')).toBe('true');
    expect(loading.getAttribute('aria-label')).toBe('Loading pinned messages');
    // The frame fills its status region a beat after inserting it.
    await expect
      .poll(
        () =>
          container.querySelector('[data-testid="side-panel-loading-status"]')
            ?.textContent,
      )
      .toContain('Loading pinned messages');
    expect(loading.querySelectorAll('.side-panel__skeleton')).toHaveLength(3);
    expect(container.querySelector('[data-testid="pinned-item"]')).toBeNull();
  });

  it('renders a loading row that cannot be jumped to beside loaded pins', async () => {
    const { container } = await renderPanel({
      pinned: [
        pin({ id: '$new' }),
        pin({ id: '$old', status: 'loading', senderName: '', body: '' }),
      ],
    });

    const row = container.querySelector('[data-testid="pinned-loading"]');
    expect(row?.textContent).toContain('Loading pinned message');
    expect(
      container.querySelectorAll('[data-testid="pinned-item"]'),
    ).toHaveLength(1);
  });

  it('renders an unavailable row that can still be unpinned', async () => {
    const { container, selected, unpin } = await renderPanel({
      pinned: [
        pin({ id: '$gone', status: 'unavailable', senderName: '', body: '' }),
      ],
    });

    const row = container.querySelector('[data-testid="pinned-unavailable"]');
    expect(row?.textContent).toContain('Unavailable message');
    expect(row?.textContent).toContain('This pinned message can’t be loaded.');
    expect(row?.classList).toContain('pin-item--muted');
    expect(selected).toEqual([]);
    fireEvent.click(
      container.querySelector<HTMLButtonElement>(
        '[aria-label="Unpin unavailable message"]',
      )!,
    );
    expect(unpin).toHaveBeenCalledWith('$gone');
  });

  it('shows an empty state when nothing is pinned', async () => {
    const { container } = await renderPanel({ pinned: [] });

    expect(container.textContent).toContain('No pinned messages');
    expect(container.querySelectorAll('.pin-item')).toHaveLength(0);
  });

  it('shows a pin too far back in context, over the hidden list', async () => {
    const { container, contextView } = await renderPanel({
      pinned: [pin({ id: '$target' })],
      farTarget: '$target',
    });

    const context = contextView().componentInstance;
    expect(context.eventId()).toBe('$target');
    expect(context.roomId()).toBe('!r:hs');
    expect(context.backLabel()).toBe('Back to pinned messages');
    expect(context.canOpenInRoom()).toBe(false);
    expect(
      container.querySelector<HTMLElement>('trn-side-panel')!.style.display,
    ).toBe('none');
    expect(jumpButton(container, 'Alice')).not.toBeNull();
  });

  it('returns to the pins, on the row that was pressed, on back', async () => {
    const { container, fixture, contextView, farTargetClosed } =
      await renderPanel({ pinned: [pin({ id: '$target' })] });
    expect(contextView()).toBeNull();
    const row = jumpButton(container, 'Alice')!;
    fireEvent.click(row);
    fixture.componentRef.setInput('farTarget', '$target');
    fixture.detectChanges();

    contextView().componentInstance.back.emit();
    fixture.componentRef.setInput('farTarget', null);
    fixture.detectChanges();
    await fixture.whenStable();

    expect(farTargetClosed()).toBe(1);
    expect(contextView()).toBeNull();
    expect(jumpButton(container, 'Alice')).toBe(row);
    expect(document.activeElement).toBe(row);
  });

  it('emits the chosen event id so the host can jump the timeline', async () => {
    const { container, selected, dismissals } = await renderPanel({
      pinned: [pin({ id: '$target', senderName: 'Alice' })],
    });

    fireEvent.click(jumpButton(container, 'Alice')!);

    // The id — not just "something happened" — is the whole contract with the host.
    expect(selected).toEqual(['$target']);
    // A pick is a pick, not a bare close: the host distinguishes the two.
    expect(dismissals()).toBe(0);
  });

  it('emits dismissed, with no id, when closed', async () => {
    const { container, selected, dismissals } = await renderPanel({
      pinned: [pin()],
    });

    fireEvent.click(
      container.querySelector<HTMLButtonElement>(
        '[aria-label="Close pinned messages"]',
      )!,
    );

    expect(dismissals()).toBe(1);
    expect(selected).toEqual([]); // nothing picked → no jump
  });

  it('unpins in place without announcing anything', async () => {
    const { container, selected, dismissals, unpin } = await renderPanel({
      pinned: [pin({ id: '$a', senderName: 'Alice' })],
      canPin: true,
    });
    fireEvent.click(unpinButton(container, 'Alice')!);

    expect(unpin).toHaveBeenCalledWith('$a');
    // The live projection drops the row; the panel must not ask the host to close it.
    expect(dismissals()).toBe(0);
    expect(selected).toEqual([]);
  });

  it('hides Unpin from a user without permission', async () => {
    const { container } = await renderPanel({
      pinned: [pin({ senderName: 'Alice' })],
      canPin: false,
    });

    expect(jumpButton(container, 'Alice')).not.toBeNull(); // can still jump
    expect(unpinButton(container, 'Alice')).toBeNull(); // but not unpin
  });
});
