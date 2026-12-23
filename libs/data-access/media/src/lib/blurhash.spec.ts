import { afterEach, describe, expect, it, vi } from 'vitest';
import { BLURHASH_EDGE_PX, decodeBlurhash, encodeBlurhash } from './blurhash';

describe('decodeBlurhash', () => {
  it('decodes a valid hash to a square of RGBA pixels', async () => {
    const pixels = await decodeBlurhash('LEHV6nWB2yk8pyo0adR*.7kCMdnj');

    expect(pixels).toHaveLength(BLURHASH_EDGE_PX * BLURHASH_EDGE_PX * 4);
  });

  it.each([
    ['empty', ''],
    ['too short', 'LEHV'],
    ['the wrong length for its component count', 'LEHV6nWB2yk8pyo0adR*.7kCMdn'],
    ['outside the base83 alphabet', 'LEHV6nWB2yk8pyo0adR*.7kCMd"<'],
    ['not a string', 42 as unknown as string],
  ])('yields nothing for a hash that is %s', async (_name, hash) => {
    await expect(decodeBlurhash(hash)).resolves.toBeNull();
  });
});

describe('encodeBlurhash', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** jsdom decodes no images: a grey bitmap and a canvas that reads it back. */
  const stubImageDecoding = () => {
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => ({ width: 640, height: 320, close: vi.fn() })),
    );
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
      getImageData: (_x: number, _y: number, w: number, h: number) => ({
        data: new Uint8ClampedArray(w * h * 4).fill(128),
      }),
    } as unknown as CanvasRenderingContext2D);
  };

  it('encodes a hash that decodes again', async () => {
    stubImageDecoding();

    const hash = await encodeBlurhash(new Blob(['jpeg']));

    expect(await decodeBlurhash(hash ?? '')).not.toBeNull();
  });

  it('yields nothing when the image cannot be decoded', async () => {
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(() => Promise.reject(new Error('undecodable'))),
    );

    await expect(encodeBlurhash(new Blob(['x']))).resolves.toBeNull();
  });

  it('yields nothing where there is no canvas', async () => {
    stubImageDecoding();
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(null);

    await expect(encodeBlurhash(new Blob(['x']))).resolves.toBeNull();
  });
});
