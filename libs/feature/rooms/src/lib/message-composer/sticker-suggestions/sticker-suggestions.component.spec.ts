import { MediaService, type ImagePackImage } from '@trinity/data-access/media';
import { render, screen } from '@trinity/testing';
import { MockProvider } from 'ng-mocks';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { StickerSuggestionsComponent } from './sticker-suggestions.component';

const sticker = (shortcode: string, body: string): ImagePackImage => ({
  shortcode,
  url: `mxc://hs/${shortcode}`,
  body,
  mimetype: null,
  width: null,
  height: null,
  info: {},
  usage: ['sticker'],
  packId: 'pack',
});
const party = sticker('party', 'Party parrot');
const tada = sticker('tada', '');

async function renderSuggestions() {
  const choose = vi.fn();
  const hide = vi.fn();
  const leave = vi.fn();
  const { fixture } = await render(StickerSuggestionsComponent, {
    inputs: { emoji: '🎉', stickers: [party, tada] },
    on: { choose, hide, leave },
    providers: [
      MockProvider(MediaService, { resolveMedia: () => of('blob:sticker') }),
    ],
  });
  return { component: fixture.componentInstance, choose, hide, leave, fixture };
}

function pressKey(key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    ...init,
    key,
    bubbles: true,
    cancelable: true,
  });
  document.activeElement?.dispatchEvent(event);
  return event;
}

describe('StickerSuggestionsComponent', () => {
  it('names the group and each sticker', async () => {
    await renderSuggestions();

    expect(screen.getByRole('group', { name: 'Stickers for 🎉' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Party parrot' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'tada' })).toBeTruthy();
  });

  it('reports the chosen sticker', async () => {
    const { choose } = await renderSuggestions();

    screen.getByRole('button', { name: 'tada' }).click();

    expect(choose).toHaveBeenCalledExactlyOnceWith(tada);
  });

  it('names no key on a touch screen', async () => {
    const { matchMedia } = globalThis;
    globalThis.matchMedia = ((query: string) => ({
      ...matchMedia(query),
      matches: query === '(pointer: coarse)',
    })) as typeof matchMedia;
    try {
      await renderSuggestions();
    } finally {
      globalThis.matchMedia = matchMedia;
    }

    expect(screen.getByRole('button', { name: 'Hide' })).toBeTruthy();
  });

  it('asks to be hidden by its button and by Escape, which it keeps to itself', async () => {
    const { hide } = await renderSuggestions();

    screen.getByRole('button', { name: 'Esc to hide' }).click();
    expect(hide).toHaveBeenCalledTimes(1);

    const escape = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    });
    screen.getByRole('button', { name: 'tada' }).dispatchEvent(escape);
    expect(hide).toHaveBeenCalledTimes(2);
    expect(escape.defaultPrevented).toBe(true);
  });

  it('leaves focus in the message box when pressed', async () => {
    await renderSuggestions();
    const press = new MouseEvent('mousedown', {
      bubbles: true,
      cancelable: true,
    });

    screen.getByRole('button', { name: 'tada' }).dispatchEvent(press);

    expect(press.defaultPrevented).toBe(true);
  });

  it('puts focus on the first sticker', async () => {
    const { component } = await renderSuggestions();

    component.focusFirst();

    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Party parrot' }),
    );
  });

  it('moves between the stickers with Left and Right, as one Tab stop', async () => {
    const { component, fixture } = await renderSuggestions();
    const [first, second] = ['Party parrot', 'tada'].map((name) =>
      screen.getByRole('button', { name }),
    );
    const press = (key: string) => {
      const event = pressKey(key);
      fixture.detectChanges();
      return event;
    };
    component.focusFirst();
    expect([first.tabIndex, second.tabIndex]).toEqual([0, -1]);

    expect(press('ArrowRight').defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(second);
    expect([first.tabIndex, second.tabIndex]).toEqual([-1, 0]);
    press('ArrowRight');
    expect(document.activeElement).toBe(second);

    press('ArrowLeft');
    expect(document.activeElement).toBe(first);
    press('ArrowLeft');
    expect(document.activeElement).toBe(first);
  });

  it('keeps the Tab stop on its sticker when the list is renewed, or moves it to the first', async () => {
    const { fixture } = await renderSuggestions();
    const tabIndexes = () =>
      ['Party parrot', 'tada'].map(
        (name) =>
          screen.queryByRole<HTMLButtonElement>('button', { name })?.tabIndex,
      );
    screen.getByRole('button', { name: 'tada' }).focus();

    fixture.componentRef.setInput('stickers', [{ ...party }, { ...tada }]);
    fixture.detectChanges();
    expect(tabIndexes()).toEqual([-1, 0]);

    fixture.componentRef.setInput('stickers', [party]);
    fixture.detectChanges();
    expect(tabIndexes()).toEqual([0, undefined]);
  });

  it('keeps focus on a sticker that the renewed list moves, without leaving the list', async () => {
    const { fixture } = await renderSuggestions();
    const left = vi.fn();
    fixture.nativeElement.addEventListener('focusout', left);
    const [first, second] = ['Party parrot', 'tada'].map((name) =>
      screen.getByRole('button', { name }),
    );

    for (const [focused, stickers] of [
      [first, [tada, party]],
      [second, [party, tada]],
      [second, [tada, party]],
    ] as const) {
      focused.focus();
      left.mockClear();
      fixture.componentRef.setInput('stickers', stickers);
      fixture.detectChanges();
      await fixture.whenStable();

      expect(document.activeElement).toBe(focused);
      expect(left).not.toHaveBeenCalled();
    }
  });

  it('asks to be left with Tab from a sticker and with Shift+Tab from Hide', async () => {
    const { component, leave } = await renderSuggestions();
    component.focusFirst();

    // To Hide, which comes before the stickers.
    expect(pressKey('Tab', { shiftKey: true }).defaultPrevented).toBe(false);
    expect(leave).not.toHaveBeenCalled();
    expect(pressKey('Tab').defaultPrevented).toBe(true);
    expect(leave).toHaveBeenCalledTimes(1);

    screen.getByRole('button', { name: 'Esc to hide' }).focus();
    // To the stickers.
    expect(pressKey('Tab').defaultPrevented).toBe(false);
    expect(leave).toHaveBeenCalledTimes(1);
    expect(pressKey('Tab', { shiftKey: true }).defaultPrevented).toBe(true);
    expect(leave).toHaveBeenCalledTimes(2);
  });

  it('asks to be left with Arrow Down', async () => {
    const { component, leave, hide } = await renderSuggestions();
    component.focusFirst();

    expect(pressKey('ArrowDown').defaultPrevented).toBe(true);

    expect(leave).toHaveBeenCalledTimes(1);
    expect(hide).not.toHaveBeenCalled();
  });
});
