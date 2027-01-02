import { Component, input, model } from '@angular/core';
import { provideTrnIcons } from '@trinity/components/foundations';
import { provideLocaleStub } from '@trinity/runtime/i18n-testing';
import { fireEvent, render, screen, within } from '@trinity/testing';
import * as data from '../emoji/emoji-data';
import {
  TrnPickerAddTemplate,
  TrnPickerImageTemplate,
  TrnPickerStickerActionsTemplate,
} from '../trn-picker-templates';
import { TrnPickerComponent } from '../trn-picker.component';
import type {
  TrnPick,
  TrnPickerImage,
  TrnPickerImageGroup,
  TrnPickerTab,
} from '../trn-picker.model';

vi.mock('../emoji/emoji-data', async (importOriginal) => {
  const actual = await importOriginal<typeof data>();
  return { loadEmojiEntries: vi.fn(actual.loadEmojiEntries) };
});

const WIDTH = 330;
const HEIGHT = 300;
const GAP = 6;

const sticker = (shortcode: string, body = ''): TrnPickerImage => ({
  url: `mxc://hs/${shortcode}`,
  shortcode,
  body,
});
const own: TrnPickerImageGroup<TrnPickerImage> = {
  id: 'own',
  title: 'Your stickers',
  note: 'All rooms',
  images: [sticker('wave', 'Waving blob'), sticker('blobparty')],
  canAdd: true,
};
const pack: TrnPickerImageGroup<TrnPickerImage> = {
  id: 'pack',
  title: 'Blob pack',
  note: 'This room',
  credit: 'Blobs by Someone, CC BY 4.0',
  images: [
    sticker('cheer', 'Party time'),
    ...['one', 'two', 'three', 'four'].map((code) => sticker(code)),
  ],
};

type Stickers = readonly TrnPickerImageGroup<TrnPickerImage>[] | null;

@Component({
  imports: [
    TrnPickerComponent,
    TrnPickerImageTemplate,
    TrnPickerAddTemplate,
    TrnPickerStickerActionsTemplate,
  ],
  template: `
    <trn-picker
      [stickers]="stickers()"
      [(tab)]="tab"
      (picked)="picks.push($event)"
      (dismiss)="dismissals = dismissals + 1"
    >
      <ng-template trnPickerImage let-image>
        <img [src]="image.url" alt="" />
      </ng-template>
      <ng-template trnPickerAdd let-tabbable="tabbable">
        <button [tabIndex]="tabbable ? 0 : -1">Add</button>
      </ng-template>
      <ng-template trnPickerStickerActions>
        <button>Manage</button>
      </ng-template>
    </trn-picker>
  `,
})
class HostComponent {
  readonly stickers = input<Stickers>(null);
  readonly tab = model<TrnPickerTab>('emoji');
  readonly picks: TrnPick<TrnPickerImage, unknown>[] = [];
  dismissals = 0;
}

async function renderPicker(
  stickers: Stickers = [own, pack],
  tab: TrnPickerTab = 'sticker',
) {
  const { fixture } = await render(HostComponent, {
    providers: [provideTrnIcons(), provideLocaleStub()],
    inputs: { stickers, tab },
  });
  const settle = () => fixture.whenStable();
  await settle();
  return {
    host: fixture.componentInstance,
    settle,
    offer: async (next: Stickers) => {
      fixture.componentRef.setInput('stickers', next);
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
    press: async (key: string) => {
      fireEvent.keyDown(document.activeElement!, { key });
      await settle();
    },
  };
}

const field = () => screen.getByTestId<HTMLInputElement>('picker-search');
const tabNamed = (name: string) => screen.getByRole('tab', { name });
const selectedTab = () => screen.getByRole('tab', { selected: true });
const grid = () => screen.getByTestId('picker-grid');
const groups = () => within(grid()).queryAllByRole('group');
const group = (name: string) => within(grid()).getByRole('group', { name });
const buttonsIn = (name: string) => within(group(name)).getAllByRole('button');
/** A sticker's name is on its picture. */
const nameOf = (button: Element) =>
  button.querySelector('[role="img"]')?.ariaLabel ?? button.textContent;
const namesIn = (name: string) => buttonsIn(name).map(nameOf);

describe('TrnPickerComponent with stickers', () => {
  const realMatchMedia = globalThis.matchMedia;

  // jsdom has no layout.
  beforeEach(() => {
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(WIDTH);
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(HEIGHT);
    vi.mocked(data.loadEmojiEntries).mockClear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    globalThis.matchMedia = realMatchMedia;
  });

  function setPointer(pointer: 'fine' | 'coarse') {
    globalThis.matchMedia = ((query: string) => ({
      ...realMatchMedia(query),
      matches: query === `(pointer: ${pointer})`,
    })) as typeof matchMedia;
  }

  describe('tabs', () => {
    it('come in the order Emoji, Stickers, once there are stickers', async () => {
      const { offer } = await renderPicker(null, 'emoji');
      expect(screen.queryByRole('tablist')).toBeNull();

      await offer([pack]);

      const tabs = within(
        screen.getByRole('tablist', { name: 'Picker type' }),
      ).getAllByRole('tab');
      expect(tabs.map((tab) => tab.textContent?.trim())).toEqual([
        'Emoji',
        'Stickers',
      ]);
      expect(selectedTab()).toBe(tabs[0]);
    });

    it('share the search text, which finds stickers on theirs', async () => {
      const { type, click } = await renderPicker(undefined, 'emoji');
      await type('party');
      const sharedField = field();

      await click(tabNamed('Stickers'));

      expect(field()).toBe(sharedField);
      expect(field()).toHaveValue('party');
      expect(namesIn('Your stickers')).toEqual(['blobparty']);
      expect(namesIn('Blob pack')).toEqual(['Party time']);

      await click(tabNamed('Emoji'));
      expect(field()).toHaveValue('party');
      expect(groups()).toHaveLength(1);
      expect(
        within(group('Results')).getByRole('button', {
          name: 'party popper',
        }),
      ).toBeInTheDocument();
    });

    it('name the field and show the skin tone or the host’s actions', async () => {
      const { click } = await renderPicker();
      expect(field()).toHaveAccessibleName('Search stickers');
      expect(screen.getByRole('button', { name: 'Manage' })).toBeVisible();
      expect(screen.queryByRole('button', { name: /^Skin tone/ })).toBeNull();

      await click(tabNamed('Emoji'));

      expect(field()).toHaveAccessibleName('Search emoji');
      expect(screen.queryByRole('button', { name: 'Manage' })).toBeNull();
      expect(screen.getByRole('button', { name: /^Skin tone/ })).toBeVisible();
    });

    it('move focus with the arrows and switch on Enter or Space only', async () => {
      const { host, press } = await renderPicker(undefined, 'emoji');
      tabNamed('Emoji').focus();

      await press('ArrowRight');
      expect(tabNamed('Stickers')).toHaveFocus();
      expect(host.tab()).toBe('emoji');
      await press('Enter');
      expect(host.tab()).toBe('sticker');
      expect(selectedTab()).toBe(tabNamed('Stickers'));

      tabNamed('Stickers').focus();
      await press('ArrowLeft');
      expect(host.tab()).toBe('sticker');
      await press(' ');
      expect(host.tab()).toBe('emoji');
    });

    it('fall back to Emoji while the chosen one is gone, which the host still remembers', async () => {
      const { host, offer } = await renderPicker();

      await offer(null);
      expect(screen.getByTestId('picker-categories')).toBeInTheDocument();
      expect(host.tab()).toBe('sticker');

      await offer([pack]);
      expect(selectedTab()).toBe(tabNamed('Stickers'));
      expect(group('Blob pack')).toBeInTheDocument();
    });

    it.each([
      ['a sticker', () => buttonsIn('Blob pack')[0]],
      ['their tab', () => tabNamed('Stickers')],
      ['the Emoji tab', () => tabNamed('Emoji')],
      [
        'the host’s action',
        () => screen.getByRole('button', { name: 'Manage' }),
      ],
    ])(
      'keep focus in the picker when they go with it on %s',
      async (_, held) => {
        setPointer('fine');
        const { offer } = await renderPicker();

        held().focus();
        await offer(null);
        expect(field()).toHaveFocus();

        setPointer('coarse');
        await offer([pack]);
        held().focus();
        await offer(null);
        expect(screen.getByTestId('picker-skin-tone')).toHaveFocus();
      },
    );

    it('take no focus from elsewhere when they go', async () => {
      setPointer('fine');
      const { offer } = await renderPicker();
      field().blur();

      await offer(null);

      expect(document.body).toHaveFocus();
    });

    it('load the emoji only once theirs is shown', async () => {
      const { click } = await renderPicker();
      expect(data.loadEmojiEntries).not.toHaveBeenCalled();

      await click(tabNamed('Emoji'));

      expect(data.loadEmojiEntries).toHaveBeenCalledOnce();
      expect(
        await screen.findByRole('group', { name: 'Smileys & people' }),
      ).toBeInTheDocument();
    });

    it('put a mouse user in the search field, but leave the keyboard on the tab', async () => {
      setPointer('fine');
      const { host, press, settle } = await renderPicker(undefined, 'emoji');
      tabNamed('Emoji').focus();

      await press('ArrowRight');
      await press('Enter');
      expect(host.tab()).toBe('sticker');
      expect(tabNamed('Stickers')).toHaveFocus();

      fireEvent.click(tabNamed('Emoji'), { detail: 1 });
      await settle();
      expect(host.tab()).toBe('emoji');
      expect(field()).toHaveFocus();
    });

    it('leave focus alone when they are tapped', async () => {
      setPointer('coarse');
      const { settle } = await renderPicker(undefined, 'emoji');

      fireEvent.click(tabNamed('Stickers'), { detail: 1 });
      await settle();

      expect(field()).not.toHaveFocus();
    });
  });

  it('asks to be dismissed on Escape on a sticker', async () => {
    const { host, press } = await renderPicker();
    buttonsIn('Blob pack')[0].focus();

    await press('Escape');

    expect(host.dismissals).toBe(1);
  });

  it('keeps the groups in the order given, each with its note and credit', async () => {
    await renderPicker([pack, own]);

    expect(groups()).toEqual([group('Blob pack'), group('Your stickers')]);
    expect(group('Blob pack')).toHaveAccessibleDescription('This room');
    expect(group('Blob pack')).toHaveTextContent('Blobs by Someone, CC BY 4.0');
    expect(group('Your stickers')).toHaveAccessibleDescription('All rooms');
    expect(group('Your stickers')).not.toHaveTextContent('Blobs by');
  });

  it('gives a credit the height it needs before the next group', async () => {
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(
      function (this: HTMLElement) {
        return this.style.width === `${WIDTH}px` ? 40 : 4000;
      },
    );
    const topOf = (name: string) => {
      const cell =
        buttonsIn(name)[0].closest<HTMLElement>('.picker-grid__cell');
      return Number(/, ([\d.]+)px/.exec(cell!.style.transform)![1]);
    };
    const { offer } = await renderPicker([pack, own]);
    const withCredit = topOf('Your stickers');

    await offer([{ ...pack, credit: undefined }, own]);

    expect(withCredit).toBe(topOf('Your stickers') + 40 + GAP);
  });

  it('draws four to a row', async () => {
    await renderPicker([pack]);

    const tops = buttonsIn('Blob pack').map(
      (button) =>
        button
          .closest<HTMLElement>('.picker-grid__cell')!
          .style.transform.split(', ')[1],
    );
    expect(new Set(tops.slice(0, 4)).size).toBe(1);
    expect(tops[4]).not.toBe(tops[0]);
  });

  it('names a sticker by its description, else its shortcode, and reports it', async () => {
    const { host, click } = await renderPicker([own]);
    expect(namesIn('Your stickers')).toEqual([
      'Waving blob',
      'blobparty',
      'Add',
    ]);

    await click(screen.getByRole('button', { name: 'Waving blob' }));

    expect(host.picks).toEqual([
      { kind: 'image', from: 'sticker', image: own.images[0] },
    ]);
  });

  it('offers the Add tile in a group that is still empty', async () => {
    await renderPicker([{ ...own, images: [] }]);

    expect(namesIn('Your stickers')).toEqual(['Add']);
    expect(screen.getByTestId('picker-empty')).toHaveTextContent(
      'No stickers found.',
    );
  });

  it('says when there are no stickers at all', async () => {
    await renderPicker([]);

    expect(screen.getByTestId('picker-empty')).toHaveTextContent(
      'No stickers found.',
    );
  });

  describe('search', () => {
    it('starts at the top, and so does clearing it', async () => {
      const { type, settle } = await renderPicker();
      const scrollDown = async () => {
        grid().scrollTop = 120;
        fireEvent.scroll(grid());
        await settle();
      };

      await scrollDown();
      await type('o');
      expect(grid().scrollTop).toBe(0);

      await scrollDown();
      await type('');
      expect(grid().scrollTop).toBe(0);
    });

    it('leaves out the Add tile and groups without a match, and says when nothing is left', async () => {
      const { type } = await renderPicker([own, pack]);

      await type('  CHEER ');
      expect(groups()).toEqual([group('Blob pack')]);
      expect(namesIn('Blob pack')).toEqual(['Party time']);
      expect(screen.queryByTestId('picker-empty')).toBeNull();

      await type('qqqq');
      expect(groups()).toEqual([]);
      expect(screen.getByTestId('picker-empty')).toBeInTheDocument();

      await type('');
      expect(namesIn('Your stickers')).toContain('Add');
    });

    it.each(['nevetes', 'NEVETÉS', 'keso'])(
      'finds a sticker for "%s" with or without accents',
      async (text) => {
        const { type } = await renderPicker([
          { ...pack, images: [sticker('késő', 'Nevetés'), sticker('fox')] },
        ]);

        await type(text);

        expect(namesIn('Blob pack')).toEqual(['Nevetés']);
      },
    );

    it('finds stickers with every typed word, in any order', async () => {
      const { type } = await renderPicker();

      await type('time party');
      expect(namesIn('Blob pack')).toEqual(['Party time']);

      // One word in the shortcode, one in the description.
      await type('blob  wave');
      expect(groups()).toEqual([group('Your stickers')]);
      expect(namesIn('Your stickers')).toEqual(['Waving blob']);

      await type('party fox');
      expect(groups()).toEqual([]);
    });

    it('marks the one under the mouse, or the first one found', async () => {
      const { type, settle } = await renderPicker();
      const marked = () =>
        [...grid().querySelectorAll('[data-marked]')].map(nameOf);
      expect(marked()).toEqual([]);

      await type('party');
      expect(marked()).toEqual(['blobparty']);

      fireEvent.pointerMove(
        within(group('Blob pack')).getByRole('button', { name: 'Party time' }),
      );
      await settle();
      expect(marked()).toEqual(['Party time']);
    });

    it('picks the first one found on Enter, and nothing without a search', async () => {
      const { host, type } = await renderPicker();

      fireEvent.keyDown(field(), { key: 'Enter' });
      await type('qqqq');
      fireEvent.keyDown(field(), { key: 'Enter' });
      expect(host.picks).toEqual([]);

      await type('party');
      fireEvent.keyDown(field(), { key: 'Enter' });
      expect(host.picks).toEqual([
        { kind: 'image', from: 'sticker', image: own.images[1] },
      ]);
    });

    it('picks for the text in the field on Enter, before its results are drawn', async () => {
      const { host, type } = await renderPicker();
      await type('party');

      fireEvent.input(field(), { target: { value: 'wave' } });
      fireEvent.keyDown(field(), { key: 'Enter' });
      fireEvent.input(field(), { target: { value: 'qqqq' } });
      fireEvent.keyDown(field(), { key: 'Enter' });

      expect(host.picks).toEqual([
        { kind: 'image', from: 'sticker', image: own.images[0] },
      ]);
    });

    it('goes into the stickers with arrow down', async () => {
      const { type } = await renderPicker();
      await type('time');

      fireEvent.keyDown(field(), { key: 'ArrowDown' });

      await expect
        .poll(() => nameOf(document.activeElement!))
        .toBe('Party time');
    });

    it('announces how many are found', async () => {
      const { type } = await renderPicker();

      await type('party');
      await expect
        .poll(() => screen.getByRole('status').textContent, { timeout: 2000 })
        .toBe('2 results');

      await type('qqqq');
      await expect
        .poll(() => screen.getByRole('status').textContent, { timeout: 2000 })
        .toBe('No stickers found.');
    });

    it('announces the count of the tab it is taken to', async () => {
      const { type, click } = await renderPicker(undefined, 'emoji');
      await type('party');

      await click(tabNamed('Stickers'));

      await expect
        .poll(() => screen.getByRole('status').textContent, { timeout: 2000 })
        .toBe('2 results');
    });
  });
});
