import {
  renderComposer,
  stubObjectUrls,
} from './message-composer.spec-harness';
import { beforeEach, describe, expect, it } from 'vitest';
import { type ComposerSubmit } from './message-composer.component';

describe('MessageComposerComponent — send later', () => {
  beforeEach(() => stubObjectUrls());

  const later = (root: HTMLElement) =>
    root.querySelector<HTMLButtonElement>(
      '[data-testid="composer-send-later"]',
    );

  function type(root: HTMLElement, value: string): void {
    const input = root.querySelector<HTMLTextAreaElement>(
      '[data-testid="composer-input"]',
    )!;
    input.value = value;
    input.dispatchEvent(new Event('input'));
  }

  it('offers send later for typed text and keeps the draft', async () => {
    const { fixture } = await renderComposer({ canSchedule: true });
    const root = fixture.nativeElement as HTMLElement;
    const asked: ComposerSubmit[] = [];
    fixture.componentInstance.scheduleText.subscribe((submit) =>
      asked.push(submit),
    );
    expect(later(root)).toBeNull();

    type(root, ' see you tomorrow ');
    fixture.detectChanges();
    later(root)!.click();

    expect(asked).toEqual([{ text: 'see you tomorrow', mentions: [] }]);
    expect(fixture.componentInstance.text()).toBe(' see you tomorrow ');
  });

  it('is not offered where the homeserver cannot schedule, or for an edit', async () => {
    const { fixture } = await renderComposer({});
    const root = fixture.nativeElement as HTMLElement;
    type(root, 'hello');
    fixture.detectChanges();
    expect(later(root)).toBeNull();

    fixture.componentRef.setInput('canSchedule', true);
    fixture.detectChanges();
    expect(later(root)).not.toBeNull();

    fixture.componentRef.setInput('editing', true);
    fixture.detectChanges();
    expect(later(root)).toBeNull();
  });
});
