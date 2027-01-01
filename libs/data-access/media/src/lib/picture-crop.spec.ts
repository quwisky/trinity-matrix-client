import type { MatrixClient } from 'matrix-js-sdk';
import { firstValueFrom } from 'rxjs';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from 'vitest';
import {
  GIF_IMAGE,
  GIF_TRAILER,
  animatedGif,
  gifFile,
} from './image-metadata/gif-metadata.fixture';
import {
  PNG_IDAT,
  PNG_IHDR,
  PNG_SIGNATURE,
  WEBP_VP8L,
  ascii,
  box,
  concat,
  identifyingJpeg,
  pngChunk,
  vp8x,
  webpFile,
} from './image-metadata/image-metadata.fixture';
import { UnsupportedPhotoError, uploadPhoto } from './photo-upload';
import { cropPicture, openPicture } from './picture-crop';

interface FakeBitmap {
  readonly width: number;
  readonly height: number;
  readonly close: ReturnType<typeof vi.fn>;
}

const WEBP_ANIMATION = 0x02;

describe('openPicture', () => {
  const createBitmap = vi.fn();
  let bitmaps: FakeBitmap[];
  let decodedSize: { width: number; height: number };
  const picture = (bytes: BlobPart, name: string, type: string) =>
    new File([bytes], name, { type });
  const photo = () => picture(identifyingJpeg(), 'me.jpg', 'image/jpeg');

  beforeEach(() => {
    bitmaps = [];
    decodedSize = { width: 4000, height: 2000 };
    createBitmap.mockReset();
    createBitmap.mockImplementation(
      async (_source: unknown, options: ImageBitmapOptions = {}) => {
        const bitmap = {
          width: options.resizeWidth ?? decodedSize.width,
          height: options.resizeHeight ?? decodedSize.height,
          close: vi.fn(),
        };
        bitmaps.push(bitmap);
        return bitmap;
      },
    );
    vi.stubGlobal('createImageBitmap', createBitmap);
  });

  afterEach(() => vi.unstubAllGlobals());

  const animations = [
    ['image/gif', gifFile(GIF_IMAGE, GIF_IMAGE, GIF_TRAILER)],
    ['image/webp', webpFile(vp8x(WEBP_ANIMATION), WEBP_VP8L)],
    [
      'image/png',
      concat(
        PNG_SIGNATURE,
        PNG_IHDR,
        pngChunk('acTL', new Uint8Array(8)),
        PNG_IDAT,
      ),
    ],
  ] as const;

  it.each(animations)('hands an animated %s back', async (type, bytes) => {
    const file = picture(bytes, 'me', type);

    const opened = await openPicture(file);

    expect(opened.kind === 'animated' && opened.file).toBe(file);
    expect(bitmaps).toHaveLength(1);
    expect(bitmaps[0].close).toHaveBeenCalledOnce();
  });

  it.each(
    animations.flatMap(([type, bytes]) =>
      ['', 'image/apng', 'image/jpeg'].map(
        (statedType) => [type, statedType, bytes] as const,
      ),
    ),
  )(
    'keeps an animated %s with the type "%s" animated in the upload',
    async (type, statedType, bytes) => {
      const uploadContent = vi
        .fn()
        .mockResolvedValue({ content_uri: 'mxc://hs/p' });
      const client = { uploadContent } as unknown as MatrixClient;

      const opened = await openPicture(picture(bytes, 'me', statedType));
      if (opened.kind !== 'animated') throw new Error('opened as a still');
      await firstValueFrom(uploadPhoto(client, opened.file));

      const [uploaded, options] = uploadContent.mock.calls[0];
      expect(uploaded).toBe(opened.file);
      expect(new Uint8Array(await uploaded.arrayBuffer())).toEqual(bytes);
      expect(options).toMatchObject({ type });
    },
  );

  it('opens a GIF with one frame as a still picture', async () => {
    const opened = await openPicture(
      picture(animatedGif(1), 'me.gif', 'image/gif'),
    );

    expect(opened).toEqual({ kind: 'still', bitmap: bitmaps[0] });
  });

  it('shrinks a huge picture to 4096 px and frees the big one', async () => {
    decodedSize = { width: 8000, height: 6000 };

    const opened = await openPicture(photo());

    expect(createBitmap).toHaveBeenLastCalledWith(bitmaps[0], {
      resizeWidth: 4096,
      resizeHeight: 3072,
      resizeQuality: 'high',
    });
    expect(opened).toEqual({ kind: 'still', bitmap: bitmaps[1] });
    expect(bitmaps[0].close).toHaveBeenCalledOnce();
    expect(bitmaps[1].close).not.toHaveBeenCalled();
  });

  it('keeps a picture within 4096 px as it is', async () => {
    decodedSize = { width: 4096, height: 50 };

    const file = photo();
    const opened = await openPicture(file);

    expect(opened).toEqual({ kind: 'still', bitmap: bitmaps[0] });
    expect(createBitmap).toHaveBeenCalledExactlyOnceWith(file, {
      imageOrientation: 'from-image',
    });
    expect(bitmaps[0].close).not.toHaveBeenCalled();
  });

  it('converts an iPhone photo before opening it, at most 4096 px', async () => {
    decodedSize = { width: 8000, height: 6000 };
    const jpeg = new Blob(['jpeg'], { type: 'image/jpeg' });
    const canvasSizes: string[] = [];
    vi.stubGlobal(
      'OffscreenCanvas',
      class {
        constructor(width: number, height: number) {
          canvasSizes.push(`${width}x${height}`);
        }
        getContext() {
          return { drawImage: vi.fn() };
        }
        async convertToBlob() {
          return jpeg;
        }
      },
    );
    const heic = box('ftyp', ascii('heic\0\0\0\0mif1heic'));

    await openPicture(picture(heic, 'IMG_1234.HEIC', 'image/heic'));

    expect(canvasSizes).toEqual(['4096x3072']);
    expect(createBitmap.mock.calls[1][0]).toMatchObject({
      name: 'IMG_1234.jpg',
      type: 'image/jpeg',
    });
  });

  it.each([
    ['logo.svg', 'image/svg+xml'],
    ['logo.png', 'image/png'],
  ])('refuses an SVG named %s', async (name, type) => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"/>';

    await expect(openPicture(picture(svg, name, type))).rejects.toBeInstanceOf(
      UnsupportedPhotoError,
    );
    expect(createBitmap).not.toHaveBeenCalled();
  });

  it.each([
    ['a still picture', photo()],
    ['an animated GIF', picture(animatedGif(2), 'me.gif', 'image/gif')],
  ])('refuses %s this device cannot read', async (_label, file) => {
    const cause = new Error('cannot decode');
    createBitmap.mockRejectedValue(cause);

    const refusal = await openPicture(file).catch((error: unknown) => error);

    expect(refusal).toBeInstanceOf(UnsupportedPhotoError);
    expect((refusal as UnsupportedPhotoError).cause).toBe(cause);
  });

  it('refuses a huge picture that cannot be shrunk, and frees it', async () => {
    const big = { width: 8000, height: 6000, close: vi.fn() };
    createBitmap
      .mockReset()
      .mockResolvedValueOnce(big)
      .mockRejectedValueOnce(new Error('out of memory'));

    await expect(openPicture(photo())).rejects.toBeInstanceOf(
      UnsupportedPhotoError,
    );
    expect(big.close).toHaveBeenCalledOnce();
  });
});

describe('cropPicture', () => {
  const source = {} as ImageBitmap;
  const crop = { centreX: 1500, centreY: 1000, side: 2000, turns: 0 };
  let calls: [string, ...unknown[]][];
  let getContext: MockInstance<HTMLCanvasElement['getContext']>;
  let smoothingWhenDrawn: string;
  let alpha: number;
  let encode: (type: string) => Blob | null;

  beforeEach(() => {
    calls = [];
    alpha = 255;
    encode = (type) => new Blob(['encoded'], { type });
    const record =
      (name: string) =>
      (...args: unknown[]) =>
        void calls.push([name, ...args]);
    const context = {
      imageSmoothingQuality: 'low',
      translate: record('translate'),
      rotate: record('rotate'),
      scale: record('scale'),
      drawImage: (...args: unknown[]) => {
        smoothingWhenDrawn = context.imageSmoothingQuality;
        calls.push(['drawImage', ...args]);
      },
      getImageData: () => ({ data: [0, 0, 0, 255, 0, 0, 0, alpha] }),
    };
    getContext = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue(context as unknown as RenderingContext);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(
      (done, type = '', quality) => {
        calls.push(['toBlob', type, quality]);
        done(encode(type));
      },
    );
  });

  afterEach(() => vi.restoreAllMocks());

  it.each([
    ['uploads at most 1024 px', 3000, 1024],
    ['never enlarges', 300.4, 300],
    ['never makes an empty picture', 0.2, 1],
  ])('%s', async (_label, side, edge) => {
    await cropPicture(source, { ...crop, side });

    expect(getContext.mock.contexts).toEqual([
      expect.objectContaining({ width: edge, height: edge }),
    ]);
  });

  it('draws the chosen square, turned', async () => {
    await cropPicture(source, { ...crop, turns: 1 });

    expect(calls.slice(0, 4)).toEqual([
      ['translate', 512, 512],
      ['rotate', Math.PI / 2],
      ['scale', 0.512, 0.512],
      ['drawImage', source, -1500, -1000],
    ]);
    expect(smoothingWhenDrawn).toBe('high');
  });

  it.each([
    ['JPEG', 255, 'image/jpeg'],
    ['JPEG although smoothing rounded its alpha down', 254, 'image/jpeg'],
    ['WebP when part of it is transparent', 253, 'image/webp'],
  ])('encodes as %s', async (_label, lowestAlpha, type) => {
    alpha = lowestAlpha;

    const file = await cropPicture(source, crop);

    expect(calls.at(-1)).toEqual(['toBlob', type, 0.9]);
    expect(file.type).toBe(type);
  });

  it('takes its type from what the browser really encoded', async () => {
    alpha = 0;
    encode = () => new Blob(['encoded'], { type: 'image/png' });

    expect((await cropPicture(source, crop)).type).toBe('image/png');
  });

  it('rejects with UnsupportedPhotoError when it cannot be encoded', async () => {
    encode = () => null;

    await expect(cropPicture(source, crop)).rejects.toBeInstanceOf(
      UnsupportedPhotoError,
    );
  });
});
