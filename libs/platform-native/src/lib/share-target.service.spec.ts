import { TestBed } from '@angular/core/testing';
import { Capacitor } from '@capacitor/core';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from 'vitest';
import { ShareTargetService, type InboundShare } from './share-target.service';

const plugin = vi.hoisted(() => ({
  pending: vi.fn(),
  copy: vi.fn(),
  discard: vi.fn(),
  addListener: vi.fn(),
}));
vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: vi.fn(() => true),
    isPluginAvailable: vi.fn(() => true),
    convertFileSrc: (path: string) => `https://localhost/_file_${path}`,
  },
  registerPlugin: vi.fn(() => plugin),
}));

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function service(): ShareTargetService {
  TestBed.configureTestingModule({ providers: [ShareTargetService] });
  return TestBed.inject(ShareTargetService);
}

describe('ShareTargetService', () => {
  let arrive: () => void;
  const remove = vi.fn(async () => undefined);

  beforeEach(() => {
    (Capacitor.isNativePlatform as unknown as Mock).mockReturnValue(true);
    plugin.pending.mockReset().mockResolvedValue({ share: null });
    plugin.copy.mockReset();
    plugin.discard.mockReset().mockResolvedValue(undefined);
    remove.mockClear();
    plugin.addListener
      .mockReset()
      .mockImplementation(async (_event, listener) => {
        arrive = listener;
        return { remove };
      });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('hands over nothing off a native host', async () => {
    (Capacitor.isNativePlatform as unknown as Mock).mockReturnValue(false);
    const seen: InboundShare[] = [];

    service().received.subscribe((share) => seen.push(share));
    await settle();

    expect(plugin.pending).not.toHaveBeenCalled();
    expect(seen).toEqual([]);
  });

  it('takes the share that started the app, then each one that arrives', async () => {
    plugin.pending.mockResolvedValueOnce({
      share: { id: 'a', text: 'https://example.org', fileCount: 0 },
    });
    const seen: InboundShare[] = [];
    const sub = service().received.subscribe((share) => seen.push(share));
    await settle();

    plugin.pending.mockResolvedValueOnce({
      share: { id: 'b', text: '', fileCount: 2 },
    });
    arrive();
    await settle();
    // The second stays in the host until the first has been placed.
    expect(seen).toHaveLength(1);
    seen[0].discard();
    await settle();

    expect(seen.map(({ text, fileCount }) => ({ text, fileCount }))).toEqual([
      { text: 'https://example.org', fileCount: 0 },
      { text: '', fileCount: 2 },
    ]);
    sub.unsubscribe();
    await settle();
    expect(remove).toHaveBeenCalledOnce();
  });

  it('takes every share that waits, not only the first', async () => {
    plugin.pending
      .mockResolvedValueOnce({ share: { id: 'a', text: 'one', fileCount: 0 } })
      .mockResolvedValueOnce({ share: { id: 'b', text: 'two', fileCount: 0 } });
    const seen: InboundShare[] = [];

    service().received.subscribe((share) => seen.push(share));
    await settle();
    expect(seen.map(({ text }) => text)).toEqual(['one']);
    expect(plugin.pending).toHaveBeenCalledOnce();

    seen[0].discard();
    await settle();

    expect(seen.map(({ text }) => text)).toEqual(['one', 'two']);
  });

  it('leaves the rest in the host when the subscriber leaves while a share is placed', async () => {
    plugin.pending.mockResolvedValue({
      share: { id: 'a', text: 'one', fileCount: 0 },
    });
    const seen: InboundShare[] = [];
    const sub = service().received.subscribe((share) => seen.push(share));
    await settle();

    sub.unsubscribe();
    seen[0].discard();
    await settle();

    expect(plugin.pending).toHaveBeenCalledOnce();
  });

  it('keeps a share the host hands over after the subscriber left, for the next one', async () => {
    plugin.pending.mockResolvedValueOnce({
      share: { id: 'a', text: 'shared as the app locked', fileCount: 0 },
    });
    const target = service();
    // App lock came down between the question and the host's answer.
    target.received.subscribe().unsubscribe();
    await settle();
    expect(plugin.discard).not.toHaveBeenCalled();

    const seen: InboundShare[] = [];
    target.received.subscribe((share) => seen.push(share));
    await settle();

    expect(seen.map(({ text }) => text)).toEqual(['shared as the app locked']);
  });

  it('hands a late answer to the subscriber that is there by then', async () => {
    plugin.pending.mockResolvedValueOnce({
      share: { id: 'a', text: 'shared as the app locked', fileCount: 0 },
    });
    const target = service();
    const seen: InboundShare[] = [];
    // Locked and unlocked again before the host answered.
    target.received.subscribe().unsubscribe();
    target.received.subscribe((share) => seen.push(share));
    await settle();

    expect(seen.map(({ text }) => text)).toEqual(['shared as the app locked']);
  });

  it('hands over a kept share before the ones still in the host', async () => {
    plugin.pending
      .mockResolvedValueOnce({ share: { id: 'a', text: 'kept', fileCount: 0 } })
      .mockResolvedValueOnce({ share: { id: 'b', text: 'new', fileCount: 0 } });
    const target = service();
    target.received.subscribe().unsubscribe();
    await settle();

    const seen: InboundShare[] = [];
    target.received.subscribe((share) => seen.push(share));
    await settle();
    seen[0].discard();
    await settle();

    expect(seen.map(({ text }) => text)).toEqual(['kept', 'new']);
  });

  it('stops quietly when the host fails, and asks for the rest at the next share', async () => {
    plugin.pending
      .mockResolvedValueOnce({ share: { id: 'a', text: 'one', fileCount: 0 } })
      .mockRejectedValueOnce(new Error('host busy'))
      .mockResolvedValueOnce({ share: { id: 'b', text: 'two', fileCount: 0 } });
    const seen: InboundShare[] = [];
    service().received.subscribe((share) => seen.push(share));
    await settle();
    seen[0].discard();
    await settle();
    expect(seen.map(({ text }) => text)).toEqual(['one']);

    arrive();
    await settle();

    expect(seen.map(({ text }) => text)).toEqual(['one', 'two']);
  });

  it.each([
    null,
    { share: null },
    { share: { text: 'no id' } },
    { share: { id: 'a', text: '', fileCount: 0 } },
  ])('ignores an answer that is not a share: %j', async (answer) => {
    plugin.pending.mockResolvedValueOnce(answer);
    const seen: InboundShare[] = [];

    service().received.subscribe((share) => seen.push(share));
    await settle();

    expect(seen).toEqual([]);
  });

  it('reads the copied files under the limit, counts the rest and discards the copies', async () => {
    plugin.pending.mockResolvedValueOnce({
      share: { id: 'a', text: '', fileCount: 2 },
    });
    plugin.copy.mockResolvedValue({
      files: [
        { path: 'file:///cache/0-a.png', name: 'a.png', mimeType: 'image/png' },
        { nonsense: true },
      ],
      oversized: 1,
    });
    const fetched = vi.fn(async () => new Response('png'));
    vi.stubGlobal('fetch', fetched);
    const seen: InboundShare[] = [];
    service().received.subscribe((share) => seen.push(share));
    await settle();

    const loaded = await seen[0].load(1000);

    expect(plugin.copy).toHaveBeenCalledWith({ id: 'a', maxBytes: 1000 });
    expect(fetched).toHaveBeenCalledWith(
      'https://localhost/_file_file:///cache/0-a.png',
    );
    expect(loaded.oversized).toBe(1);
    // The entry the host could not describe.
    expect(loaded.unreadable).toBe(1);
    expect(
      loaded.files.map((file) => [file.name, file.type, file.size]),
    ).toEqual([['a.png', 'image/png', 3]]);
    expect(plugin.discard).toHaveBeenCalledWith({ id: 'a' });
  });

  it('discards the copies when they cannot be read', async () => {
    plugin.pending.mockResolvedValueOnce({
      share: { id: 'a', text: '', fileCount: 1 },
    });
    plugin.copy.mockRejectedValue(new Error('gone'));
    const seen: InboundShare[] = [];
    service().received.subscribe((share) => seen.push(share));
    await settle();

    await expect(seen[0].load(1000)).rejects.toThrow('gone');
    expect(plugin.discard).toHaveBeenCalledWith({ id: 'a' });
  });
});
