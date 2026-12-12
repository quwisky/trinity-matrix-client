import { TestBed } from '@angular/core/testing';
import { fireEvent, render } from '@trinity/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SasCompareComponent } from './sas-compare.component';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';

const EMOJI = [
  { glyph: '🐶', name: 'Dog' },
  { glyph: '🐱', name: 'Cat' },
];

beforeEach(() => {
  TestBed.configureTestingModule({
    providers: [provideI18nTesting(['common', 'crypto'])],
  });
});

describe('SasCompareComponent', () => {
  it('renders an item per emoji, labelled by name', async () => {
    const { container } = await render(SasCompareComponent, {
      inputs: { emoji: EMOJI },
    });

    expect(container.querySelectorAll('.emoji__item').length).toBe(2);
    expect(container.textContent).toContain('Dog');
    expect(container.textContent).toContain('Cat');
    // Glyphs are decorative for assistive tech.
    expect(
      container.querySelector('.emoji__glyph')?.getAttribute('aria-hidden'),
    ).toBe('true');
  });

  it('asks for an answer until it gets one', async () => {
    const { container } = await render(SasCompareComponent, {
      inputs: { emoji: EMOJI },
    });

    expect(container.querySelector('[data-testid="sas-match"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="sas-waiting"]')).toBeNull();
  });

  it('emits match / mismatch / cancel from the action buttons', async () => {
    const events: string[] = [];
    const { container } = await render(SasCompareComponent, {
      inputs: { emoji: EMOJI },
      on: {
        match: vi.fn(() => events.push('match')),
        mismatch: vi.fn(() => events.push('mismatch')),
        cancelled: vi.fn(() => events.push('cancel')),
      },
    });

    const buttons = [...container.querySelectorAll('button')] as HTMLElement[];
    fireEvent.click(
      buttons.find(
        (b) =>
          b.textContent?.includes('match') && !b.textContent?.includes("don't"),
      )!,
    );
    fireEvent.click(buttons.find((b) => b.textContent?.includes("don't"))!);
    fireEvent.click(buttons.find((b) => b.textContent?.includes('Cancel'))!);

    expect(events).toEqual(['match', 'mismatch', 'cancel']);
  });

  // Once "They match" is answered, the exchange hangs on the other device — so the
  // answer must be spent (no double-confirm) and the wait must be visible.
  it('swaps the answer for a spinner once confirmed, keeping the emoji and Cancel', async () => {
    const { container } = await render(SasCompareComponent, {
      inputs: { emoji: EMOJI, confirmed: true },
    });

    const waiting = container.querySelector('[data-testid="sas-waiting"]');
    expect(waiting).not.toBeNull();
    expect(waiting?.getAttribute('aria-live')).toBe('polite');
    expect(waiting?.querySelector('trn-spinner')).not.toBeNull();
    expect(waiting?.textContent).toMatch(/waiting for the other device/i);

    expect(container.querySelector('[data-testid="sas-match"]')).toBeNull();
    expect(container.querySelector('[data-testid="sas-mismatch"]')).toBeNull();
    // The emoji stay up (the other device may still be waiting to be read), and the
    // user is never trapped in the wait.
    expect(container.querySelectorAll('.emoji__item').length).toBe(2);
    expect(container.textContent).toContain('Cancel');
  });

  // Decimals-only clients yield no emoji; there is nothing here to compare, so there is
  // no answer to give.
  it('offers only Cancel when there are no emoji to compare', async () => {
    const { container } = await render(SasCompareComponent, {
      inputs: { emoji: [] },
    });

    expect(container.querySelector('[data-testid="sas-match"]')).toBeNull();
    expect(container.querySelector('[data-testid="sas-mismatch"]')).toBeNull();
    expect(container.querySelector('.emoji')).toBeNull();
    // The host page's heading says why; this component only withholds the answer.
    expect(container.textContent?.trim()).toBe('Cancel');
  });
});
