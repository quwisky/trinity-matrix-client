import { signal } from '@angular/core';
import {
  applicationConfig,
  moduleMetadata,
  type Meta,
  type StoryObj,
} from '@storybook/angular-vite';
import { provideTrnIcons } from '@trinity/components/foundations';
import { TrnButton } from '../button/trn-button';
import { TrnEmojiIndex } from './emoji/trn-emoji-index.service';
import { madeUpSource } from './trn-picker-gifs.stories';
import {
  TrnPickerAddTemplate,
  TrnPickerGifTemplate,
  TrnPickerImageTemplate,
  TrnPickerStickerActionsTemplate,
} from './trn-picker-templates';
import { TrnPickerComponent } from './trn-picker.component';
import type {
  TrnGif,
  TrnGifSource,
  TrnPickerImage,
  TrnPickerImageGroup,
  TrnPickerTab,
  TrnRecentEmoji,
  TrnSkinTone,
} from './trn-picker.model';

interface PickerStoryArgs {
  layout: 'panel' | 'sheet';
  skinTone: TrnSkinTone;
  recent: readonly TrnRecentEmoji[];
  customEmoji: TrnPickerImageGroup<TrnPickerImage> | null;
  stickers: readonly TrnPickerImageGroup<TrnPickerImage>[] | null;
  gifs: TrnGifSource<TrnGif> | null;
  tab: TrnPickerTab;
}

function blob(shortcode: string, colour: string): TrnPickerImage {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><path fill="${colour}" d="M4 29V16a12 12 0 0 1 24 0v13z"/><path fill="none" stroke="#222" stroke-width="2" stroke-linecap="round" d="M12 14v1m8-1v1m-9 5q5 5 10 0"/></svg>`;
  return {
    url: `data:image/svg+xml,${encodeURIComponent(svg)}`,
    shortcode,
    body: '',
  };
}

const yellow = blob('blobparty', '#f2c744');
const green = blob('blobcat', '#5fcf8a');
const purple = blob('blobcool', '#b388f5');

const ownStickers: TrnPickerImageGroup<TrnPickerImage> = {
  id: 'own',
  title: 'Your stickers',
  note: 'All rooms',
  images: [yellow, green, purple],
  canAdd: true,
};
const stickers: readonly TrnPickerImageGroup<TrnPickerImage>[] = [
  ownStickers,
  {
    id: 'blobs',
    title: 'Blob pack',
    note: 'This room',
    credit: 'Blobs by the Trinity team, free to use',
    images: [
      blob('blobhello', '#f2c744'),
      blob('blobwink', '#63b3ed'),
      blob('blobblush', '#fc8181'),
      blob('blobparty2', '#5fcf8a'),
      blob('blobsleep', '#b388f5'),
    ],
  },
  {
    id: 'faces',
    title: 'Faces',
    note: 'This room',
    credit:
      'Drawn by many people over many years. Shared under CC BY-SA 4.0, see https://example.org/stickers/faces/licence for all names.',
    images: [blob('smile', '#fc8181'), blob('partyface', '#63b3ed')],
  },
];

const surface =
  'overflow-hidden border border-[var(--trinity-border-overlay)] bg-[var(--trinity-surface-overlay)] [--trinity-entry-surface:var(--trinity-entry-surface-overlay)]';

const meta: Meta<PickerStoryArgs> = {
  title: 'Components/Picker',
  decorators: [
    applicationConfig({ providers: [provideTrnIcons()] }),
    moduleMetadata({
      imports: [
        TrnPickerComponent,
        TrnPickerImageTemplate,
        TrnPickerAddTemplate,
        TrnPickerGifTemplate,
        TrnPickerStickerActionsTemplate,
        TrnButton,
      ],
    }),
  ],
  args: {
    layout: 'panel',
    skinTone: 3,
    recent: [
      ...['🎉', '🚀', '👍🏽', '😂', yellow.url],
      ...['❤', '🔥', '👀', purple.url],
    ].map((emoji) => ({ emoji, total: 1 })),
    customEmoji: {
      id: 'own',
      title: 'Your emoji',
      images: [yellow, green, purple],
      canAdd: true,
    },
    stickers: null,
    gifs: null,
    tab: 'emoji',
  },
  argTypes: {
    tab: { control: 'inline-radio', options: ['emoji', 'sticker', 'gif'] },
    gifs: { control: false },
    layout: { control: 'inline-radio', options: ['panel', 'sheet'] },
    skinTone: { control: 'inline-radio', options: [0, 1, 2, 3, 4, 5] },
  },
  parameters: {
    layout: 'centered',
    docs: {
      description: {
        component:
          'Picks emoji, with skin tones and the host’s own images, stickers and GIFs. Stickers and ' +
          'GIFs have a tab only where the host gives them. The surface around it draws the frame; ' +
          'pictures, the Add tile and the sticker actions are drawn by the host through templates. ' +
          'A host that keeps the picker while it is closed changes `shown` with each opening: that ' +
          'clears the search and returns to the top. `dismiss` comes with Escape once nothing is ' +
          'left to close inside, and asks the host to close its surface.',
      },
    },
  },
  render: (args) => ({
    props: args,
    template: `
      <div [class]="layout === 'sheet'
        ? 'flex h-[41rem] max-h-screen w-screen flex-col rounded-t-[var(--trinity-shape-overlay-radius)] ${surface}'
        : 'rounded-[var(--trinity-shape-overlay-radius)] shadow-overlay ${surface}'">
        <trn-picker
          [layout]="layout"
          [recent]="recent"
          [customEmoji]="customEmoji"
          [stickers]="stickers"
          [gifs]="gifs"
          [(tab)]="tab"
          [(skinTone)]="skinTone"
        >
          <ng-template trnPickerImage let-image>
            <img class="size-full object-contain" [src]="image.url" alt="" />
          </ng-template>
          <ng-template trnPickerAdd let-tabbable="tabbable">
            <button
              type="button"
              class="size-full cursor-pointer text-[1.25rem] text-[var(--trinity-text-muted)]"
              [tabIndex]="tabbable ? 0 : -1"
            ><span role="img" aria-label="Add">+</span></button>
          </ng-template>
          <ng-template trnPickerGif let-url let-alt="alt">
            <img class="size-full object-cover" [src]="url" [alt]="alt" />
          </ng-template>
          <ng-template trnPickerStickerActions>
            <button trnBtn type="button" presentation="link">Manage</button>
          </ng-template>
        </trn-picker>
      </div>
    `,
  }),
};

export default meta;
type Story = StoryObj<PickerStoryArgs>;

export const Panel: Story = {};

/** As in the message box of a room with stickers and GIF search. */
export const AllTabs: Story = { args: { stickers, gifs: madeUpSource() } };

/** With emoji alone, as for a reaction. */
export const WithoutCustomEmoji: Story = {
  args: { customEmoji: null, recent: [], skinTone: 0 },
};

export const Sheet: Story = {
  args: { layout: 'sheet' },
  parameters: { layout: 'fullscreen' },
};

export const Search: Story = {
  play: async ({ canvasElement }) => {
    await elementIn(canvasElement, 'picker-grid');
    const field = await elementIn(canvasElement, 'picker-search');
    (field as HTMLInputElement).value = 'party';
    field.dispatchEvent(new Event('input'));
  },
};

export const Stickers: Story = { args: { stickers, tab: 'sticker' } };

export const StickersInSheet: Story = {
  args: { stickers, tab: 'sticker', layout: 'sheet' },
  parameters: { layout: 'fullscreen' },
};

/** The tab is offered, but no group has one yet. */
export const NoStickers: Story = {
  args: { stickers: [{ ...ownStickers, images: [] }], tab: 'sticker' },
};

export const ManyStickers: Story = {
  args: {
    stickers: [
      {
        ...ownStickers,
        images: Array.from({ length: 200 }, (_, i) =>
          blob(`blob${i}`, `hsl(${i * 23} 70% 70%)`),
        ),
      },
    ],
    tab: 'sticker',
  },
};

/** The text stays when the tab changes. */
export const StickerSearch: Story = {
  ...Search,
  args: { stickers, tab: 'sticker' },
};

export const SkinTones: Story = {
  play: async ({ canvasElement }) => {
    const grid = await elementIn(canvasElement, 'picker-grid');
    grid
      .querySelector('[aria-label="thumbs up"]')
      ?.dispatchEvent(new Event('contextmenu', { bubbles: true }));
  },
};

/** The emoji data loads with the first use; until then the picker keeps its size. */
export const Loading: Story = {
  decorators: [withIndex(() => Promise.resolve())],
};

export const LoadFailed: Story = {
  decorators: [withIndex(() => Promise.reject(new Error('offline')))],
};

/** An index that stays without data. */
function withIndex(load: () => Promise<void>) {
  const useValue = {
    loaded: signal(false),
    entries: signal([]),
    load,
    search: () => [],
    find: () => null,
  };
  return applicationConfig({
    providers: [{ provide: TrnEmojiIndex, useValue }],
  });
}

async function elementIn(
  canvas: HTMLElement,
  testId: string,
): Promise<HTMLElement> {
  for (;;) {
    const element = canvas.querySelector<HTMLElement>(
      `[data-testid="${testId}"]`,
    );
    if (element) {
      return element;
    }
    await new Promise(requestAnimationFrame);
  }
}
