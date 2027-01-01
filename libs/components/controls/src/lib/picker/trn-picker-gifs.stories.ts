import { signal } from '@angular/core';
import {
  applicationConfig,
  moduleMetadata,
  type Meta,
  type StoryObj,
} from '@storybook/angular-vite';
import { provideTrnIcons } from '@trinity/components/foundations';
import { of, throwError } from 'rxjs';
import { TrnPickerGifTemplate } from './trn-picker-templates';
import { TrnPickerComponent } from './trn-picker.component';
import type {
  TrnGif,
  TrnGifCategory,
  TrnGifList,
  TrnGifSource,
} from './trn-picker.model';

interface GifStoryArgs {
  layout: 'panel' | 'sheet';
  source: TrnGifSource<TrnGif>;
  busy: boolean;
}

const PAGE_SIZE = 12;
const PAGES = 4;
const PICTURES = ['🐱', '🐶', '🥳', '🎉', '🪩', '💃', '🎈', '🎂'];

/** Drawn here: a story asks no GIF service for anything. */
function picture(emoji: string, hue: number, width: number, height: number) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}"><rect width="100%" height="100%" fill="hsl(${hue} 60% 55%)"/><text x="50%" y="50%" font-size="52" text-anchor="middle" dominant-baseline="central">${emoji}</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

function madeUpGif(list: string, index: number): TrnGif {
  const previewWidth = 160;
  const previewHeight = [96, 140, 120, 84, 150][index % 5];
  const emoji = PICTURES[index % PICTURES.length];
  return {
    id: `${list}-${index}`,
    description: `${emoji} ${index + 1}`,
    previewUrl: picture(emoji, index * 47, previewWidth, previewHeight),
    previewWidth,
    previewHeight,
  };
}

const categories: readonly TrnGifCategory[] = [
  'happy',
  'applause',
  'thank you',
  'good night',
  'good morning',
  'birthday',
  'sorry',
  'love',
].map((term, i) => ({
  term,
  previewUrl: picture(PICTURES[i], 30 + i * 80, 160, 58),
}));

/** Pages of made-up GIFs; the favourites are the ones starred here. */
function madeUpSource(
  page: TrnGifSource<TrnGif>['page'] = madeUpPage,
): TrnGifSource<TrnGif> {
  const favouriteIds = signal<ReadonlySet<string>>(new Set(['party-0']));
  return {
    searchLabel: signal('Search KLIPY'),
    attribution: signal('Powered by KLIPY'),
    favouriteIds,
    page,
    categories: () => of(categories),
    toggleFavourite: ({ id }) =>
      favouriteIds.update((ids) => {
        const next = new Set(ids);
        return next.delete(id) ? next : next.add(id);
      }),
  };
}

function madeUpPage(list: TrnGifList, cursor: string | null) {
  if (list.kind === 'favourites' || list.kind === 'recent') {
    return of({ items: [], next: null });
  }
  const name = list.kind === 'search' ? list.query : list.kind;
  const page = Number(cursor ?? 0);
  const items = Array.from({ length: PAGE_SIZE }, (_, i) =>
    madeUpGif(name, page * PAGE_SIZE + i),
  );
  return of({ items, next: page + 1 < PAGES ? `${page + 1}` : null });
}

const surface =
  'overflow-hidden border border-[var(--trinity-border-overlay)] bg-[var(--trinity-surface-overlay)] [--trinity-entry-surface:var(--trinity-entry-surface-overlay)]';

const meta: Meta<GifStoryArgs> = {
  title: 'Components/Picker/GIFs',
  decorators: [
    applicationConfig({ providers: [provideTrnIcons()] }),
    moduleMetadata({ imports: [TrnPickerComponent, TrnPickerGifTemplate] }),
  ],
  args: { layout: 'panel', busy: false },
  argTypes: {
    layout: { control: 'inline-radio', options: ['panel', 'sheet'] },
    source: { control: false },
  },
  parameters: {
    layout: 'centered',
    docs: {
      description: {
        component:
          'The picker’s GIF tab. The host’s source object answers every list, page by page, and ' +
          'keeps the favourites; the host draws the pictures through a template.',
      },
    },
  },
  render: (args) => ({
    props: args,
    template: `
      <div [class]="layout === 'sheet'
        ? 'flex h-[41rem] max-h-screen w-screen flex-col rounded-t-[var(--trinity-shape-overlay-radius)] ${surface}'
        : 'rounded-[var(--trinity-shape-overlay-radius)] shadow-overlay ${surface}'">
        <trn-picker tab="gif" [layout]="layout" [gifs]="source" [busy]="busy" [stickers]="[]">
          <ng-template trnPickerGif let-url let-alt="alt">
            <img class="size-full object-cover" [src]="url" [alt]="alt" />
          </ng-template>
        </trn-picker>
      </div>
    `,
  }),
};

export default meta;
type Story = StoryObj<GifStoryArgs>;

/** More pages load near the end. */
export const Browse: Story = { args: { source: madeUpSource() } };

export const InSheet: Story = {
  args: { source: madeUpSource(), layout: 'sheet' },
  parameters: { layout: 'fullscreen' },
};

export const Search: Story = {
  args: { source: madeUpSource() },
  play: async ({ canvasElement }) => {
    const field = canvasElement.querySelector<HTMLInputElement>(
      '[data-testid="picker-search"]',
    )!;
    field.value = 'party';
    field.dispatchEvent(new Event('input'));
  },
};

export const NoFavourites: Story = {
  args: { source: madeUpSource() },
  play: async ({ canvasElement }) => {
    canvasElement
      .querySelector<HTMLElement>('[data-testid="gif-list-favourites"]')!
      .click();
  },
};

export const Failed: Story = {
  args: { source: madeUpSource(() => throwError(() => new Error('offline'))) },
};

/** What is there stays, with the way to try again below it. */
export const LoadingMoreFailed: Story = {
  args: {
    source: madeUpSource((list, cursor) =>
      cursor
        ? throwError(() => new Error('offline'))
        : of({
            items: [madeUpGif('trending', 0), madeUpGif('trending', 1)],
            next: '1',
          }),
    ),
  },
  play: async ({ canvasElement }) => {
    const grid = canvasElement.querySelector('[data-testid="picker-grid"]')!;
    while (!grid.querySelector('[role="alert"]')) {
      await new Promise(requestAnimationFrame);
    }
    grid.scrollTop = grid.scrollHeight;
  },
};
