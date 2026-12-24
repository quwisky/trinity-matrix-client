import {
  renderComposer,
  stubObjectUrls,
} from './message-composer.spec-harness';
import { beforeEach, describe, expect, it } from 'vitest';
import { type ComposerSubmit } from './message-composer.component';

describe('MessageComposerComponent — send later', () => {
  beforeEach(() => stubObjectUrls());

  /** The Send later entry of the opened `+` menu, which renders in an overlay. */
  async function entry(fixture: {
    nativeElement: HTMLElement;
    detectChanges: () => void;
    whenStable: () => Promise<unknown>;
  }): Promise<HTMLButtonElement | null> {
    fixture.detectChanges();
    fixture.nativeElement
      .querySelector<HTMLElement>('[data-testid="composer-insert"]')!
      .click();
    await fixture.whenStable();
    const found = document.querySelector<HTMLButtonElement>(
      '[data-testid="insert-send-later"]',
    );
    document.body.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    return found;
  }

  function type(root: HTMLElement, value: string): void {
    const input = root.querySelector<HTMLTextAreaElement>(
      '[data-testid="composer-input"]',
    )!;
    input.value = value;
    input.dispatchEvent(new Event('input'));
  }

  it('offers send later in the + menu for typed text and keeps the draft', async () => {
    const { fixture } = await renderComposer({ canSchedule: true });
    const root = fixture.nativeElement as HTMLElement;
    const asked: ComposerSubmit[] = [];
    fixture.componentInstance.scheduleText.subscribe((submit) =>
      asked.push(submit),
    );
    type(root, ' see you tomorrow ');

    (await entry(fixture))!.click();

    expect(asked).toEqual([{ text: 'see you tomorrow', mentions: [] }]);
    expect(fixture.componentInstance.text()).toBe(' see you tomorrow ');
  });

  it('is disabled until there is text, so no empty dialog opens', async () => {
    const { fixture } = await renderComposer({ canSchedule: true });
    const asked: ComposerSubmit[] = [];
    fixture.componentInstance.scheduleText.subscribe((submit) =>
      asked.push(submit),
    );

    expect((await entry(fixture))?.disabled).toBe(true);
    fixture.componentInstance.sendLater();
    expect(asked).toEqual([]);
  });

  it('is offered for a reply', async () => {
    const { fixture } = await renderComposer({
      canSchedule: true,
      replyingTo: 'Dana',
    });
    type(fixture.nativeElement as HTMLElement, 'hello');
    expect((await entry(fixture))?.disabled).toBe(false);
  });

  it('gives a composer without rich actions a menu to hold it', async () => {
    const { fixture } = await renderComposer({
      canSchedule: true,
      richActions: false,
    });
    type(fixture.nativeElement as HTMLElement, 'hello');
    expect((await entry(fixture))?.disabled).toBe(false);
  });

  it('is not in the menu where the homeserver cannot schedule', async () => {
    const { fixture } = await renderComposer({});
    type(fixture.nativeElement as HTMLElement, 'hello');
    expect(await entry(fixture)).toBeNull();
  });
});
