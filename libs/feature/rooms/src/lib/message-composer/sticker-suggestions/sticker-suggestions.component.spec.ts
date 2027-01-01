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
  const { fixture } = await render(StickerSuggestionsComponent, {
    inputs: { emoji: '🎉', stickers: [party, tada] },
    on: { choose, hide },
    providers: [
      MockProvider(MediaService, { resolveMedia: () => of('blob:sticker') }),
    ],
  });
  return { component: fixture.componentInstance, choose, hide };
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

  it('asks to be hidden by its button and by Escape, which it keeps to itself', async () => {
    const { hide } = await renderSuggestions();

    screen.getByRole('button', { name: 'Hide' }).click();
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
});
