import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GifService } from './gif.service';
import { GifSettingsService } from './gif-settings.service';
import type { GifResult } from './gif.model';

const prefs = vi.hoisted(() => ({
  get: vi.fn(),
  set: vi.fn(),
  remove: vi.fn(),
}));
vi.mock('@capacitor/preferences', () => ({
  Preferences: prefs,
}));

const gif: GifResult = {
  id: '1',
  description: 'Happy Cat',
  previewUrl: 'https://x/tiny',
  previewWidth: 1,
  previewHeight: 1,
  url: 'https://x/gif',
  width: 2,
  height: 2,
};

describe('GifService', () => {
  let gifs: GifService;
  let settings: GifSettingsService;
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    prefs.set.mockResolvedValue(undefined);
    vi.stubGlobal('fetch', fetchMock);
    // jsdom has no object-URL API; the preview path binds bytes as a blob URL.
    URL.createObjectURL = vi.fn(() => 'blob:preview');
    TestBed.configureTestingModule({});
    gifs = TestBed.inject(GifService);
    settings = TestBed.inject(GifSettingsService);
  });

  afterEach(() => vi.unstubAllGlobals());

  it('page() is empty and asks nothing when no key is configured', async () => {
    const page = await firstValueFrom(gifs.page('cat', null));
    expect(page).toEqual({ items: [], next: null });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('page() searches the configured provider and normalizes the results', async () => {
    settings.save('klipy', 'KEY');
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        results: [
          {
            id: '1',
            content_description: 'cat',
            media_formats: {
              gif: { url: 'https://x/gif', dims: [200, 100] },
              tinygif: { url: 'https://x/tiny', dims: [100, 50] },
            },
          },
        ],
      }),
    });
    const { items } = await firstValueFrom(gifs.page('cat', null));
    expect(fetchMock).toHaveBeenCalledOnce();
    const calledUrl = String(fetchMock.mock.calls[0][0]);
    expect(calledUrl).toContain('api.klipy.com');
    expect(calledUrl).toContain('q=cat');
    expect(items).toHaveLength(1);
    expect(items[0].url).toBe('https://x/gif');
  });

  it('page() falls back to trending for a blank query', async () => {
    settings.save('klipy', 'KEY');
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ results: [] }),
    });
    await firstValueFrom(gifs.page('   ', null));
    expect(String(fetchMock.mock.calls[0][0])).toContain('/v2/featured');
  });

  it('page() throws when the response is not ok', async () => {
    settings.save('klipy', 'KEY');
    fetchMock.mockResolvedValue({ ok: false, status: 403 });
    await expect(firstValueFrom(gifs.page('cat', null))).rejects.toThrow(/403/);
  });

  it('aborts a request nobody waits for any more', () => {
    settings.save('klipy', 'KEY');
    fetchMock.mockReturnValue(new Promise(() => undefined));
    const request = gifs.page('cat', null).subscribe();
    const { signal } = fetchMock.mock.calls[0][1] as { signal: AbortSignal };
    expect(signal.aborted).toBe(false);

    request.unsubscribe();

    expect(signal.aborted).toBe(true);
  });

  it('download() fetches the gif url and wraps it as a named image/gif File', async () => {
    const blob = new Blob(['bytes'], { type: 'image/gif' });
    fetchMock.mockResolvedValue({ ok: true, blob: async () => blob });
    const file = await firstValueFrom(gifs.download(gif));
    expect(fetchMock).toHaveBeenCalledWith('https://x/gif');
    expect(file).toBeInstanceOf(File);
    expect(file.type).toBe('image/gif');
    expect(file.name).toBe('happy-cat.gif');
  });

  it('download() rejects when the gif url is not ok', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 404 });
    await expect(firstValueFrom(gifs.download(gif))).rejects.toThrow(/404/);
  });

  it('fetchPreview() fetches the bytes and binds them as a blob object URL', async () => {
    const blob = new Blob(['bytes'], { type: 'image/gif' });
    fetchMock.mockResolvedValue({ ok: true, blob: async () => blob });
    const objectUrl = await firstValueFrom(gifs.fetchPreview('https://x/tiny'));
    expect(fetchMock).toHaveBeenCalledWith('https://x/tiny');
    const bound = vi.mocked(URL.createObjectURL).mock.calls[0][0] as Blob;
    expect(bound.size).toBe(blob.size);
    expect(bound.type).toBe('image/gif');
    expect(objectUrl).toBe('blob:preview');
  });

  it.each([
    ['image/svg+xml', 'application/octet-stream'],
    ['image/svg+xml; charset=utf-8', 'application/octet-stream'],
    ['text/html', 'application/octet-stream'],
    ['', 'application/octet-stream'],
    ['image/webp', 'image/webp'],
    ['Image/GIF; charset=binary', 'image/gif'],
  ])(
    'fetchPreview() binds a response declared %j as a %s blob',
    async (declared, expected) => {
      fetchMock.mockResolvedValue({
        ok: true,
        blob: async () => new Blob(['bytes'], { type: declared }),
      });

      await firstValueFrom(gifs.fetchPreview('https://x/tiny'));

      const bound = vi.mocked(URL.createObjectURL).mock.calls[0][0] as Blob;
      expect(bound.type).toBe(expected);
    },
  );

  const answer = (body: unknown) =>
    fetchMock.mockResolvedValue({ ok: true, json: async () => body });

  const klipyItem = (id: string) => ({
    id,
    media_formats: { gif: { url: `https://x/${id}`, dims: [1, 1] } },
  });

  it('page() continues from a cursor and hands back the next one', async () => {
    settings.save('klipy', 'KEY');
    answer({ results: [klipyItem('1')], next: 'Mw==' });

    const page = await firstValueFrom(gifs.page('cat', 'Mg=='));

    expect(String(fetchMock.mock.calls[0][0])).toContain('pos=Mg%3D%3D');
    expect(page.items.map((item) => item.id)).toEqual(['1']);
    expect(page.next).toBe('Mw==');
  });

  it('categories() is empty on any failure', async () => {
    settings.save('klipy', 'KEY');
    fetchMock.mockResolvedValueOnce({ ok: false, status: 500 });
    fetchMock.mockRejectedValueOnce(new Error('offline'));

    expect(await firstValueFrom(gifs.categories())).toEqual([]);
    expect(await firstValueFrom(gifs.categories())).toEqual([]);
  });

  it('byIds() answers in the order given and leaves out the missing', async () => {
    settings.save('klipy', 'KEY');
    answer({ results: [klipyItem('1'), klipyItem('2')] });

    const found = await firstValueFrom(gifs.byIds(['2', '9', '1']));

    expect(found.map((item) => item.id)).toEqual(['2', '1']);
  });

  it('byIds() skips ids KLIPY would refuse the whole request for', async () => {
    settings.save('klipy', 'KEY');
    answer({ results: [klipyItem('1')] });

    await firstValueFrom(gifs.byIds(['abc', '1']));

    const url = new URL(String(fetchMock.mock.calls[0][0]));
    expect(url.searchParams.get('ids')).toBe('1');
  });

  it('byIds() asks nothing when there is no usable id', async () => {
    settings.save('klipy', 'KEY');

    expect(await firstValueFrom(gifs.byIds([]))).toEqual([]);
    expect(await firstValueFrom(gifs.byIds(['abc']))).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
