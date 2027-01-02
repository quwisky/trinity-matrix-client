import { Component, type Signal, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideTrnIcons } from '@trinity/components/foundations';
import { provideLocaleStub } from '@trinity/runtime/i18n-testing';
import { fireEvent, render, screen, within } from '@trinity/testing';
import * as data from './emoji/emoji-data';
import { TrnEmojiIndex } from './emoji/trn-emoji-index.service';
import {
  TrnPickerAddTemplate,
  TrnPickerImageTemplate,
} from './trn-picker-templates';
import { TrnPickerComponent } from './trn-picker.component';
import type {
  TrnPick,
  TrnPickerImage,
  TrnPickerImageGroup,
  TrnRecentEmoji,
  TrnSkinTone,
} from './trn-picker.model';

vi.mock('./emoji/emoji-data', async (importOriginal) => {
  const actual = await importOriginal<typeof data>();
  return { loadEmojiEntries: vi.fn(actual.loadEmojiEntries) };
});

const WIDTH = 328;
const HEIGHT = 300;

const image = (shortcode: string): TrnPickerImage => ({
  url: `mxc://hs/${shortcode}`,
  shortcode,
  body: '',
});
const ownEmoji = (
  ...shortcodes: string[]
): TrnPickerImageGroup<TrnPickerImage> => ({
  id: 'own',
  title: 'Mine',
  images: shortcodes.map(image),
});

@Component({
  imports: [TrnPickerComponent, TrnPickerImageTemplate, TrnPickerAddTemplate],
  template: `
    <trn-picker
      pickerId="the-picker"
      [layout]="layout()"
      [recent]="recent()"
      [customEmoji]="customEmoji()"
      [(skinTone)]="skinTone"
      [shown]="shown()"
      (picked)="picks.push($event)"
      (dismiss)="dismissals = dismissals + 1"
    >
      <ng-template trnPickerImage let-image>
        <img [src]="image.url" alt="" />
      </ng-template>
      <ng-template trnPickerAdd let-tabbable="tabbable">
        <button [tabIndex]="tabbable ? 0 : -1">Add</button>
      </ng-template>
    </trn-picker>
  `,
})
class HostComponent {
  readonly layout = signal<'panel' | 'sheet'>('panel');
  readonly recent = signal<readonly TrnRecentEmoji[]>([]);
  readonly customEmoji = signal<TrnPickerImageGroup<TrnPickerImage> | null>(
    null,
  );
  readonly skinTone = signal<TrnSkinTone>(0);
  readonly shown = signal(1);
  readonly picks: TrnPick<TrnPickerImage, unknown>[] = [];
  dismissals = 0;
}

/** The label of the picture that names a button. */
const nameOf = (button: Element) =>
  within(button as HTMLElement).getByRole('img').ariaLabel;

interface Setup {
  /** A bare character or address was used once. */
  recent?: readonly (string | TrnRecentEmoji)[];
  customEmoji?: TrnPickerImageGroup<TrnPickerImage>;
  skinTone?: TrnSkinTone;
  layout?: 'panel' | 'sheet';
  /** False leaves the emoji data on its way. */
  loaded?: boolean;
  /** How often loading the emoji data fails first. */
  failures?: number;
  language?: Signal<string>;
}

async function renderPicker(setup: Setup = {}) {
  let finishLoading: () => void = () => undefined;
  if (setup.loaded === false) {
    const { loadEmojiEntries } =
      await vi.importActual<typeof data>('./emoji/emoji-data');
    const mayLoad = new Promise<void>((resolve) => (finishLoading = resolve));
    vi.mocked(data.loadEmojiEntries).mockImplementationOnce((language) =>
      mayLoad.then(() => loadEmojiEntries(language)),
    );
  }
  for (let i = 0; i < (setup.failures ?? 0); i++) {
    vi.mocked(data.loadEmojiEntries).mockRejectedValueOnce(
      new Error('offline'),
    );
  }
  const { language = signal('en') } = setup;
  const { fixture } = await render(HostComponent, {
    providers: [provideTrnIcons(), provideLocaleStub({ language })],
  });
  const host = fixture.componentInstance;
  host.recent.set(
    (setup.recent ?? []).map((used) =>
      typeof used === 'string' ? { emoji: used, total: 1 } : used,
    ),
  );
  host.customEmoji.set(setup.customEmoji ?? null);
  host.skinTone.set(setup.skinTone ?? 0);
  host.layout.set(setup.layout ?? 'panel');
  const settle = () => fixture.whenStable();
  const index = TestBed.inject(TrnEmojiIndex);
  if (setup.loaded !== false && !setup.failures) {
    await index.load();
  }
  await settle();
  return {
    host,
    settle,
    finishLoading: async () => {
      finishLoading();
      await index.load();
      await settle();
    },
    type: async (text: string) => {
      fireEvent.input(field(), { target: { value: text } });
      await settle();
    },
    click: async (element: Element) => {
      fireEvent.click(element);
      await settle();
    },
    press: async (key: string, init: KeyboardEventInit = {}) => {
      fireEvent.keyDown(document.activeElement!, { key, ...init });
      await settle();
    },
    openMenu: async (element: Element) => {
      fireEvent.contextMenu(element);
      await settle();
    },
  };
}

/** Twenty to fill up the recent ones with. */
const CATS_AND_HEARTS = [
  ...['😺', '😸', '😹', '😻', '😼', '😽', '🙀', '😿', '😾', '🐱'],
  ...['💙', '💚', '💛', '💜', '🧡', '🖤', '🤎', '🤍', '💔', '💖'],
];

const field = () => screen.getByTestId<HTMLInputElement>('picker-search');
const toneButton = () => screen.getByTestId('picker-skin-tone');
const grid = () => screen.getByTestId('picker-grid');
const section = (name: string) =>
  within(grid()).getByRole('group', { name: new RegExp(`^${name}`) });
const cellsIn = (name: string) => within(section(name)).getAllByRole('button');
const glyphs = (name: string) =>
  cellsIn(name).map((cell) => cell.textContent?.trim());
const columns = () => {
  const cell = cellsIn('Recent')[0].closest<HTMLElement>('[data-cell-index]')!;
  return Math.round(WIDTH / parseFloat(cell.style.width));
};
const category = (name: string) =>
  within(screen.getByTestId('picker-categories')).getByRole('button', { name });
const tone = (name: string) => screen.getByRole('menuitemradio', { name });
const emoji = (native: string, id: string) => ({
  kind: 'emoji',
  native,
  id,
  colons: `:${id}:`,
});

describe('TrnPickerComponent', () => {
  const scrollTo = vi.fn();
  const realMatchMedia = globalThis.matchMedia;

  // jsdom has no layout and no element scrollTo.
  beforeEach(() => {
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(WIDTH);
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(HEIGHT);
    Element.prototype.scrollTo = scrollTo;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    globalThis.matchMedia = realMatchMedia;
    scrollTo.mockClear();
    Reflect.deleteProperty(Element.prototype, 'scrollTo');
  });

  function setPointer(pointer: 'fine' | 'coarse') {
    globalThis.matchMedia = ((query: string) => ({
      ...realMatchMedia(query),
      matches: query === `(pointer: ${pointer})`,
    })) as typeof matchMedia;
  }

  it('carries the id a trigger points at', async () => {
    await renderPicker();

    expect(screen.getByTestId('emoji-picker')).toHaveAttribute(
      'id',
      'the-picker',
    );
  });

  it('shows no tab row with emoji alone', async () => {
    await renderPicker();

    expect(screen.queryByRole('tablist')).toBeNull();
  });

  it('reports a picked emoji', async () => {
    const { host, click } = await renderPicker({ recent: ['🚀'] });

    await click(screen.getByRole('button', { name: 'grinning face' }));

    expect(host.picks).toEqual([emoji('😀', 'grinning')]);
  });

  describe('recent emoji', () => {
    it('shows foreign ones once, in the tone they were used in', async () => {
      const { host, click } = await renderPicker({
        recent: ['❤', '❤️', '👍🏽', 'mxc://gone/x'],
        skinTone: 5,
      });

      expect(glyphs('Recent')).toEqual(['❤️', '👍🏽']);

      await click(cellsIn('Recent')[0]);
      await click(cellsIn('Recent')[1]);
      expect(host.picks).toEqual([emoji('❤️', 'heart'), emoji('👍🏽', '+1')]);
    });

    // Reactions group by the exact text, so another spelling would be a reaction of its own.
    it.each([
      ['a missing selector', '\u{2764}', '\u{2764}\u{FE0F}'],
      ['a stray selector', '\u{1F680}\u{FE0F}', '\u{1F680}'],
      [
        'a stray selector before a tone',
        '\u{261D}\u{FE0F}\u{1F3FD}',
        '\u{261D}\u{1F3FD}',
      ],
      [
        'a missing selector after a tone',
        '\u{1F575}\u{1F3FD}\u{200D}\u{2642}',
        '\u{1F575}\u{1F3FD}\u{200D}\u{2642}\u{FE0F}',
      ],
      [
        'a missing selector between two tones',
        '\u{1F9D1}\u{1F3FB}\u{200D}\u{2764}\u{200D}\u{1F9D1}\u{1F3FC}',
        '\u{1F9D1}\u{1F3FB}\u{200D}\u{2764}\u{FE0F}\u{200D}\u{1F9D1}\u{1F3FC}',
      ],
      ['a tone on an emoji that has none', '\u{1F680}\u{1F3FD}', '\u{1F680}'],
    ])('sends the usual spelling for %s', async (_, written, usual) => {
      const { host, click } = await renderPicker({ recent: [written] });

      await click(cellsIn('Recent')[0]);

      expect(host.picks).toEqual([expect.objectContaining({ native: usual })]);
    });

    it('shows the tone used last, with the uses of all of them', async () => {
      await renderPicker({
        recent: [
          { emoji: '👍🏽', total: 1 },
          { emoji: '🚀', total: 10 },
          { emoji: '👍', total: 10 },
        ],
      });

      expect(glyphs('Recent')).toEqual(['👍🏽', '🚀']);
    });

    it('sorts the latest 24 by use, the later first when used as often', async () => {
      const often = { emoji: '👋', total: 99 };
      await renderPicker({
        recent: [
          ...['😀', { emoji: '🎉', total: 3 }, '🔥', { emoji: '🚀', total: 3 }],
          ...CATS_AND_HEARTS,
          often,
        ],
      });

      const shown = glyphs('Recent');
      expect(shown).toHaveLength(24);
      expect(shown.slice(0, 4)).toEqual(['🎉', '🚀', '😀', '🔥']);
      expect(shown).not.toContain('👋');
    });

    it('gives no place to what it cannot show', async () => {
      const foreign = Array.from({ length: 30 }, (_, i) => `mxc://gone/${i}`);
      await renderPicker({
        recent: [
          ...foreign,
          'hello',
          'mxc://hs/blobcat',
          ...['😀', '🎉', '🔥'],
          ...CATS_AND_HEARTS,
        ],
        customEmoji: ownEmoji('blobcat'),
      });

      const names = cellsIn('Recent').map(nameOf);
      expect(names).toHaveLength(24);
      expect(names[0]).toBe(':blobcat:');
      expect(grid().textContent).not.toMatch(/mxc:|hello/);
    });

    it('keeps two people in different tones as written', async () => {
      const { host, click } = await renderPicker({ recent: ['🫱🏻‍🫲🏼'] });
      expect(glyphs('Recent')).toEqual(['🫱🏻‍🫲🏼']);

      await click(cellsIn('Recent')[0]);

      expect(host.picks).toEqual([emoji('🫱🏻‍🫲🏼', 'handshake')]);
    });

    it('shows the sixteen usual emoji without history', async () => {
      await renderPicker();

      expect(glyphs('Recent')).toEqual([
        ...['👍', '😀', '😘', '😍', '😆', '😜', '😅', '😂'],
        ...['😱', '😞', '😒', '😩', '😭', '😎', '❤️', '💩'],
      ]);
    });

    it('shows custom emoji that are still in the pack', async () => {
      const { host, click } = await renderPicker({
        recent: ['🚀', 'mxc://hs/blobcat', 'mxc://hs/deleted'],
        customEmoji: ownEmoji('blobcat'),
      });

      const cells = cellsIn('Recent');
      expect(cells.map(nameOf)).toEqual(['rocket', ':blobcat:']);

      await click(cells[1]);
      expect(host.picks).toEqual([
        { kind: 'image', from: 'emoji', image: image('blobcat') },
      ]);
    });
  });

  describe('your emoji', () => {
    it('is one group under its title, drawn by the host', async () => {
      await renderPicker({ customEmoji: ownEmoji('blobcat', 'blobdog') });

      expect(category('Mine')).toBeInTheDocument();
      const cells = cellsIn('Mine');
      expect(cells.map(nameOf)).toEqual([':blobcat:', ':blobdog:']);
      expect(cells[0].querySelector('img')).toHaveAttribute(
        'src',
        'mxc://hs/blobcat',
      );
    });

    it('ends with the host’s Add tile when images can be added', async () => {
      await renderPicker({ customEmoji: { ...ownEmoji(), canAdd: true } });

      expect(cellsIn('Mine').map((cell) => cell.textContent)).toEqual(['Add']);
    });

    it('has no group and no category without anything to show', async () => {
      await renderPicker({ customEmoji: ownEmoji() });

      expect(screen.queryByRole('group', { name: 'Mine' })).toBeNull();
      expect(
        within(screen.getByTestId('picker-categories')).queryByRole('button', {
          name: 'Mine',
        }),
      ).toBeNull();
    });
  });

  describe('skin tones', () => {
    const thumb = () => screen.getByRole('button', { name: 'thumbs up' });
    const toneMenu = () => screen.queryByRole('menu', { name: /^Skin tone/ });

    it('applies the default tone, and a menu tone only once', async () => {
      const { host, type, click, openMenu } = await renderPicker({
        skinTone: 3,
      });
      await type('thumbsup');

      await click(thumb());
      await openMenu(thumb());
      await click(tone('Dark'));
      await click(thumb());

      expect(host.picks).toEqual([
        emoji('👍🏽', '+1'),
        emoji('👍🏿', '+1'),
        emoji('👍🏽', '+1'),
      ]);
      expect(host.skinTone()).toBe(3);
    });

    it('offers all six, with the default marked and focused', async () => {
      const { type, openMenu } = await renderPicker({ skinTone: 3 });
      await type('thumbsup');

      await openMenu(thumb());

      const options = screen.getAllByRole('menuitemradio');
      expect(
        options.map((option) => [nameOf(option), option.textContent?.trim()]),
      ).toEqual([
        ['Default', '👍'],
        ['Light', '👍🏻'],
        ['Medium-light', '👍🏼'],
        ['Medium', '👍🏽'],
        ['Medium-dark', '👍🏾'],
        ['Dark', '👍🏿'],
      ]);
      expect(options.filter((option) => option.ariaChecked === 'true')).toEqual(
        [tone('Medium')],
      );
      expect(tone('Medium')).toHaveFocus();
      expect(toneMenu()).toHaveAccessibleName('Skin tone: thumbs up');
    });

    it('opens on a long press, whose click picks nothing', async () => {
      const { host, click } = await renderPicker({ recent: ['👍'] });
      const [cell] = cellsIn('Recent');

      fireEvent.pointerDown(cell, { pointerType: 'touch' });
      await expect.poll(toneMenu).not.toBeNull();
      fireEvent.pointerUp(cell, { pointerType: 'touch' });
      await click(cell);

      expect(toneMenu()).not.toBeNull();
      expect(host.picks).toEqual([]);
    });

    it('lets a slow tap pick an emoji without tones', async () => {
      const { host, click } = await renderPicker({ recent: ['🚀'] });
      const [cell] = cellsIn('Recent');

      fireEvent.pointerDown(cell, { pointerType: 'touch' });
      await new Promise((resolve) => setTimeout(resolve, 500));
      fireEvent.pointerUp(cell, { pointerType: 'touch' });
      await click(cell);

      expect(host.picks).toEqual([emoji('🚀', 'rocket')]);
    });

    it('offers nothing for an emoji without tones', async () => {
      const { openMenu } = await renderPicker({ recent: ['🚀'] });

      await openMenu(cellsIn('Recent')[0]);

      expect(toneMenu()).toBeNull();
    });

    it('moves with the arrows, and Escape returns to the emoji', async () => {
      const { host, type, openMenu, press } = await renderPicker({
        skinTone: 4,
      });
      await type('thumbsup');
      await openMenu(thumb());

      await press('ArrowRight');
      expect(tone('Dark')).toHaveFocus();
      await press('ArrowRight');
      expect(tone('Default')).toHaveFocus();
      await press('ArrowLeft');
      expect(tone('Dark')).toHaveFocus();
      await press('Home');
      expect(tone('Default')).toHaveFocus();
      await press('End');
      expect(tone('Dark')).toHaveFocus();

      await press('Escape');
      expect(toneMenu()).toBeNull();
      expect(thumb()).toHaveFocus();
      expect(host.picks).toEqual([]);
    });

    it('closes on Tab, and on a press beside it', async () => {
      const { type, openMenu, press, click } = await renderPicker();
      await type('thumbsup');

      await openMenu(thumb());
      await press('Tab');
      expect(toneMenu()).toBeNull();
      expect(thumb()).toHaveFocus();

      await openMenu(thumb());
      const backdrop = screen.getByTestId('picker-tone-backdrop');
      // Lifting the finger that opened the menu is not a press beside it.
      await click(backdrop);
      expect(toneMenu()).not.toBeNull();
      fireEvent.pointerDown(backdrop);
      await click(backdrop);
      expect(toneMenu()).toBeNull();
    });

    it('keeps focus when its own edge is pressed', async () => {
      const { openMenu } = await renderPicker({ recent: ['👍'] });
      await openMenu(cellsIn('Recent')[0]);

      expect(fireEvent.mouseDown(toneMenu()!)).toBe(false);
    });

    it('sets the default with the hand button', async () => {
      const { host, type, click } = await renderPicker({ skinTone: 1 });
      expect(toneButton()).toHaveTextContent('✋🏻');
      expect(toneButton()).toHaveAccessibleName('Skin tone: Light');

      await click(toneButton());
      expect(tone('Light')).toBeChecked();
      expect(toneMenu()).toHaveAccessibleName('Skin tone');
      await click(tone('Medium-dark'));

      expect(host.skinTone()).toBe(4);
      expect(host.picks).toEqual([]);
      expect(toneButton()).toHaveTextContent('✋🏾');
      expect(toneButton()).toHaveFocus();
      await type('thumbsup');
      expect(thumb()).toHaveTextContent('👍🏾');
    });
  });

  describe('search', () => {
    const results = () => cellsIn('Results').map(nameOf);

    it('finds custom emoji and standard ones together', async () => {
      const { type } = await renderPicker({
        customEmoji: ownEmoji('blobparty', 'blobcat'),
      });

      await type('party');

      expect(results()).toContain(':blobparty:');
      expect(results()).not.toContain(':blobcat:');
      expect(results().indexOf(':blobparty:')).toBeLessThan(
        results().indexOf('party popper'),
      );
    });

    it('puts a standard emoji that matches better first', async () => {
      const { type } = await renderPicker({
        customEmoji: ownEmoji('blobcat', 'Cat_Party'),
      });

      await type('cat');

      expect(results().slice(0, 3)).toEqual(['cat face', 'cat', ':Cat_Party:']);
      expect(results()).toContain(':blobcat:');
    });

    it('finds custom emoji with or without accents, those with the typed accents first', async () => {
      const { type } = await renderPicker({
        customEmoji: ownEmoji('keso', 'késő'),
      });

      await type('keso');
      expect(results()).toEqual([':keso:', ':késő:']);

      await type('késő');
      expect(results()).toEqual([':késő:', ':keso:']);
    });

    it('picks the first result on Enter', async () => {
      const { host, type } = await renderPicker();

      await type('rocket');
      fireEvent.keyDown(field(), { key: 'Enter' });

      expect(host.picks).toEqual([emoji('🚀', 'rocket')]);
    });

    it('picks for the text in the field on Enter, before its results are drawn', async () => {
      const { host, type } = await renderPicker();
      await type('rocket');

      fireEvent.input(field(), { target: { value: 'tada' } });
      fireEvent.keyDown(field(), { key: 'Enter' });
      fireEvent.input(field(), { target: { value: 'qqqq' } });
      fireEvent.keyDown(field(), { key: 'Enter' });

      expect(host.picks).toEqual([emoji('🎉', 'tada')]);
    });

    it('picks nothing on Enter without a search, without results or while composing', async () => {
      const { host, type } = await renderPicker();

      fireEvent.keyDown(field(), { key: 'Enter' });
      await type('qqqq');
      fireEvent.keyDown(field(), { key: 'Enter' });
      await type('rocket');
      fireEvent.keyDown(field(), { key: 'Enter', isComposing: true });

      expect(host.picks).toEqual([]);
    });

    it('goes from the field into the grid with arrow down', async () => {
      const { type } = await renderPicker();
      await type('rocket');

      fireEvent.keyDown(field(), { key: 'ArrowDown' });

      await expect.poll(() => nameOf(document.activeElement!)).toBe('rocket');
    });

    it('hides the categories while searching', async () => {
      const { type } = await renderPicker();
      expect(category('Flags')).toBeInTheDocument();

      await type('rocket');
      expect(screen.queryByTestId('picker-categories')).toBeNull();

      await type('');
      expect(category('Flags')).toBeInTheDocument();
    });

    it('says when nothing is found', async () => {
      const { type } = await renderPicker();

      await type('qqqq');

      expect(screen.getByTestId('picker-empty')).toHaveTextContent(
        'No emoji found',
      );
    });

    it('clears with its button, which keeps the field in focus', async () => {
      const { type, click } = await renderPicker();
      expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull();
      await type('rocket');

      await click(screen.getByRole('button', { name: 'Clear' }));

      expect(field()).toHaveValue('');
      expect(field()).toHaveFocus();
      expect(section('Recent')).toBeInTheDocument();
    });

    it('announces the count once the typing rests', async () => {
      const { type } = await renderPicker();
      const status = screen.getByRole('status');
      const announced: (string | null)[] = [];
      new MutationObserver(() => announced.push(status.textContent)).observe(
        status,
        { childList: true, characterData: true, subtree: true },
      );

      await type('rock');
      const earlierCount = results().length;
      await type('rocket');
      const count = results().length;
      expect(count).toBeLessThan(earlierCount);

      await expect
        .poll(() => announced, { timeout: 2000 })
        .toEqual([`${count} results`]);
    });
  });

  describe('while the emoji data is loading', () => {
    it('shows a placeholder, then the emoji', async () => {
      const { finishLoading } = await renderPicker({ loaded: false });
      expect(screen.getByTestId('picker-loading')).toBeInTheDocument();
      expect(screen.queryByTestId('picker-grid')).toBeNull();

      await finishLoading();

      expect(screen.queryByTestId('picker-loading')).toBeNull();
      expect(section('Recent')).toBeInTheDocument();
    });

    it('picks nothing on Enter, and shows the results once it is there', async () => {
      const { host, type, finishLoading } = await renderPicker({
        loaded: false,
        customEmoji: ownEmoji('rocket_cat'),
      });

      await type('roc');
      fireEvent.keyDown(field(), { key: 'Enter' });
      fireEvent.keyDown(field(), { key: 'ArrowDown' });
      expect(host.picks).toEqual([]);

      await finishLoading();
      expect(nameOf(cellsIn('Results')[0])).toBe(':rocket_cat:');
    });
  });

  describe('when the emoji data cannot be loaded', () => {
    it('says so each time, until trying again works', async () => {
      const { click, settle } = await renderPicker({ failures: 2 });
      const message = () => screen.getByRole('alert');
      expect(message()).toHaveTextContent('Emoji could not be loaded.');
      expect(screen.queryByTestId('picker-loading')).toBeNull();

      const first = message();
      await click(screen.getByRole('button', { name: 'Try again' }));
      await settle();
      // A new element, so that it is announced again.
      expect(message()).not.toBe(first);
      // Escape would not reach the picker from the page.
      expect(screen.getByTestId('emoji-picker')).toContainElement(
        document.activeElement as HTMLElement,
      );

      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      await expect
        .poll(() => screen.queryByTestId('picker-grid'))
        .not.toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('moves focus into the emoji once trying again works', async () => {
      await renderPicker({ failures: 1 });

      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

      await expect
        .poll(() => document.activeElement?.closest('[data-cell-index="0"]'))
        .toBeTruthy();
      expect(document.activeElement).toHaveAccessibleName('thumbs up');
    });

    it('leaves focus alone when it has moved on while trying again', async () => {
      await renderPicker({ failures: 1 });

      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      field().focus();

      await expect
        .poll(() => screen.queryByTestId('picker-grid'))
        .not.toBeNull();
      expect(field()).toHaveFocus();
    });

    it('tries again when shown again', async () => {
      const { host } = await renderPicker({ failures: 1 });

      host.shown.set(2);

      await expect
        .poll(() => screen.queryByTestId('picker-grid'))
        .not.toBeNull();
    });
  });

  it('follows a change of language and keeps the search', async () => {
    const language = signal('en');
    const { type } = await renderPicker({ language });
    await type('rocket');

    language.set('hu');

    await expect.poll(() => nameOf(cellsIn('Results')[0])).toBe('rakéta');
    expect(field()).toHaveValue('rocket');
  });

  describe('categories', () => {
    it('jumps to one', async () => {
      const { click } = await renderPicker();

      await click(category('Flags'));

      expect(scrollTo).toHaveBeenCalledOnce();
      expect(scrollTo.mock.lastCall![0].top).toBeGreaterThan(5000);
    });

    it('marks the one at the top', async () => {
      const { settle } = await renderPicker({ recent: ['🚀'] });
      expect(category('Recent').ariaCurrent).toBe('true');

      grid().scrollTop = 200;
      fireEvent.scroll(grid());
      await settle();

      expect(category('Recent').ariaCurrent).toBeNull();
      expect(category('Smileys & people').ariaCurrent).toBe('true');
    });
  });

  describe('the name strip', () => {
    const strip = () => screen.queryByTestId('picker-name');

    it('marks the emoji under the mouse, or what Enter would pick, or whose tones are open', async () => {
      const { settle, type, openMenu } = await renderPicker({
        recent: ['👍', '🎉'],
      });
      const marked = () =>
        [
          ...screen
            .getByTestId('picker-grid')
            .querySelectorAll('[data-marked]'),
        ].map(nameOf);
      expect(marked()).toEqual([]);

      fireEvent.pointerMove(cellsIn('Recent')[1]);
      await settle();
      expect(marked()).toEqual(['party popper']);

      fireEvent.pointerOut(cellsIn('Recent')[1]);
      await settle();
      await openMenu(cellsIn('Recent')[0]);
      expect(marked()).toEqual(['thumbs up']);

      await type('rocket');
      expect(marked()).toEqual([nameOf(cellsIn('Results')[0])]);
    });

    it('names the skin tone and marks the emoji it is about', async () => {
      const { settle } = await renderPicker({ recent: ['👍🏽', '🎉'] });
      const [toned, plain] = cellsIn('Recent');

      toned.focus();
      await settle();
      expect(strip()).toHaveTextContent(':+1: · medium skin tone');
      expect(toned).toHaveAttribute('data-marked');

      plain.focus();
      await settle();
      expect(strip()).not.toHaveTextContent('skin tone');
      expect(toned).not.toHaveAttribute('data-marked');
    });

    it('names the highlighted emoji with its shortcode', async () => {
      const { settle } = await renderPicker({
        recent: ['🎉', 'mxc://hs/blobcat'],
        customEmoji: ownEmoji('blobcat'),
      });

      cellsIn('Recent')[0].focus();
      await settle();
      expect(strip()).toHaveTextContent('party popper:tada:');

      cellsIn('Recent')[1].focus();
      await settle();
      expect(strip()).toHaveTextContent(':blobcat:');
    });

    it('names what Enter would pick while searching', async () => {
      const { type } = await renderPicker();

      await type('rocket');

      expect(strip()).toHaveTextContent('rocket:rocket:');
    });

    it('keeps the emoji whose tones are on offer', async () => {
      const { openMenu } = await renderPicker({ recent: ['👍'] });

      await openMenu(cellsIn('Recent')[0]);

      expect(strip()).toHaveTextContent('thumbs up:+1:');
    });

    it('is not in a sheet', async () => {
      await renderPicker({ layout: 'sheet' });

      expect(strip()).toBeNull();
    });
  });

  it('draws larger cells in a sheet', async () => {
    const { host, settle } = await renderPicker();
    expect(columns()).toBe(9);

    host.layout.set('sheet');
    await settle();
    expect(columns()).toBe(7);
  });

  it('draws larger cells for a finger in a panel too', async () => {
    setPointer('coarse');
    await renderPicker();

    expect(columns()).toBe(7);
  });

  it('draws cells that grow with the text size', async () => {
    document.documentElement.style.fontSize = '32px';
    try {
      await renderPicker();
      expect(columns()).toBe(4);
    } finally {
      document.documentElement.style.removeProperty('font-size');
    }
  });

  it('clears the search when shown again', async () => {
    const { host, type, settle } = await renderPicker();
    await type('a');
    grid().scrollTop = 200;
    fireEvent.scroll(grid());
    fireEvent.click(toneButton());
    await settle();

    host.shown.set(2);
    await settle();

    expect(field()).toHaveValue('');
    expect(grid().scrollTop).toBe(0);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('closes the tone menu first on Escape, then asks to be dismissed', async () => {
    const { host, press, openMenu } = await renderPicker({ recent: ['👍'] });
    const seenByHost = vi.fn();
    document.body.addEventListener('keydown', seenByHost);
    await openMenu(cellsIn('Recent')[0]);

    await press('Escape');
    expect(host.dismissals).toBe(0);
    expect(seenByHost).not.toHaveBeenCalled();

    await press('Escape');
    expect(host.dismissals).toBe(1);
    expect(seenByHost).toHaveBeenCalledOnce();
    document.body.removeEventListener('keydown', seenByHost);
  });

  it('asks to be dismissed on Escape in the field, without clearing it', async () => {
    const { host, type } = await renderPicker();
    await type('rocket');

    fireEvent.keyDown(field(), { key: 'Escape' });

    expect(host.dismissals).toBe(1);
    expect(field()).toHaveValue('rocket');
  });

  it('stays open on an Escape that only cancels what an input method is composing', async () => {
    const { host } = await renderPicker();

    fireEvent.keyDown(field(), { key: 'Escape', isComposing: true });

    expect(host.dismissals).toBe(0);
  });

  it('focuses the search field with a mouse, each time it is shown', async () => {
    setPointer('fine');
    const { host, settle } = await renderPicker();
    expect(field()).toHaveFocus();

    field().blur();
    host.shown.set(2);
    await settle();
    expect(field()).toHaveFocus();
  });

  it('leaves focus alone on touch', async () => {
    setPointer('coarse');
    const { host, settle } = await renderPicker();
    host.shown.set(2);
    await settle();

    expect(field()).not.toHaveFocus();
  });
});
