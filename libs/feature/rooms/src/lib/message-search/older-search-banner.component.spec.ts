import { TestBed } from '@angular/core/testing';
import type { ScanState } from '@trinity/data-access/timeline';
import { DateTimeFormatService } from '@trinity/platform-native';
import { fireEvent, render } from '@trinity/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { OlderSearchBannerComponent } from './older-search-banner.component';

interface BannerInputs {
  state: ScanState;
  reachedTs?: number | null;
  scanned?: number;
  unreadable?: number;
  loaded?: number;
  room?: string;
}

function inputsOf({ loaded = 0, room = '!r:hs', ...scan }: BannerInputs) {
  return {
    loaded,
    room,
    scan: { reachedTs: null, scanned: 0, unreadable: 0, ...scan },
  };
}

const REACHED = new Date(2026, 2, 14, 12, 0).getTime();

describe('OlderSearchBannerComponent', () => {
  let starts: number;
  let stops: number;

  beforeEach(() => {
    starts = 0;
    stops = 0;
  });

  async function build(inputs: BannerInputs) {
    const { fixture, container } = await render(OlderSearchBannerComponent, {
      inputs: inputsOf(inputs),
      on: {
        start: () => (starts += 1),
        stop: () => (stops += 1),
      },
    });
    const status = () =>
      container.querySelector<HTMLElement>(
        '[data-testid="older-search-status"]',
      )!;
    const idle = () =>
      container.querySelector<HTMLElement>('[data-testid="older-search-idle"]');
    const unreadable = () =>
      container.querySelector('[data-testid="older-search-unreadable"]');
    const action = () =>
      container.querySelector<HTMLButtonElement>(
        '[data-testid="older-search-action"]',
      );
    let current = inputs;
    const update = (next: Partial<BannerInputs>) => {
      current = { ...current, ...next };
      for (const [name, value] of Object.entries(inputsOf(current))) {
        fixture.componentRef.setInput(name, value);
      }
      fixture.detectChanges();
    };
    return { status, idle, unreadable, action, update };
  }

  const day = () => TestBed.inject(DateTimeFormatService).dateOnly(REACHED);

  it('says only the loaded messages are searched, and offers to search older ones', async () => {
    const { idle, action } = await build({ state: 'idle', loaded: 1_250 });

    expect(idle()?.textContent).toBe(
      'Encrypted room — searching the 1,250 loaded messages only.',
    );
    expect(action()?.textContent?.trim()).toBe('Search older messages');
    fireEvent.click(action()!);
    expect(starts).toBe(1);
  });

  it('shows how far back a running scan has read, and stops it', async () => {
    const { status, action } = await build({
      state: 'scanning',
      reachedTs: REACHED,
      scanned: 1_500,
    });

    expect(status().textContent).toBe(
      `Searched back to ${day()} · 1,500 messages`,
    );
    expect(action()?.textContent?.trim()).toBe('Stop');
    fireEvent.click(action()!);
    expect(stops).toBe(1);
    expect(starts).toBe(0);
  });

  it('keeps the line on a stopped scan and continues it', async () => {
    const { status, action } = await build({
      state: 'stopped',
      reachedTs: REACHED,
      scanned: 1_500,
    });

    expect(status().textContent).toBe(
      `Searched back to ${day()} · 1,500 messages`,
    );
    expect(action()?.textContent?.trim()).toBe('Continue');
    fireEvent.click(action()!);
    expect(starts).toBe(1);
  });

  it('says a failed read failed and tries again', async () => {
    const { status, action } = await build({
      state: 'failed',
      reachedTs: REACHED,
      scanned: 40,
    });

    expect(status().textContent).toBe('Could not read older messages.');
    expect(action()?.textContent?.trim()).toBe('Try again');
    fireEvent.click(action()!);
    expect(starts).toBe(1);
  });

  it('says the whole room was searched, with nothing left to press', async () => {
    const { status, action } = await build({
      state: 'done',
      reachedTs: REACHED,
      scanned: 10_000,
    });

    expect(status().textContent).toBe(
      'Searched the whole room · 10,000 messages.',
    );
    expect(action()).toBeNull();
  });

  it('adds how many messages this device could not decrypt', async () => {
    const { unreadable, update } = await build({
      state: 'done',
      reachedTs: REACHED,
      scanned: 10_000,
      unreadable: 0,
    });
    expect(unreadable()).toBeNull();

    update({ unreadable: 1 });
    expect(unreadable()?.textContent).toBe(
      '1 message could not be decrypted on this device.',
    );

    update({ unreadable: 2_345 });
    expect(unreadable()?.textContent).toBe(
      '2,345 messages could not be decrypted on this device.',
    );
  });

  it('is a polite status line out of the tab order', async () => {
    const { status } = await build({ state: 'idle', loaded: 3 });

    expect(status().getAttribute('role')).toBe('status');
    expect(status().getAttribute('tabindex')).toBe('-1');
  });

  it('follows the loaded count outside the live region, so it is not read aloud', async () => {
    const { status, idle, update } = await build({ state: 'idle', loaded: 0 });
    expect(status().textContent).toBe('');

    update({ loaded: 40 });
    expect(idle()?.textContent).toBe(
      'Encrypted room — searching the 40 loaded messages only.',
    );
    expect(idle()?.closest('[role="status"], [aria-live]')).toBeNull();
    expect(status().textContent).toBe('');

    update({ state: 'scanning' });
    expect(idle()).toBeNull();
    expect(status().textContent).toBe('Searching older messages…');
  });

  it('moves focus to the status line when the focused button goes as the scan ends', async () => {
    const { status, action, update } = await build({
      state: 'scanning',
      reachedTs: REACHED,
      scanned: 10,
    });
    action()!.focus();
    expect(document.activeElement).toBe(action());

    update({ state: 'done', scanned: 20 });
    await new Promise((resolve) => setTimeout(resolve));

    expect(action()).toBeNull();
    expect(document.activeElement).toBe(status());
  });

  it('leaves focus alone when the button that goes was not focused', async () => {
    const elsewhere = document.createElement('input');
    document.body.append(elsewhere);
    try {
      const { action, update } = await build({
        state: 'scanning',
        reachedTs: REACHED,
        scanned: 10,
      });
      elsewhere.focus();

      update({ state: 'done', scanned: 20 });
      await new Promise((resolve) => setTimeout(resolve));

      expect(action()).toBeNull();
      expect(document.activeElement).toBe(elsewhere);
    } finally {
      elsewhere.remove();
    }
  });

  it.each(['done', 'stopped', 'failed'] as const)(
    'keeps a %s line as new messages join the scan',
    async (state) => {
      const { status, update } = await build({
        state,
        reachedTs: REACHED,
        scanned: 500,
      });
      const line = status().firstChild;
      const text = status().textContent;

      update({ scanned: 501 });
      update({ scanned: 502 });

      expect(status().firstChild).toBe(line);
      expect(status().textContent).toBe(text);
    },
  );

  it('changes its text only on a state change and once per 1,000 scanned messages', async () => {
    const { status, update } = await build({
      state: 'scanning',
      reachedTs: REACHED,
      scanned: 1_000,
    });
    const line = status().firstChild;
    const first = line?.textContent;

    update({ scanned: 1_200, reachedTs: REACHED - 86_400_000 });
    update({ scanned: 1_999, reachedTs: REACHED - 2 * 86_400_000 });
    expect(status().firstChild).toBe(line);
    expect(line?.textContent).toBe(first);

    update({ scanned: 2_000 });
    expect(status().textContent).toContain('2,000 messages');

    update({ scanned: 2_100, state: 'stopped' });
    expect(status().textContent).toContain('2,100 messages');
  });
});
