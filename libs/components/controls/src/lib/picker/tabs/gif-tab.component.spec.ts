import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideTrnIcons } from '@trinity/components/foundations';
import { provideLocaleStub } from '@trinity/runtime/i18n-testing';
import { fireEvent, render, screen, within } from '@trinity/testing';
import { Observable, Subject, defer, of } from 'rxjs';
import { TrnPickerGifTemplate } from '../trn-picker-templates';
import { TrnPickerComponent } from '../trn-picker.component';
import type {
  TrnGif,
  TrnGifCategory,
  TrnGifList,
  TrnGifPage,
  TrnGifSource,
  TrnPick,
  TrnPickerImage,
  TrnPickerTab,
} from '../trn-picker.model';

const WIDTH = 326;
const HEIGHT = 300;
const GAP = 6;
const COLUMN = (WIDTH - GAP) / 2;

const gif = (id: string, size: Partial<TrnGif> = {}): TrnGif => ({
  id,
  description: `GIF ${id}`,
  previewUrl: `https://gifs.test/${id}`,
  previewWidth: 200,
  previewHeight: 100,
  ...size,
});
const gifs = (...ids: string[]) => ids.map((id) => gif(id));

interface Request {
  readonly list: TrnGifList;
  readonly cursor: string | null;
  /** Answers it, and leaves it open as a slow network would. */
  answer(items: readonly TrnGif[], next?: string | null): Promise<void>;
  fail(): Promise<void>;
  readonly isDropped: () => boolean;
}

@Component({
  imports: [TrnPickerComponent, TrnPickerGifTemplate],
  template: `
    <trn-picker
      [gifs]="source()"
      [stickers]="stickers()"
      [busy]="busy()"
      [shown]="shown()"
      [(tab)]="tab"
      (picked)="picks.push($event)"
      (dismiss)="dismissals = dismissals + 1"
    >
      <ng-template trnPickerGif let-url let-alt="alt">
        <img [src]="url" [alt]="alt" />
      </ng-template>
    </trn-picker>
  `,
})
class HostComponent {
  readonly source = signal<TrnGifSource<TrnGif> | null>(null);
  readonly stickers = signal<[] | null>(null);
  readonly busy = signal(false);
  readonly shown = signal(1);
  readonly tab = signal<TrnPickerTab>('gif');
  readonly picks: TrnPick<TrnPickerImage, TrnGif>[] = [];
  dismissals = 0;
}

interface Setup {
  tab?: TrnPickerTab;
  categories?:
    readonly TrnGifCategory[] | Observable<readonly TrnGifCategory[]>;
  service?: string;
}

async function renderPicker(setup: Setup = {}) {
  const requests: Request[] = [];
  const favouriteIds = signal<ReadonlySet<string>>(new Set());
  const toggleFavourite = vi.fn(({ id }: TrnGif) =>
    favouriteIds.update((ids) =>
      ids.has(id) ? new Set() : new Set([...ids, id]),
    ),
  );
  const { service = 'KLIPY', categories = [] } = setup;
  const page = vi.fn(
    (list: TrnGifList, cursor: string | null) =>
      new Observable<TrnGifPage<TrnGif>>((subscriber) => {
        const answers = new Subject<TrnGifPage<TrnGif>>();
        answers.subscribe(subscriber);
        requests.push({
          list,
          cursor,
          answer: async (items, next = null) => {
            answers.next({ items, next });
            await settle();
          },
          fail: async () => {
            answers.error(new Error('offline'));
            await settle();
          },
          isDropped: () => subscriber.closed,
        });
      }),
  );
  const { fixture } = await render(HostComponent, {
    providers: [provideTrnIcons(), provideLocaleStub()],
  });
  const host = fixture.componentInstance;
  const settle = () => fixture.whenStable();
  host.tab.set(setup.tab ?? 'gif');
  host.source.set({
    searchLabel: signal(`Search ${service}`),
    attribution: signal(`Powered by ${service}`),
    favouriteIds,
    page,
    categories: () =>
      categories instanceof Observable ? categories : of(categories),
    toggleFavourite,
  });
  await settle();
  return {
    host,
    settle,
    page,
    requests,
    favouriteIds,
    toggleFavourite,
    last: () => requests.at(-1)!,
    type: async (text: string) => {
      fireEvent.input(field(), { target: { value: text } });
      await settle();
    },
    click: async (element: Element) => {
      fireEvent.click(element);
      await settle();
    },
  };
}

const field = () => screen.getByTestId<HTMLInputElement>('picker-search');
const tabNamed = (name: string) => screen.getByRole('tab', { name });
const grid = () => screen.getByTestId('picker-grid');
const cells = () => [
  ...grid().querySelectorAll<HTMLElement>('.picker-grid__cell'),
];
/** Left and top; jsdom writes `translate(5px, 0px)` without its zero. */
const placeOf = (cell: HTMLElement) =>
  (cell.style.transform.match(/[\d.]+/g) ?? [])
    .map(Number)
    .concat(0)
    .slice(0, 2);
const gifButton = (id: string) =>
  within(grid()).getByRole('button', { name: `GIF ${id}` });
const shownGifs = () =>
  [...grid().querySelectorAll('.picker-grid__picture')].map(
    (picture) => picture.ariaLabel,
  );
const starOf = (id: string) =>
  within(gifButton(id).closest<HTMLElement>('.picker-grid__cell')!).getByRole(
    'button',
    { name: /favourites$/, hidden: true },
  );
const chips = () =>
  within(screen.getByRole('group', { name: 'GIFs' })).getAllByRole('button');
const chip = (name: string) =>
  within(screen.getByRole('group', { name: 'GIFs' })).getByRole('button', {
    name,
  });

describe('TrnPickerComponent with GIFs', () => {
  const realMatchMedia = globalThis.matchMedia;

  // jsdom has no layout.
  beforeEach(() => {
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(WIDTH);
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(HEIGHT);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    globalThis.matchMedia = realMatchMedia;
  });

  function setPointer(pointer: 'fine' | 'coarse') {
    globalThis.matchMedia = ((query: string) => ({
      ...realMatchMedia(query),
      matches: query === `(pointer: ${pointer})`,
    })) as typeof matchMedia;
  }

  /** Types, and lets the pause before the request pass. */
  async function search(
    picker: Awaited<ReturnType<typeof renderPicker>>,
    text: string,
  ) {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    fireEvent.input(field(), { target: { value: text } });
    TestBed.tick();
    vi.advanceTimersByTime(350);
    vi.useRealTimers();
    await picker.settle();
  }

  describe('the tab', () => {
    it('comes last, and goes with the source', async () => {
      const { host, settle } = await renderPicker();
      host.stickers.set([]);
      await settle();
      expect(
        screen.getAllByRole('tab').map((tab) => tab.textContent?.trim()),
      ).toEqual(['Emoji', 'Stickers', 'GIFs']);

      host.source.set(null);
      await settle();

      expect(screen.queryByRole('tab', { name: 'GIFs' })).toBeNull();
      expect(host.tab()).toBe('gif');
    });

    it('asks the service nothing until the GIF tab is open', async () => {
      const { page, requests, type, click } = await renderPicker({
        tab: 'emoji',
      });
      await type('cat');
      expect(page).not.toHaveBeenCalled();

      await click(tabNamed('GIFs'));

      expect(requests.map(({ list }) => list)).toEqual([
        { kind: 'search', query: 'cat' },
      ]);
    });

    it('hands focus to the selected tab on touch when it goes', async () => {
      setPointer('coarse');
      const { host, settle } = await renderPicker();
      host.stickers.set([]);
      await settle();
      chip('Trending').focus();

      host.source.set(null);
      await settle();

      expect(tabNamed('Emoji')).toHaveFocus();
    });

    it.each(['KLIPY', 'GIPHY'])(
      'shows %s in the search field and below the GIFs',
      async (service) => {
        await renderPicker({ service });

        expect(field()).toHaveAccessibleName(`Search ${service}`);
        expect(field()).toHaveAttribute('placeholder', `Search ${service}`);
        expect(screen.getByText(`Powered by ${service}`)).toBeVisible();
      },
    );
  });

  it('draws GIFs in two columns, each in its own shape and named', async () => {
    const { last } = await renderPicker();

    await last().answer([gif('a'), gif('b', { previewHeight: 400 }), gif('c')]);

    expect(shownGifs()).toEqual(['GIF a', 'GIF b', 'GIF c']);
    expect(
      cells().map((cell) => ({
        at: placeOf(cell),
        width: cell.style.width,
        height: cell.style.height,
      })),
    ).toEqual([
      { at: [0, 0], width: `${COLUMN}px`, height: `${COLUMN / 2}px` },
      {
        at: [COLUMN + GAP, 0],
        width: `${COLUMN}px`,
        height: `${COLUMN * 2}px`,
      },
      {
        at: [0, COLUMN / 2 + GAP],
        width: `${COLUMN}px`,
        height: `${COLUMN / 2}px`,
      },
    ]);
  });

  it.each([
    ['no width', { previewWidth: 0 }],
    ['no height', { previewHeight: 0 }],
    ['no size at all', { previewWidth: undefined, previewHeight: undefined }],
  ])('draws a GIF with %s as a square', async (_, size) => {
    const { last } = await renderPicker();

    await last().answer([gif('a', size as Partial<TrnGif>)]);

    expect(cells()[0].style.height).toBe(`${COLUMN}px`);
  });

  it('reports a picked GIF', async () => {
    const { host, last, click } = await renderPicker();
    const [first] = gifs('a');
    await last().answer([first]);

    await click(gifButton('a'));

    expect(host.picks).toEqual([{ kind: 'gif', gif: first }]);
  });

  it('takes no second pick while one is being fetched', async () => {
    const { host, last, click, settle } = await renderPicker();
    await last().answer(gifs('a', 'b'));
    expect(grid()).not.toHaveAttribute('aria-busy');

    host.busy.set(true);
    await settle();
    await click(gifButton('b'));

    expect(host.picks).toEqual([]);
    expect(grid()).toHaveAttribute('aria-busy', 'true');
  });

  describe('lists', () => {
    it('start with Trending, mark the chosen one and drop the old answer', async () => {
      const { requests, click } = await renderPicker();
      expect(chips().map((button) => button.textContent?.trim())).toEqual([
        'Trending',
        'Favourites',
        'Recent',
      ]);
      expect(chip('Trending')).toHaveAttribute('aria-pressed', 'true');

      await click(chip('Recent'));
      expect(requests[0].isDropped()).toBe(true);
      await requests[0].answer(gifs('late'));
      await requests[1].answer(gifs('a'));

      expect(requests.map(({ list }) => list.kind)).toEqual([
        'trending',
        'recent',
      ]);
      expect(chip('Trending')).toHaveAttribute('aria-pressed', 'false');
      expect(chip('Recent')).toHaveAttribute('aria-pressed', 'true');
      expect(shownGifs()).toEqual(['GIF a']);
    });

    it.each([
      ['Trending', 'No GIFs found.'],
      ['Favourites', 'Star a GIF to keep it here.'],
      ['Recent', 'GIFs you send show up here.'],
    ])('say when %s has none', async (name, text) => {
      const { last, click } = await renderPicker();
      await click(chip(name));
      expect(screen.queryByTestId('picker-empty')).toBeNull();

      await last().answer([]);

      expect(screen.getByTestId('picker-empty')).toHaveTextContent(text);
    });

    it('start at the top', async () => {
      const { last, click, settle } = await renderPicker();
      await last().answer(gifs('a', 'b', 'c'));
      grid().scrollTop = 90;
      fireEvent.scroll(grid());
      await settle();

      await click(chip('Favourites'));

      expect(grid().scrollTop).toBe(0);
    });

    it('open on Trending again when the picker is shown again', async () => {
      const { host, last, click, settle } = await renderPicker();
      await click(chip('Recent'));
      await last().answer(gifs('a'));

      host.shown.set(2);
      await settle();

      expect(last().list).toEqual({ kind: 'trending' });
      expect(shownGifs()).toEqual([]);
    });
  });

  describe('categories', () => {
    const categories = [
      { term: 'happy', previewUrl: 'https://gifs.test/happy' },
      { term: 'sad', previewUrl: null },
    ];

    it('come before the trending GIFs, which make room for them', async () => {
      const { last, click } = await renderPicker({ categories });
      await last().answer(gifs('a'));

      expect(within(grid()).getByText('Trending')).toBeInTheDocument();
      // The page around the picker decides which heading levels there are.
      expect(screen.queryByRole('heading')).toBeNull();
      // One row of 58 with its gap, then the heading of 32.
      expect(placeOf(cells()[0])).toEqual([0, 96]);

      await click(chip('Favourites'));
      await last().answer(gifs('a'));
      expect(screen.queryByRole('button', { name: 'happy' })).toBeNull();
      expect(placeOf(cells()[0])).toEqual([0, 0]);
    });

    it('leave the first GIF in view when arrow down goes past a panel full of them', async () => {
      const { last, settle } = await renderPicker({
        categories: Array.from({ length: 8 }, (_, i) => ({
          term: `category ${i}`,
          previewUrl: null,
        })),
      });
      await last().answer(gifs('a', 'b'));
      const [, top] = placeOf(cells()[0]);

      fireEvent.keyDown(field(), { key: 'ArrowDown' });
      await settle();

      expect(gifButton('a')).toHaveFocus();
      expect(grid().scrollTop).toBe(top + COLUMN / 2 - HEIGHT);
    });

    describe('that answer after the GIFs', () => {
      const answers = () => new Subject<readonly TrnGifCategory[]>();

      it('hold them back, so that they do not move', async () => {
        const late = answers();
        const { last, settle } = await renderPicker({ categories: late });
        await last().answer(gifs('a'));
        expect(shownGifs()).toEqual([]);
        expect(screen.getByText('Loading…')).toBeInTheDocument();

        late.next(categories);
        await settle();

        expect(placeOf(cells()[0])).toEqual([0, 96]);
      });

      it('let them go when they fail', async () => {
        const late = answers();
        const { last, settle } = await renderPicker({ categories: late });
        await last().answer(gifs('a'));

        late.error(new Error('offline'));
        await settle();

        expect(shownGifs()).toEqual(['GIF a']);
      });

      it('still come after two seconds while there is no GIF to move', async () => {
        vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
        const late = answers();
        const { last, settle } = await renderPicker({ categories: late });
        vi.advanceTimersByTime(2500);
        late.next(categories);
        await settle();

        await last().answer(gifs('a'));

        expect(screen.getByRole('button', { name: 'happy' })).toBeVisible();
        expect(placeOf(cells()[0])).toEqual([0, 96]);
      });

      it('are gone while the picker, shown again, asks for them anew', async () => {
        const late = answers();
        let openings = 0;
        const { host, last, settle } = await renderPicker({
          categories: defer(() => (++openings === 1 ? of(categories) : late)),
        });
        expect(screen.getByRole('button', { name: 'happy' })).toBeVisible();

        host.shown.set(2);
        await settle();

        expect(openings).toBe(2);
        expect(screen.queryByRole('button', { name: 'happy' })).toBeNull();
        await last().answer(gifs('a'));
        expect(shownGifs()).toEqual([]);
        late.next(categories);
        await settle();
        expect(placeOf(cells()[0])).toEqual([0, 96]);
      });

      it('are left out once the GIFs show, after two seconds', async () => {
        vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
        const late = answers();
        const { last, settle } = await renderPicker({ categories: late });
        await last().answer(gifs('a'));
        vi.advanceTimersByTime(1999);
        await settle();
        expect(shownGifs()).toEqual([]);

        vi.advanceTimersByTime(1);
        late.next(categories);
        await settle();

        expect(shownGifs()).toEqual(['GIF a']);
        expect(placeOf(cells()[0])).toEqual([0, 0]);
      });

      it('still come when there are no trending GIFs', async () => {
        const late = answers();
        vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
        const { last, settle } = await renderPicker({ categories: late });
        await last().answer([]);
        vi.advanceTimersByTime(2000);
        await settle();

        late.next(categories);
        await settle();

        expect(screen.getByRole('button', { name: 'happy' })).toBeVisible();
      });

      it('are left out once the GIFs failed, so that Try again stays in place', async () => {
        const late = answers();
        const { last, settle } = await renderPicker({ categories: late });
        await last().fail();

        late.next(categories);
        await settle();

        expect(screen.queryByRole('button', { name: 'happy' })).toBeNull();
        expect(
          screen.getByRole('button', { name: 'Try again' }),
        ).toBeInTheDocument();
      });

      it('hold no other list', async () => {
        const { last, click } = await renderPicker({ categories: answers() });
        await click(chip('Favourites'));

        await last().answer(gifs('a'));

        expect(shownGifs()).toEqual(['GIF a']);
      });
    });

    it('start with the GIFs when there are none', async () => {
      const { last } = await renderPicker({ categories: [] });
      await last().answer(gifs('a'));

      expect(within(grid()).queryByText('Trending')).toBeNull();
      expect(placeOf(cells()[0])).toEqual([0, 0]);
    });

    it('put a chosen one in the search field, with focus there, and search at once', async () => {
      setPointer('fine');
      const { last, settle, type } = await renderPicker({ categories });
      const category = screen.getByRole('button', { name: 'happy' });
      category.focus();

      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
      fireEvent.click(category);
      await settle();

      expect(last().list).toEqual({ kind: 'search', query: 'happy' });
      expect(field()).toHaveValue('happy');
      expect(field()).toHaveFocus();

      await type('happy cat');
      expect(last().list).toEqual({ kind: 'search', query: 'happy' });
    });
  });

  describe('search', () => {
    it('asks once, 350 ms after the last key', async () => {
      const { requests } = await renderPicker();
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
      const type = (text: string) => {
        fireEvent.input(field(), { target: { value: text } });
        TestBed.tick();
      };

      type('c');
      vi.advanceTimersByTime(349);
      type('cat');
      vi.advanceTimersByTime(349);
      type('cat ');
      expect(requests).toHaveLength(1);
      vi.advanceTimersByTime(1);

      expect(requests.slice(1).map(({ list }) => list)).toEqual([
        { kind: 'search', query: 'cat' },
      ]);
    });

    it('drops a late answer for an older search', async () => {
      const picker = await renderPicker();
      const { requests } = picker;
      await search(picker, 'ca');
      await search(picker, 'cat');

      await requests[2].answer(gifs('cat'));
      await requests[1].answer(gifs('car'));

      expect(shownGifs()).toEqual(['GIF cat']);
    });

    it('hides the lists, and returns to Trending when it is cleared', async () => {
      const picker = await renderPicker();
      const { last, click, type } = picker;
      await click(chip('Favourites'));
      await search(picker, 'cat');
      expect(screen.queryByRole('group', { name: 'GIFs' })).toBeNull();

      await type('');

      expect(chip('Trending')).toHaveAttribute('aria-pressed', 'true');
      expect(last().list).toEqual({ kind: 'trending' });
    });

    it('picks the first one found on Enter, never one of an older search', async () => {
      const picker = await renderPicker();
      const { host, last, type } = picker;
      await last().answer(gifs('trend'));
      fireEvent.keyDown(field(), { key: 'Enter' });
      await search(picker, 'cat');
      fireEvent.keyDown(field(), { key: 'Enter' });
      await last().answer(gifs('a', 'b'));
      fireEvent.keyDown(field(), { key: 'Enter' });
      await type('dog');
      fireEvent.keyDown(field(), { key: 'Enter' });

      expect(
        host.picks.map((pick) => pick.kind === 'gif' && pick.gif.id),
      ).toEqual(['a']);
    });

    it('picks nothing on Enter for a new text, before the old results are gone', async () => {
      const picker = await renderPicker();
      const { host, last } = picker;
      await search(picker, 'cat');
      await last().answer(gifs('a'));

      fireEvent.input(field(), { target: { value: 'dog' } });
      fireEvent.keyDown(field(), { key: 'Enter' });
      fireEvent.input(field(), { target: { value: '' } });
      fireEvent.keyDown(field(), { key: 'Enter' });

      expect(host.picks).toEqual([]);
    });

    it('announces how many are shown, or that there are none', async () => {
      const { last, type } = await renderPicker();
      const searchFor = async (query: string) => {
        await type(query);
        await expect.poll(() => last().list).toEqual({ kind: 'search', query });
      };
      const announced = () =>
        expect.poll(() => screen.getByRole('status').textContent, {
          timeout: 2000,
        });

      await searchFor('cat');
      await last().answer(gifs('a', 'b'));
      await announced().toBe('2 results');

      await searchFor('qqqq');
      await last().answer([]);
      await announced().toBe('No GIFs found.');
    });
  });

  describe('loading more', () => {
    it('continues near the end, one request at a time, until the last page', async () => {
      const { requests } = await renderPicker();
      await requests[0].answer(gifs('a'), '2');
      expect(requests.map(({ cursor }) => cursor)).toEqual([null, '2']);

      await requests[1].answer(gifs('b'));
      expect(requests).toHaveLength(2);
      expect(shownGifs()).toEqual(['GIF a', 'GIF b']);
    });

    it('draws a GIF that is on two pages once', async () => {
      const { requests } = await renderPicker();
      await requests[0].answer(gifs('a', 'b', 'a'), '2');
      await requests[1].answer(gifs('b', 'c'));

      expect(shownGifs()).toEqual(['GIF a', 'GIF b', 'GIF c']);
    });

    it('goes on to the next page when one brings nothing new, three in a row at most', async () => {
      const { requests } = await renderPicker();
      await requests[0].answer(gifs('a'), '2');
      await requests[1].answer(gifs('a'), '3');
      await requests[2].answer([], '4');
      await requests[3].answer(gifs('a'), '5');
      await requests[4].answer(gifs('a'), '6');

      expect(requests.map(({ cursor }) => cursor)).toEqual([
        null,
        '2',
        '3',
        '4',
        '5',
      ]);
      expect(screen.queryByText('Loading…')).toBeNull();
    });

    it('keeps the GIFs when it fails, and retries below them', async () => {
      setPointer('fine');
      const { requests, click } = await renderPicker();
      await requests[0].answer(gifs('a'), '2');
      await requests[1].fail();
      expect(shownGifs()).toEqual(['GIF a']);
      expect(screen.getByRole('alert')).toHaveTextContent(
        "Couldn't load GIFs.",
      );

      const retry = screen.getByRole('button', { name: 'Try again' });
      retry.focus();
      await click(retry);
      expect(requests.at(-1)).toMatchObject({
        list: { kind: 'trending' },
        cursor: '2',
      });
      expect(screen.queryByRole('alert')).toBeNull();
      expect(field()).toHaveFocus();
      await requests[2].answer(gifs('b'));

      expect(shownGifs()).toEqual(['GIF a', 'GIF b']);
    });
  });

  it('asks for the missing categories too when the first page is tried again', async () => {
    const categories = [{ term: 'happy', previewUrl: null }];
    const answers: Subject<readonly TrnGifCategory[]>[] = [];
    const { last, click, settle } = await renderPicker({
      categories: defer(() => {
        answers.push(new Subject());
        return answers.at(-1)!;
      }),
    });
    await last().fail();

    await click(screen.getByRole('button', { name: 'Try again' }));
    expect(answers).toHaveLength(2);
    await last().answer(gifs('a'));
    // Held back for them, as when the picker opens.
    expect(shownGifs()).toEqual([]);
    answers[1].next(categories);
    await settle();

    expect(screen.getByRole('button', { name: 'happy' })).toBeVisible();
    expect(placeOf(cells()[0])).toEqual([0, 96]);
  });

  it('asks for everything once when Try again is pressed twice', async () => {
    let asked = 0;
    const { requests, last, settle } = await renderPicker({
      categories: defer(() => {
        asked++;
        return new Subject<readonly TrnGifCategory[]>();
      }),
    });
    await last().fail();

    const retry = screen.getByRole('button', { name: 'Try again' });
    fireEvent.click(retry);
    fireEvent.click(retry);
    await settle();

    expect(asked).toBe(2); // Once when it opened.
    expect(requests).toHaveLength(2);
  });

  it('keeps the categories it has when the first page is tried again', async () => {
    let asked = 0;
    const { last, click } = await renderPicker({
      categories: defer(() => {
        asked++;
        return of([{ term: 'happy', previewUrl: null }]);
      }),
    });
    await last().fail();

    await click(screen.getByRole('button', { name: 'Try again' }));

    expect(asked).toBe(1);
    expect(screen.getByRole('button', { name: 'happy' })).toBeVisible();
  });

  it('asks for no categories when a further page is tried again', async () => {
    let asked = 0;
    const { last, click } = await renderPicker({
      categories: defer(() => {
        asked++;
        return of([]);
      }),
    });
    await last().answer(gifs('a'), '2');
    await last().fail();

    await click(screen.getByRole('button', { name: 'Try again' }));

    expect(asked).toBe(1);
  });

  it('says when the first page fails, and tries again', async () => {
    const { requests, click } = await renderPicker();
    expect(screen.getByText('Loading…')).toBeInTheDocument();
    await requests[0].fail();
    expect(screen.queryByText('Loading…')).toBeNull();
    expect(screen.queryByTestId('picker-empty')).toBeNull();

    await click(screen.getByRole('button', { name: 'Try again' }));
    await requests[1].answer(gifs('a'));

    expect(requests[1].cursor).toBeNull();
    expect(shownGifs()).toEqual(['GIF a']);
  });

  describe('the star', () => {
    it('is named for what it does and keeps the GIF unpicked', async () => {
      const { host, last, click, toggleFavourite } = await renderPicker();
      const [first, second] = gifs('a', 'b');
      await last().answer([first, second]);
      const star = starOf('a');
      expect(star).toHaveAccessibleName('Save to favourites');
      expect(star).toHaveAttribute('tabindex', '-1');

      await click(star);

      expect(toggleFavourite).toHaveBeenCalledExactlyOnceWith(first);
      expect(host.picks).toEqual([]);
      expect(starOf('a')).toBe(star);
      expect(star).toHaveAccessibleName('Remove from favourites');
      expect(starOf('b')).toHaveAccessibleName('Save to favourites');
    });

    it('shows on the GIF under the pointer or with focus, and on saved ones', async () => {
      const { last, settle, favouriteIds } = await renderPicker();
      await last().answer(gifs('a', 'b', 'c'));
      const shownStars = () =>
        ['a', 'b', 'c'].filter(
          (id) => !starOf(id).classList.contains('invisible'),
        );
      favouriteIds.set(new Set(['a']));
      await settle();
      expect(shownStars()).toEqual(['a']);

      gifButton('c').focus();
      await settle();
      expect(shownStars()).toEqual(['a', 'c']);

      fireEvent.pointerMove(gifButton('b'));
      await settle();
      expect(shownStars()).toEqual(['a', 'b']);
    });

    it('has the same action on the menu key and a right click', async () => {
      const { host, last, settle, toggleFavourite } = await renderPicker();
      await last().answer(gifs('a'));

      fireEvent.keyDown(gifButton('a'), { key: 'F10', shiftKey: true });
      await settle();
      expect(starOf('a')).toHaveAccessibleName('Remove from favourites');

      fireEvent.pointerDown(gifButton('a'), { pointerType: 'mouse' });
      fireEvent.contextMenu(gifButton('a'));
      await settle();
      expect(starOf('a')).toHaveAccessibleName('Save to favourites');
      expect(toggleFavourite).toHaveBeenCalledTimes(2);
      expect(host.picks).toEqual([]);
    });

    it('says politely what happened, each time', async () => {
      const warn = vi.spyOn(console, 'warn');
      const { last, click } = await renderPicker();
      await last().answer(gifs('a', 'b'));
      const announcement = screen.getByTestId('gif-announcement');
      expect(announcement).toHaveAttribute('aria-live', 'polite');

      await click(starOf('a'));
      expect(announcement).toHaveTextContent('Saved to favourites');
      const first = announcement.firstElementChild;
      await click(starOf('b'));
      expect(announcement).toHaveTextContent('Saved to favourites');
      expect(announcement.firstElementChild).not.toBe(first);

      await click(starOf('b'));
      expect(announcement).toHaveTextContent('Removed from favourites');
      expect(warn).not.toHaveBeenCalled();
    });

    it('keeps an unstarred GIF in Favourites until the list is opened again', async () => {
      const { requests, last, click, favouriteIds } = await renderPicker();
      favouriteIds.set(new Set(['a']));
      await click(chip('Favourites'));
      await last().answer(gifs('a'));
      const asked = requests.length;

      await click(starOf('a'));
      expect(shownGifs()).toEqual(['GIF a']);
      expect(requests).toHaveLength(asked);

      await click(chip('Trending'));
      await click(chip('Favourites'));
      await last().answer([]);
      expect(shownGifs()).toEqual([]);
    });
  });

  it('asks to be dismissed on Escape on a GIF, a star and a list', async () => {
    const { host, last } = await renderPicker();
    await last().answer(gifs('a'));

    for (const element of [gifButton('a'), starOf('a'), chip('Recent')]) {
      fireEvent.keyDown(element, { key: 'Escape' });
    }

    expect(host.dismissals).toBe(3);
  });
});
