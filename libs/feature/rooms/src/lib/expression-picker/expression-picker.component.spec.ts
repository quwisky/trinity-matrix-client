import { signal, type WritableSignal } from '@angular/core';
import { fireEvent, render, within, type RenderResult } from '@trinity/testing';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { MockProvider } from 'ng-mocks';
import { NEVER, of } from 'rxjs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  FavouriteGifsService,
  GifService,
  GifSettingsService,
  RecentGifsPreference,
  type GifProviderId,
} from '@trinity/data-access/gif';
import {
  MediaService,
  PERSONAL_IMAGE_PACK_ID,
  RecentEmojiService,
  type ImagePack,
} from '@trinity/data-access/media';
import {
  ComposerExpressionTabPreference,
  EmojiSkinTonePreference,
  type ComposerExpressionTab,
  type EmojiSkinTone,
} from '@trinity/data-access/timeline';
import {
  TrnEmojiIndex,
  TrnPickerComponent,
} from '@trinity/components/controls';
import { TrnAnchoredOverlayDirective } from '@trinity/components/overlay';
import { AddToMyEmojiService } from '../shared/add-to-my-emoji.service';
import { ExpressionPickerComponent } from './expression-picker.component';

const stickerPack: ImagePack = {
  id: '!pack:hs:fun',
  roomId: '!pack:hs',
  stateKey: 'fun',
  name: 'Fun',
  attribution: null,
  scope: { emoticon: null, sticker: 'account' },
  images: [
    {
      shortcode: 'party',
      url: 'mxc://hs/party',
      body: 'Party parrot',
      mimetype: 'image/png',
      width: 32,
      height: 32,
      info: { mimetype: 'image/png', w: 32, h: 32 },
      usage: ['sticker'],
      packId: '!pack:hs:fun',
    },
  ],
};

const personalImage = (
  shortcode: string,
  usage: ImagePack['images'][number]['usage'],
): ImagePack['images'][number] => ({
  ...stickerPack.images[0],
  shortcode,
  url: `mxc://hs/${shortcode}`,
  body: `${shortcode}.png`,
  usage,
  packId: PERSONAL_IMAGE_PACK_ID,
});

const personalPack: ImagePack = {
  ...stickerPack,
  id: PERSONAL_IMAGE_PACK_ID,
  name: 'Your emoji',
  scope: { emoticon: 'account', sticker: 'account' },
  images: [
    personalImage('wave', ['emoticon']),
    personalImage('stick', ['sticker']),
    personalImage('both', ['emoticon', 'sticker']),
  ],
};

const gifResult = {
  id: 'g1',
  description: 'Happy Cat',
  previewUrl: 'https://x/tiny',
  previewWidth: 1,
  previewHeight: 1,
  url: 'https://x/gif',
  width: 2,
  height: 2,
};

interface Options {
  readonly gifEnabled?: boolean;
  readonly stickerEnabled?: boolean;
  readonly stickerPacks?: readonly ImagePack[];
  readonly remembered?: ComposerExpressionTab;
  readonly presentation?: 'popover' | 'sheet';
  /** The anchored layer's show count, for a panel that layer keeps between opens. */
  readonly shown?: WritableSignal<number>;
  readonly gifBusy?: boolean;
  readonly recent?: readonly string[];
  readonly skinTone?: EmojiSkinTone;
  /** Provide a host that can add images to the personal pack. */
  readonly addImages?: boolean;
}

/** The latest render; queries stay inside its container, since earlier renders are not torn down. */
let view: RenderResult<ExpressionPickerComponent>;

async function renderPanel(options: Options = {}) {
  const remembered = signal<ComposerExpressionTab>(
    options.remembered ?? 'emoji',
  );
  const remember = vi.fn((tab: ComposerExpressionTab) => {
    remembered.set(tab);
    return of({ kind: 'completed' as const });
  });
  const rememberTone = vi.fn(() => of({ kind: 'completed' as const }));
  const record = vi.fn();
  const handlers = {
    emojiPick: vi.fn(),
    gifSelect: vi.fn(),
    stickerSelect: vi.fn(),
    dismiss: vi.fn(),
    manage: vi.fn(),
  };
  const result = await render(ExpressionPickerComponent, {
    inputs: {
      panelId: 'expressions-1',
      gifEnabled: options.gifEnabled ?? true,
      stickerEnabled: options.stickerEnabled ?? true,
      stickerPacks: options.stickerPacks ?? [stickerPack],
      gifBusy: options.gifBusy ?? false,
      presentation: options.presentation ?? 'popover',
    },
    on: handlers,
    providers: [
      ...(options.addImages
        ? [
            {
              provide: AddToMyEmojiService,
              useValue: { available: signal(true), addFiles: vi.fn() },
            },
          ]
        : []),
      ...(options.shown
        ? [
            {
              provide: TrnAnchoredOverlayDirective,
              useValue: {
                shown: options.shown.asReadonly(),
                open: signal(true).asReadonly(),
              },
            },
          ]
        : []),
      MockProvider(ComposerExpressionTabPreference, {
        tab: remembered.asReadonly(),
        remember,
      }),
      MockProvider(EmojiSkinTonePreference, {
        tone: signal(options.skinTone ?? 0).asReadonly(),
        remember: rememberTone,
      }),
      MockProvider(GifSettingsService, {
        provider: signal<GifProviderId>('klipy').asReadonly(),
        configured: signal(true).asReadonly(),
      }),
      MockProvider(GifService, {
        page: vi.fn(() => of({ items: [gifResult], next: null })),
        categories: vi.fn(() => of([])),
        fetchPreview: vi.fn(() => of('blob:gif')),
      }),
      MockProvider(FavouriteGifsService, {
        ids: signal<ReadonlySet<string>>(new Set()).asReadonly(),
        saveFailed: NEVER,
        run: () => of(undefined),
      }),
      MockProvider(RecentGifsPreference, {
        ids: signal<readonly string[]>([]).asReadonly(),
      }),
      MockProvider(MediaService, {
        resolveMedia: vi.fn(() => of('blob:sticker')),
        pin: vi.fn(),
        unpin: vi.fn(),
      }),
      MockProvider(RecentEmojiService, {
        recent: signal(
          (options.recent ?? ['🎉', '👍']).map((emoji) => ({
            emoji,
            total: 1,
          })),
        ).asReadonly(),
        run: () => of(undefined),
        record,
      }),
    ],
  });
  await TestBed.inject(TrnEmojiIndex).load();
  await result.fixture.whenStable();
  view = result;
  return { ...result, remember, rememberTone, handlers, record };
}

const tabNames = () =>
  view.queryAllByRole('tab').map((tab) => tab.textContent?.trim());

/** Every overlay surface drawn inside the panel: the recipe stamps `data-trn-layout`. */
const surfaces = () =>
  Array.from(view.container.querySelectorAll<HTMLElement>('[data-trn-layout]'));

const picker = (fixture: RenderResult<ExpressionPickerComponent>['fixture']) =>
  fixture.debugElement.query(By.directive(TrnPickerComponent))
    .componentInstance as TrnPickerComponent<ImagePack['images'][number]>;

/** What a section of the emoji grid offers, by accessible name. */
const offeredIn = (title: string) =>
  within(view.getByRole('group', { name: title }))
    .getAllByRole('button')
    .map(
      (button) =>
        button.ariaLabel ?? button.querySelector('[role=img]')?.ariaLabel,
    );

describe('ExpressionPickerComponent', () => {
  // jsdom has no layout, and the emoji grid draws only what its size has room for.
  beforeAll(() => {
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(328);
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(300);
  });
  afterAll(() => vi.restoreAllMocks());

  it('offers Emoji, Stickers and GIFs in that order and opens on Emoji the first time', async () => {
    await renderPanel();

    expect(tabNames()).toEqual(['Emoji', 'Stickers', 'GIFs']);
    expect(view.getByRole('tab', { name: 'Emoji' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(view.getByTestId('emoji-picker')).toBeInTheDocument();
  });

  it('hides GIFs when no GIF provider is configured', async () => {
    await renderPanel({ gifEnabled: false });

    expect(tabNames()).toEqual(['Emoji', 'Stickers']);
  });

  it('hides Stickers when the room has no sticker packs', async () => {
    await renderPanel({ stickerEnabled: false, stickerPacks: [] });

    expect(tabNames()).toEqual(['Emoji', 'GIFs']);
  });

  it('renders no tab bar when only Emoji is left', async () => {
    await renderPanel({ gifEnabled: false, stickerEnabled: false });

    expect(view.queryByRole('tablist')).toBeNull();
    expect(view.getByTestId('emoji-picker')).toBeInTheDocument();
  });

  it('opens on the tab this device used last', async () => {
    await renderPanel({ remembered: 'gif' });

    expect(view.getByRole('tab', { name: 'GIFs' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(view.getByTestId('picker-search')).toHaveAccessibleName(
      'Search KLIPY',
    );
  });

  describe('kept by its layer between opens (#1320)', () => {
    async function reopen(
      fixture: RenderResult<ExpressionPickerComponent>['fixture'],
      shown: WritableSignal<number>,
    ) {
      (document.activeElement as HTMLElement | null)?.blur();
      shown.update((count) => count + 1);
      TestBed.tick();
      await fixture.whenStable();
    }

    it('opens on the remembered tab again, like a new panel', async () => {
      const shown = signal(1);
      const { fixture } = await renderPanel({ remembered: 'gif', shown });
      view.getByRole('tab', { name: 'Stickers' }).click();
      await fixture.whenStable();
      // Another panel (the phone's sheet) chose Emoji meanwhile.
      TestBed.inject(ComposerExpressionTabPreference).remember('emoji');

      await reopen(fixture, shown);

      expect(view.getByRole('tab', { name: 'Emoji' })).toHaveAttribute(
        'aria-selected',
        'true',
      );
    });

    it('tells the picker it was shown again', async () => {
      const shown = signal(1);
      const { fixture } = await renderPanel({ shown });

      await reopen(fixture, shown);

      expect(picker(fixture).shown()).toBe(2);
    });
  });

  it('falls back to Emoji when the remembered tab is unavailable', async () => {
    await renderPanel({ remembered: 'sticker', stickerEnabled: false });

    expect(view.getByRole('tab', { name: 'Emoji' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(view.queryByTestId('sticker-picker')).toBeNull();
    expect(
      TestBed.inject(ComposerExpressionTabPreference).remember,
    ).not.toHaveBeenCalled();
  });

  it('shows the chosen tab and remembers it for this device', async () => {
    const { fixture, remember } = await renderPanel();

    view.getByRole('tab', { name: 'Stickers' }).click();
    await fixture.whenStable();

    const stickers = view.getByRole('tab', { name: 'Stickers' });
    expect(stickers).toHaveAttribute('aria-selected', 'true');
    expect(view.getByRole('tab', { name: 'Emoji' })).toHaveAttribute(
      'aria-selected',
      'false',
    );
    expect(remember).toHaveBeenCalledWith('sticker');
    expect(view.getByTestId('sticker-picker')).toBeInTheDocument();
    expect(view.queryByTestId('picker-categories')).toBeNull();
  });

  it('points each tab at its own panel, and shows only the selected one', async () => {
    await renderPanel();

    for (const name of ['GIFs', 'Stickers', 'Emoji']) {
      const tab = view.getByRole('tab', { name });
      const panel = document.getElementById(
        tab.getAttribute('aria-controls') ?? '',
      );
      expect(panel).toHaveAttribute('role', 'tabpanel');
      expect(panel).toHaveAttribute('aria-labelledby', tab.id);
    }
    expect(view.getByRole('tabpanel')).toHaveAccessibleName('Emoji');
  });

  it("leaves the panels out of the tab order: each picker's own controls take focus", async () => {
    await renderPanel();

    for (const panel of view.container.querySelectorAll('[role=tabpanel]')) {
      expect(panel).not.toHaveAttribute('tabindex');
    }
  });

  it('offers an Add tile under Your emoji, above the other emoji', async () => {
    await renderPanel({ addImages: true });

    expect(offeredIn('Your emoji')).toEqual(['Add images']);
    expect(
      view
        .getByRole('group', { name: 'Your emoji' })
        .compareDocumentPosition(
          view.getByRole('group', { name: 'Smileys & People' }),
        ) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('lists the images under Your emoji, then the Add tile', async () => {
    await renderPanel({ addImages: true, stickerPacks: [personalPack] });

    expect(offeredIn('Your emoji')).toEqual([':wave:', ':both:', 'Add images']);
    await vi.waitFor(() =>
      expect(
        [
          ...view
            .getByRole('group', { name: 'Your emoji' })
            .querySelectorAll('img'),
        ].map((img) => img.alt),
      ).toEqual([':wave:', ':both:']),
    );
  });

  it('inserts Your emoji as its :code: and records its address as recent', async () => {
    const { handlers, record } = await renderPanel({
      stickerPacks: [personalPack],
    });

    fireEvent.click(view.getByRole('button', { name: ':wave:' }));

    expect(handlers.emojiPick).toHaveBeenCalledExactlyOnceWith(':wave:');
    expect(record).toHaveBeenCalledExactlyOnceWith('mxc://hs/wave');
  });

  it('shows recent emoji of the account, its own images included', async () => {
    await renderPanel({
      stickerPacks: [personalPack],
      recent: ['🎉', 'mxc://hs/wave', 'mxc://elsewhere/gone', '👍'],
    });

    expect(offeredIn('Frequently Used')).toEqual([
      'party popper',
      ':wave:',
      'thumbs up',
    ]);
  });

  it('reaches the Add tile with the arrow keys, in the one Tab stop of the grid', async () => {
    const { fixture } = await renderPanel({
      addImages: true,
      stickerPacks: [personalPack],
    });
    const add = view.getByRole('button', { name: 'Add images' });
    expect(add.tabIndex).toBe(-1);

    view.getByRole('button', { name: ':both:' }).focus();
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
    await fixture.whenStable();

    expect(add).toHaveFocus();
    expect(add.tabIndex).toBe(0);
  });

  it('shows no Your emoji section where images cannot be added', async () => {
    await renderPanel();

    expect(view.queryByRole('group', { name: 'Your emoji' })).toBeNull();
  });

  it('forwards an emoji pick in the chosen skin tone and records it so', async () => {
    const { handlers, record } = await renderPanel({ skinTone: 3, recent: [] });

    fireEvent.click(view.getByRole('button', { name: 'thumbs up' }));

    expect(handlers.emojiPick).toHaveBeenCalledExactlyOnceWith('👍🏽');
    expect(record).toHaveBeenCalledExactlyOnceWith('👍🏽');
  });

  it('remembers a newly chosen skin tone for this device', async () => {
    const { fixture, rememberTone } = await renderPanel();

    fireEvent.click(view.getByTestId('picker-skin-tone'));
    await fixture.whenStable();
    fireEvent.click(view.getAllByRole('menuitemradio')[5]);

    expect(rememberTone).toHaveBeenCalledExactlyOnceWith(5);
  });

  it('forwards a GIF pick, and draws it from its bytes', async () => {
    const { handlers } = await renderPanel({ remembered: 'gif' });
    const gif = view.getByRole('button', { name: 'Happy Cat' });
    expect(gif.querySelector('img')).toHaveAttribute('src', 'blob:gif');

    fireEvent.click(gif);

    expect(handlers.gifSelect).toHaveBeenCalledExactlyOnceWith(gifResult);
  });

  it('takes no GIF while another is fetched', async () => {
    const { handlers } = await renderPanel({
      remembered: 'gif',
      gifBusy: true,
    });

    fireEvent.click(view.getByRole('button', { name: 'Happy Cat' }));

    expect(handlers.gifSelect).not.toHaveBeenCalled();
  });

  it('forwards a sticker pick and the manage action', async () => {
    const { handlers, record } = await renderPanel({ remembered: 'sticker' });

    fireEvent.click(view.getByRole('button', { name: 'Party parrot' }));
    fireEvent.click(view.getByTestId('manage-image-packs'));

    expect(handlers.stickerSelect).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ shortcode: 'party' }),
    );
    expect(record).not.toHaveBeenCalled();
    expect(handlers.manage).toHaveBeenCalledTimes(1);
  });

  it('lists Your stickers first, then the packs of the room', async () => {
    await renderPanel({
      remembered: 'sticker',
      addImages: true,
      stickerPacks: [stickerPack, personalPack],
    });

    expect(offeredIn('Your stickers')).toEqual([
      'stick.png',
      'both.png',
      'Add images',
    ]);
    expect(offeredIn('Fun')).toEqual(['Party parrot']);
    expect(
      view.getByRole('group', { name: 'Fun' }),
    ).toHaveAccessibleDescription('All rooms');
  });

  it('asks to be dismissed once on Escape from anywhere inside it', async () => {
    const { handlers } = await renderPanel();

    fireEvent.keyDown(view.getByRole('tab', { name: 'Emoji' }), {
      key: 'Escape',
    });
    expect(handlers.dismiss).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(view.getByTestId('picker-search'), { key: 'Escape' });
    expect(handlers.dismiss).toHaveBeenCalledTimes(2);
  });

  it("names the tab row by what it chooses, not with the trigger's name", async () => {
    await renderPanel();

    expect(view.getByRole('tablist')).toHaveAttribute(
      'aria-label',
      'Picker type',
    );
  });

  it("is the emoji picker's width, in rem and clamped to the viewport, as a popover", async () => {
    const { fixture } = await renderPanel();
    const host = fixture.nativeElement as HTMLElement;

    expect(host.style.width).toBe('22rem');
    expect(host.style.maxWidth).toBe('calc(-1rem + 100vw)');
  });

  it('fills the sheet that holds it', async () => {
    const { fixture } = await renderPanel({ presentation: 'sheet' });
    const host = fixture.nativeElement as HTMLElement;

    expect(host.style.width).toBe('100%');
    expect(host.getAttribute('data-presentation')).toBe('sheet');
  });

  it('leaves Escape to the sheet that holds it', async () => {
    const { handlers } = await renderPanel({ presentation: 'sheet' });

    fireEvent.keyDown(view.getByRole('tab', { name: 'Emoji' }), {
      key: 'Escape',
    });

    expect(handlers.dismiss).not.toHaveBeenCalled();
  });

  it('has no close button in a sheet: the tab row holds only the tabs', async () => {
    await renderPanel({ presentation: 'sheet' });
    const tablist = view.getByRole('tablist');

    // The sheet closes by its handle, its backdrop, Escape or a pick.
    expect(view.queryByRole('button', { name: 'Close' })).toBeNull();
    expect(
      view.container.querySelector('[data-testid=dialog-close]'),
    ).toBeNull();
    expect(
      Array.from(tablist.querySelectorAll('button')).every(
        (button) => button.getAttribute('role') === 'tab',
      ),
    ).toBe(true);
  });

  it('goes straight to the emoji grid in a sheet when Emoji is the only tab', async () => {
    await renderPanel({
      presentation: 'sheet',
      gifEnabled: false,
      stickerEnabled: false,
    });

    expect(view.queryByRole('tablist')).toBeNull();
    expect(view.queryByRole('button', { name: 'Close' })).toBeNull();
    expect(view.queryByRole('tabpanel')).toBeNull();
  });

  it('keeps the emoji grid, with its search, when more tabs become available', async () => {
    const { fixture } = await renderPanel({
      gifEnabled: false,
      stickerEnabled: false,
    });
    const grid = view.getByTestId('picker-grid');

    fixture.componentRef.setInput('gifEnabled', true);
    await fixture.whenStable();

    expect(view.getByRole('tablist')).toBeInTheDocument();
    expect(view.getByTestId('picker-grid')).toBe(grid);
    expect(view.getByRole('tabpanel')).toHaveAccessibleName('Emoji');
  });

  it('has no close button of its own as a popover', async () => {
    await renderPanel();

    expect(view.queryByRole('button', { name: 'Close' })).toBeNull();
  });

  it('is one card as a popover: the tabs are its header and the picker sits inside it', async () => {
    await renderPanel();
    const [card, ...others] = surfaces();

    expect(others).toEqual([]);
    expect(card).toHaveAttribute('data-trn-layout', 'popover');
    expect(card).toContainElement(view.getByRole('tablist'));
    expect(card).toContainElement(view.getByRole('tabpanel'));
  });

  it('stays one card whichever tab shows', async () => {
    await renderPanel();

    for (const name of ['GIFs', 'Stickers', 'Emoji']) {
      view.getByRole('tab', { name }).click();
      view.fixture.detectChanges();
      await view.fixture.whenStable();

      expect(surfaces()).toHaveLength(1);
    }
  });

  it('is one card around the emoji grid when Emoji is the only tab', async () => {
    await renderPanel({ gifEnabled: false, stickerEnabled: false });
    const [card, ...others] = surfaces();

    expect(others).toEqual([]);
    expect(card).toContainElement(view.getByTestId('emoji-picker'));
  });

  it('draws no card in a sheet, where the sheet is the only surface', async () => {
    await renderPanel({ presentation: 'sheet', remembered: 'gif' });

    expect(view.getByTestId('gif-list-trending')).toBeInTheDocument();
    expect(surfaces()).toEqual([]);
  });

  it.each([
    ['popover', 'panel'],
    ['sheet', 'sheet'],
  ] as const)('lays the picker out for a %s', async (presentation, layout) => {
    const { fixture } = await renderPanel({ presentation });

    expect(picker(fixture).layout()).toBe(layout);
  });
});
