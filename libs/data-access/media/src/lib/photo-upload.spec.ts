import type { MatrixClient } from 'matrix-js-sdk';
import { firstValueFrom } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ascii,
  box,
  identifyingPng,
} from './image-metadata/image-metadata.fixture';
import { UnsupportedPhotoError, uploadPhoto } from './photo-upload';

const HEIC_BYTES = box('ftyp', ascii('heic\0\0\0\0mif1heic'));

describe('uploadPhoto', () => {
  const uploadContent = vi.fn();
  const client = { uploadContent } as unknown as MatrixClient;
  const upload = (bytes: BlobPart, name: string, type: string) =>
    firstValueFrom(uploadPhoto(client, new File([bytes], name, { type })));
  const encodedSizes: string[] = [];
  let decodes: (file: Blob) => boolean;

  beforeEach(() => {
    uploadContent.mockReset().mockResolvedValue({ content_uri: 'mxc://hs/p' });
    encodedSizes.length = 0;
    decodes = () => true;
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async (file: Blob) => {
        if (!decodes(file)) throw new Error('cannot decode');
        return { width: 4000, height: 2000, close: vi.fn() };
      }),
    );
    vi.stubGlobal(
      'OffscreenCanvas',
      class {
        constructor(
          readonly width: number,
          readonly height: number,
        ) {}
        getContext() {
          return { drawImage: vi.fn() };
        }
        async convertToBlob({ type }: { type: string }) {
          encodedSizes.push(`${this.width}x${this.height}`);
          return new Blob([Uint8Array.of(0xff, 0xd8, 0xff)], { type });
        }
      },
    );
  });

  afterEach(() => vi.unstubAllGlobals());

  it('uploads a picture homeservers can scale as it is', async () => {
    await upload(identifyingPng(), 'me.png', 'image/png');
    expect(uploadContent.mock.calls[0][1]).toEqual({
      name: 'photo.png',
      type: 'image/png',
    });
    expect(encodedSizes).toEqual([]);
  });

  it('uploads an iPhone photo as a JPEG', async () => {
    await upload(HEIC_BYTES, 'IMG_1234.HEIC', 'image/heic');
    expect(uploadContent.mock.calls[0][1]).toEqual({
      name: 'photo.jpg',
      type: 'image/jpeg',
    });
    expect(encodedSizes).toEqual(['4000x2000']);
  });

  it.each([
    ['a format homeservers cannot scale', 'BM', 'me.bmp', 'image/bmp'],
    ['a HEIC file named as a JPEG', HEIC_BYTES, 'me.jpg', 'image/jpeg'],
  ])(
    'converts %s when this device can read it',
    async (_l, bytes, name, type) => {
      await upload(bytes, name, type);
      expect(uploadContent.mock.calls[0][1]).toEqual({
        name: 'photo.webp',
        type: 'image/webp',
      });
      expect(encodedSizes).toEqual(['1024x512']);
    },
  );

  it.each([
    ['named as one', 'logo.svg', 'image/svg+xml'],
    ['named as a PNG', 'logo.png', 'image/png'],
  ])(
    'refuses an SVG %s, although it could be drawn',
    async (_l, name, type) => {
      const svg = '<svg xmlns="http://www.w3.org/2000/svg"/>';
      await expect(upload(svg, name, type)).rejects.toBeInstanceOf(
        UnsupportedPhotoError,
      );
      expect(uploadContent).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['a PNG', identifyingPng(), 'me.png', 'image/png', 'photo.png'],
    ['a BMP', 'BM', 'me.bmp', 'image/bmp', 'photo.webp'],
    ['a HEIC', HEIC_BYTES, 'me.heic', 'image/heic', 'photo.jpg'],
  ])(
    'uploads %s where the browser decodes pictures only without options',
    async (_l, bytes, name, type, uploaded) => {
      const decode = createImageBitmap;
      vi.stubGlobal('createImageBitmap', (file: Blob, options?: unknown) =>
        options ? Promise.reject(new TypeError('bad enum')) : decode(file),
      );
      await upload(bytes, name, type);
      expect(uploadContent.mock.calls[0][1].name).toBe(uploaded);
    },
  );

  it('refuses a file this device cannot read as a picture', async () => {
    decodes = () => false;
    await expect(
      upload(identifyingPng(), 'broken.png', 'image/png'),
    ).rejects.toBeInstanceOf(UnsupportedPhotoError);
    expect(uploadContent).not.toHaveBeenCalled();
  });
});
