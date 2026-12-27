import { firstValueFrom } from 'rxjs';
import { encode, isBlurhashValid } from 'blurhash';
import type { MatrixClient } from 'matrix-js-sdk';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from 'vitest';
import {
  bytesWithoutMediaMetadata,
  withoutMediaMetadata,
} from './image-metadata/strip-file-metadata';
import {
  containsAscii,
  identifyingJpeg,
} from './image-metadata/image-metadata.fixture';
import { identifyingMovie } from './image-metadata/video-metadata.fixture';
import {
  encryptMock,
  mediaServiceSetup,
  revokeObjectURL,
  useMediaGlobals,
} from './media.spec-harness';

// Stub attachment-crypto (now in @trinity/util/matrix): exercise MediaService's
// fetch→decrypt→blob and encrypt→upload wiring without a real WebCrypto `subtle`
// backend (absent under jsdom). Partial-mock so the module's other exports stay
// real; the crypto itself is round-tripped for real in attachment-crypto.spec.ts.
vi.mock('@trinity/util/matrix', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@trinity/util/matrix')>()),
  decryptAttachment: vi.fn(() =>
    Promise.resolve(new Uint8Array([7, 7, 7]).buffer),
  ),
  encryptAttachment: vi.fn(() =>
    Promise.resolve({
      data: new Uint8Array([9, 9, 9, 9]).buffer,
      info: { url: '', v: 'v2', key: {}, iv: 'iv', hashes: { sha256: 'h' } },
    }),
  ),
}));

// Wrap the metadata stripper so the upload tests can see that, and when, it ran, while it
// keeps doing the real work on real bytes.
vi.mock('./image-metadata/strip-file-metadata', async (importOriginal) => {
  const real =
    await importOriginal<
      typeof import('./image-metadata/strip-file-metadata')
    >();
  return {
    ...real,
    withoutMediaMetadata: vi.fn(real.withoutMediaMetadata),
    bytesWithoutMediaMetadata: vi.fn(real.bytesWithoutMediaMetadata),
  };
});

// The real codec, wrapped so a test can make an encode fail.
vi.mock('blurhash', async (importOriginal) => {
  const real = await importOriginal<typeof import('blurhash')>();
  return { ...real, encode: vi.fn(real.encode) };
});

/** The screen's devicePixelRatio as the service reads it; tests set it before resolving. */
let devicePixelRatio = 1;
const setup = mediaServiceSetup(() => devicePixelRatio);

useMediaGlobals();

beforeEach(() => {
  devicePixelRatio = 1;
});

describe('uploadMedia', () => {
  // jsdom's File/Blob lack arrayBuffer() (real browsers/WebViews have it).
  const fileWithBuffer = (
    name: string,
    type: string,
    bytes = new Uint8Array([1, 2, 3, 4]),
  ) => {
    const file = new File([bytes], name, { type });
    if (typeof file.arrayBuffer !== 'function') {
      Object.defineProperty(file, 'arrayBuffer', {
        value: () => Promise.resolve(bytes.buffer),
      });
    }
    return file;
  };
  const pngFile = () => fileWithBuffer('pic.png', 'image/png');
  const imageFile = () => fileWithBuffer('photo.jpg', 'image/jpeg');
  const mediaFile = (name: string, type: string) => fileWithBuffer(name, type);

  // jsdom can't decode images (createImageBitmap/canvas) or load media metadata,
  // so the thumbnail/duration probes are driven by fakes. Mutable per-test meta
  // lets a test set a video/audio duration before uploading.
  let videoMeta: {
    duration: number;
    videoWidth: number;
    videoHeight: number;
  };
  let audioMeta: { duration: number };
  let origCreateElement: typeof document.createElement;
  // How the fake media element behaves on `src` assignment: fire loadedmetadata,
  // fire an error, or stay silent (so the real timeout branch runs).
  let mediaElementMode: 'load' | 'silent' | 'error';
  // Whether a video `currentTime` seek fires `seeked` (false → poster timeout).
  let videoSeekFires: boolean;
  // If true, a seek fires `error` (post-metadata) instead of `seeked`.
  let videoErrorsOnSeek: boolean;
  // What the fake canvas 2D context resolves to (null → drawPoster bails out).
  let canvasContext: 'ctx' | 'null';
  // The alpha of every pixel drawn on a fake canvas (255 is opaque).
  let drawnAlpha: number;

  const fakeMediaElement = (tag: 'video' | 'audio') => {
    const el = {
      preload: '',
      muted: false,
      onloadedmetadata: null as null | (() => void),
      onerror: null as null | (() => void),
      onseeked: null as null | (() => void),
      duration: tag === 'video' ? videoMeta.duration : audioMeta.duration,
      videoWidth: tag === 'video' ? videoMeta.videoWidth : 0,
      videoHeight: tag === 'video' ? videoMeta.videoHeight : 0,
      removeAttribute: vi.fn(),
      load: vi.fn(),
      _src: '',
      _currentTime: 0,
      set src(v: string) {
        this._src = v;
        if (mediaElementMode === 'silent') {
          return; // nothing fires → exercises the metadata timeout branch
        }
        // Real elements fire loadedmetadata (or error) async once the header
        // is parsed.
        queueMicrotask(() =>
          mediaElementMode === 'error'
            ? this.onerror?.()
            : this.onloadedmetadata?.(),
        );
      },
      get src() {
        return this._src;
      },
      set currentTime(v: number) {
        const changed = v !== this._currentTime;
        this._currentTime = v;
        // Real <video> only dispatches 'seeked' when the position actually moves.
        if (!changed) {
          return;
        }
        if (videoErrorsOnSeek) {
          queueMicrotask(() => this.onerror?.());
        } else if (videoSeekFires) {
          queueMicrotask(() => this.onseeked?.());
        }
      },
      get currentTime() {
        return this._currentTime;
      },
    };
    return el as unknown as HTMLMediaElement;
  };

  const fakeCanvas = () =>
    ({
      width: 0,
      height: 0,
      getContext: vi.fn(() =>
        canvasContext === 'null'
          ? null
          : {
              drawImage: vi.fn(),
              getImageData: (_x: number, _y: number, w: number, h: number) => ({
                data: new Uint8ClampedArray(w * h * 4).map((_v, i) =>
                  i % 4 === 3 ? drawnAlpha : 128,
                ),
              }),
            },
      ),
      toBlob: (cb: (b: Blob) => void, type: string) => {
        const bytes = new Uint8Array([5, 5, 5]);
        const blob = new Blob([bytes], { type });
        if (typeof blob.arrayBuffer !== 'function') {
          Object.defineProperty(blob, 'arrayBuffer', {
            value: () => Promise.resolve(bytes.buffer),
          });
        }
        cb(blob);
      },
    }) as unknown as HTMLCanvasElement;

  /** Stub createImageBitmap to make analyzeImage produce a thumbnail. */
  const stubBitmap = (width: number, height: number) =>
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => ({ width, height, close: vi.fn() })),
    );

  beforeEach(() => {
    videoMeta = { duration: NaN, videoWidth: 0, videoHeight: 0 };
    audioMeta = { duration: NaN };
    mediaElementMode = 'load';
    videoSeekFires = true;
    videoErrorsOnSeek = false;
    canvasContext = 'ctx';
    drawnAlpha = 255;
    origCreateElement = document.createElement;
    const realCreate = origCreateElement.bind(document);
    document.createElement = ((tagName: string) => {
      if (tagName === 'video' || tagName === 'audio') {
        return fakeMediaElement(tagName);
      }
      if (tagName === 'canvas') {
        return fakeCanvas();
      }
      return realCreate(tagName);
    }) as unknown as typeof document.createElement;
  });

  afterEach(() => {
    document.createElement = origCreateElement;
  });

  it('uploads a plaintext file and returns a url descriptor', async () => {
    const { svc, client } = setup();

    const res = await firstValueFrom(svc.uploadMedia(pngFile(), false));

    expect(client.uploadContent).toHaveBeenCalledTimes(1);
    const [body, opts] = client.uploadContent.mock.calls[0];
    expect(body).toBeInstanceOf(File);
    expect(opts.name).toBe('pic.png');
    expect(opts.type).toBe('image/png');
    expect(encryptMock).not.toHaveBeenCalled();
    expect(res).toMatchObject({
      msgtype: 'm.image',
      body: 'pic.png',
      mxc: 'mxc://hs/up',
      file: null,
      info: { mimetype: 'image/png', size: 4 },
    });
  });

  it('encrypts then uploads ciphertext for an E2EE room, filling file.url', async () => {
    const { svc, client } = setup();

    const res = await firstValueFrom(svc.uploadMedia(pngFile(), true));

    expect(encryptMock).toHaveBeenCalledTimes(1);
    const [body, opts] = client.uploadContent.mock.calls[0];
    expect(body).toBeInstanceOf(Blob);
    // Encrypted uploads must not leak the filename/MIME.
    expect(opts.includeFilename).toBe(false);
    expect(opts.type).toBe('application/octet-stream');
    expect(res.mxc).toBeNull();
    expect(res.file).toMatchObject({ url: 'mxc://hs/up', v: 'v2' });
    // size is the ciphertext length (mock returns 4 bytes), not the original.
    expect(res.info).toMatchObject({ mimetype: 'image/png', size: 4 });
  });

  describe('photo metadata', () => {
    const photo = () =>
      new File([identifyingJpeg(6)], 'IMG_0001.jpg', { type: 'image/jpeg' });

    it('uploads a plaintext photo without its location, camera or capture time', async () => {
      const { svc, client } = setup();
      const original = photo();

      const res = await firstValueFrom(svc.uploadMedia(original, false));

      expect(withoutMediaMetadata).toHaveBeenCalledWith(original);
      const [body, opts] = client.uploadContent.mock.calls[0];
      expect(body).toBeInstanceOf(File);
      expect(body).not.toBe(original);
      const sent = new Uint8Array(await (body as File).arrayBuffer());
      expect(containsAscii(sent, '52.5200')).toBe(false);
      expect(containsAscii(sent, 'Canon')).toBe(false);
      expect(opts).toMatchObject({
        name: 'IMG_0001.jpg',
        type: 'image/jpeg',
      });
      // content.info describes what was uploaded, not what was picked.
      expect(res.info).toMatchObject({
        mimetype: 'image/jpeg',
        size: (body as File).size,
      });
      expect((body as File).size).toBeLessThan(original.size);
    });

    it('strips an E2EE photo before it is encrypted', async () => {
      const { svc } = setup();
      const original = photo();

      await firstValueFrom(svc.uploadMedia(original, true));

      expect(bytesWithoutMediaMetadata).toHaveBeenCalledWith(original);
      const stripOrder = (bytesWithoutMediaMetadata as Mock).mock
        .invocationCallOrder[0];
      expect(stripOrder).toBeLessThan(
        encryptMock.mock.invocationCallOrder[0] ?? 0,
      );
      const plaintext = new Uint8Array(
        encryptMock.mock.calls[0]?.[0] as ArrayBuffer,
      );
      expect(plaintext.length).toBeLessThan(original.size);
      expect(containsAscii(plaintext, '52.5200')).toBe(false);
      expect(containsAscii(plaintext, 'Canon')).toBe(false);
    });

    it('uploads a plaintext photo byte for byte when its metadata is kept', async () => {
      const { svc, client } = setup();
      const original = photo();

      const res = await firstValueFrom(
        svc.uploadMedia(
          original,
          false,
          undefined,
          undefined,
          undefined,
          undefined,
          'keep',
        ),
      );

      expect(withoutMediaMetadata).not.toHaveBeenCalled();
      expect(client.uploadContent.mock.calls[0]?.[0]).toBe(original);
      expect(res.info).toMatchObject({ size: original.size });
    });

    it('encrypts an E2EE photo byte for byte when its metadata is kept', async () => {
      const { svc } = setup();
      const original = photo();

      await firstValueFrom(
        svc.uploadMedia(
          original,
          true,
          undefined,
          undefined,
          undefined,
          undefined,
          'keep',
        ),
      );

      expect(bytesWithoutMediaMetadata).not.toHaveBeenCalled();
      const plaintext = new Uint8Array(
        encryptMock.mock.calls[0]?.[0] as ArrayBuffer,
      );
      expect(plaintext).toEqual(new Uint8Array(await original.arrayBuffer()));
    });

    it('strips a photo when the upload states no metadata policy', async () => {
      const { svc } = setup();
      const original = photo();

      await firstValueFrom(svc.uploadMedia(original, true));

      expect(bytesWithoutMediaMetadata).toHaveBeenCalledWith(original);
    });

    it('uploads a plaintext video without its location, at the same size', async () => {
      const { svc, client } = setup();
      const clip = new File([identifyingMovie()], 'clip.mp4', {
        type: 'video/mp4',
      });

      const res = await firstValueFrom(svc.uploadMedia(clip, false));

      expect(withoutMediaMetadata).toHaveBeenCalledWith(clip);
      const [body, opts] = client.uploadContent.mock.calls.at(-1) ?? [];
      expect(body).not.toBe(clip);
      const sent = new Uint8Array(await (body as File).arrayBuffer());
      expect(sent.length).toBe(clip.size);
      expect(containsAscii(sent, '52.5200')).toBe(false);
      expect(containsAscii(sent, 'iPhone 15 Pro')).toBe(false);
      expect(opts).toMatchObject({ name: 'clip.mp4', type: 'video/mp4' });
      expect(res.info).toMatchObject({
        mimetype: 'video/mp4',
        size: clip.size,
      });
    });

    it('strips an E2EE video before it is encrypted', async () => {
      const { svc } = setup();
      const clip = new File([identifyingMovie()], 'clip.mov', {
        type: 'video/quicktime',
      });

      await firstValueFrom(svc.uploadMedia(clip, true));

      expect(bytesWithoutMediaMetadata).toHaveBeenCalledWith(clip);
      const plaintext = new Uint8Array(
        encryptMock.mock.calls[0]?.[0] as ArrayBuffer,
      );
      expect(plaintext.length).toBe(clip.size);
      expect(containsAscii(plaintext, '52.5200')).toBe(false);
      expect(containsAscii(plaintext, 'iPhone 15 Pro')).toBe(false);
    });

    it('uploads a plaintext video byte for byte when its metadata is kept', async () => {
      const { svc, client } = setup();
      const clip = new File([identifyingMovie()], 'clip.mp4', {
        type: 'video/mp4',
      });

      const res = await firstValueFrom(
        svc.uploadMedia(
          clip,
          false,
          undefined,
          undefined,
          undefined,
          undefined,
          'keep',
        ),
      );

      expect(withoutMediaMetadata).not.toHaveBeenCalled();
      expect(client.uploadContent.mock.calls.at(-1)?.[0]).toBe(clip);
      expect(res.info).toMatchObject({ size: clip.size });
    });

    it('encrypts an E2EE video byte for byte when its metadata is kept', async () => {
      const { svc } = setup();
      const clip = new File([identifyingMovie()], 'clip.mov', {
        type: 'video/quicktime',
      });

      await firstValueFrom(
        svc.uploadMedia(
          clip,
          true,
          undefined,
          undefined,
          undefined,
          undefined,
          'keep',
        ),
      );

      expect(bytesWithoutMediaMetadata).not.toHaveBeenCalled();
      const plaintext = new Uint8Array(
        encryptMock.mock.calls[0]?.[0] as ArrayBuffer,
      );
      expect(plaintext).toEqual(new Uint8Array(await clip.arrayBuffer()));
      expect(containsAscii(plaintext, 'iPhone 15 Pro')).toBe(true);
    });

    it('uploads a file that is neither a photo nor a movie exactly as picked', async () => {
      const { svc, client } = setup();
      const clip = mediaFile('clip.webm', 'video/webm');

      await firstValueFrom(svc.uploadMedia(clip, false));

      expect(client.uploadContent.mock.calls.at(-1)?.[0]).toBe(clip);
    });
  });

  it('derives the msgtype from the MIME type', async () => {
    const { svc } = setup();
    const kindFor = async (type: string) =>
      (
        await firstValueFrom(
          svc.uploadMedia(
            new File([new Uint8Array([0])], 'f', { type }),
            false,
          ),
        )
      ).msgtype;

    expect(await kindFor('image/png')).toBe('m.image');
    expect(await kindFor('video/mp4')).toBe('m.video');
    expect(await kindFor('audio/ogg')).toBe('m.audio');
    expect(await kindFor('application/pdf')).toBe('m.file');
  });

  it('forwards upload progress as a fraction in [0, 1]', async () => {
    const { svc, client } = setup();
    const seen: number[] = [];

    await firstValueFrom(
      svc.uploadMedia(pngFile(), false, (f) => seen.push(f)),
    );

    const opts = client.uploadContent.mock.calls[0][1];
    opts.progressHandler({ loaded: 5, total: 10 });
    expect(seen).toEqual([0.5]);
  });

  it('renders and uploads a thumbnail for a large plaintext image', async () => {
    const { svc, client } = setup();
    // The thumbnail uploads first (it's small), then the main resource.
    client.uploadContent
      .mockResolvedValueOnce({ content_uri: 'mxc://hs/thumb' })
      .mockResolvedValueOnce({ content_uri: 'mxc://hs/full' });
    stubBitmap(1000, 500);

    const res = await firstValueFrom(svc.uploadMedia(imageFile(), false));

    expect(client.uploadContent).toHaveBeenCalledTimes(2);
    expect(res.mxc).toBe('mxc://hs/full');
    expect(res.info.w).toBe(1000);
    expect(res.info.h).toBe(500);
    expect(res.info.thumbnail_url).toBe('mxc://hs/thumb');
    expect(res.info.thumbnail_info?.mimetype).toBe('image/jpeg');
    // 1000×500 scaled to fit a 640px edge → 640×320.
    expect(res.info.thumbnail_info?.w).toBe(640);
    expect(res.info.thumbnail_info?.h).toBe(320);
  });

  describe('a thumbnail of a picture that is not a JPEG', () => {
    const thumbnailOf = async (encrypted: boolean) => {
      const { svc, client } = setup();
      stubBitmap(1000, 500);
      const { info } = await firstValueFrom(
        svc.uploadMedia(fileWithBuffer('logo.png', 'image/png'), encrypted),
      );
      const [, uploaded] = client.uploadContent.mock.calls[0];
      return { declared: info.thumbnail_info?.mimetype, uploaded };
    };

    it('keeps its transparency, and says which type it is', async () => {
      drawnAlpha = 0;
      const { declared, uploaded } = await thumbnailOf(false);
      expect(declared).toBe('image/webp');
      expect(uploaded.type).toBe('image/webp');
    });

    it('tells only the encrypted event its type in an encrypted room', async () => {
      drawnAlpha = 0;
      const { declared, uploaded } = await thumbnailOf(true);
      expect(declared).toBe('image/webp');
      expect(uploaded.type).toBe('application/octet-stream');
    });

    it('stays a small JPEG when nothing in it is transparent', async () => {
      const { declared } = await thumbnailOf(false);
      expect(declared).toBe('image/jpeg');
    });
  });

  it.each([1, 3])(
    'renders a 640 px upload thumbnail whatever the sender screen (%sx)',
    async (dpr) => {
      devicePixelRatio = dpr;
      const { svc, client } = setup();
      client.uploadContent
        .mockResolvedValueOnce({ content_uri: 'mxc://hs/thumb' })
        .mockResolvedValueOnce({ content_uri: 'mxc://hs/full' });
      stubBitmap(3000, 2000);

      const res = await firstValueFrom(svc.uploadMedia(imageFile(), false));

      expect(res.info.thumbnail_info?.w).toBe(640);
      expect(res.info.thumbnail_info?.h).toBe(427);
    },
  );

  it("sends a BlurHash of the thumbnail in the image's info", async () => {
    const { svc } = setup();
    stubBitmap(1000, 500);

    const res = await firstValueFrom(svc.uploadMedia(imageFile(), false));

    const hash = res.info['xyz.amorgan.blurhash'];
    expect(isBlurhashValid(hash ?? '').result).toBe(true);
  });

  it("sends a BlurHash of the poster in a video's info", async () => {
    const { svc } = setup();
    videoMeta = { duration: 4, videoWidth: 1280, videoHeight: 720 };
    stubBitmap(640, 360);

    const res = await firstValueFrom(
      svc.uploadMedia(mediaFile('clip.mp4', 'video/mp4'), true),
    );

    // Only in `info`, which is encrypted with the rest of the event content.
    expect(isBlurhashValid(res.info['xyz.amorgan.blurhash'] ?? '').result).toBe(
      true,
    );
    expect(JSON.stringify(res.file)).not.toContain('blurhash');
  });

  it('sends the image without a BlurHash when encoding one fails', async () => {
    const { svc } = setup();
    stubBitmap(1000, 500);
    vi.mocked(encode).mockImplementationOnce(() => {
      throw new Error('encode failed');
    });

    const res = await firstValueFrom(svc.uploadMedia(imageFile(), false));

    expect(res.mxc).toBe('mxc://hs/up');
    expect(res.info.thumbnail_url).toBe('mxc://hs/up');
    expect('xyz.amorgan.blurhash' in res.info).toBe(false);
  });

  it('sends no BlurHash for an image that has no thumbnail', async () => {
    const { svc } = setup();
    stubBitmap(320, 200);

    const res = await firstValueFrom(svc.uploadMedia(imageFile(), false));

    expect('xyz.amorgan.blurhash' in res.info).toBe(false);
  });

  it('encrypts the thumbnail for an E2EE image and sets thumbnail_file (not _url)', async () => {
    const { svc, client } = setup();
    encryptMock
      .mockResolvedValueOnce({
        data: new Uint8Array([1]).buffer,
        info: {
          url: '',
          v: 'v2',
          key: {},
          iv: 'tiv',
          hashes: { sha256: 'th' },
        },
      }) // thumbnail (encrypted first)
      .mockResolvedValueOnce({
        data: new Uint8Array([2]).buffer,
        info: {
          url: '',
          v: 'v2',
          key: {},
          iv: 'fiv',
          hashes: { sha256: 'fh' },
        },
      }); // main resource
    client.uploadContent
      .mockResolvedValueOnce({ content_uri: 'mxc://hs/thumb-ct' })
      .mockResolvedValueOnce({ content_uri: 'mxc://hs/full-ct' });
    stubBitmap(1024, 768);

    const res = await firstValueFrom(svc.uploadMedia(imageFile(), true));

    expect(encryptMock).toHaveBeenCalledTimes(2);
    expect(res.mxc).toBeNull();
    expect(res.info.thumbnail_url).toBeUndefined();
    expect(res.info.thumbnail_file).toMatchObject({
      url: 'mxc://hs/thumb-ct',
      iv: 'tiv',
      v: 'v2',
    });
    expect(res.info.thumbnail_info?.mimetype).toBe('image/jpeg');
  });

  it('does not generate a thumbnail for an already-small image', async () => {
    const { svc, client } = setup();
    stubBitmap(320, 200); // within the 640px bound → original is its own thumbnail

    const res = await firstValueFrom(svc.uploadMedia(imageFile(), false));

    expect(client.uploadContent).toHaveBeenCalledTimes(1); // main only
    expect(res.info.thumbnail_url).toBeUndefined();
    // Intrinsic dimensions are still recorded.
    expect(res.info).toMatchObject({ w: 320, h: 200 });
  });

  it('makes a thumbnail where the browser decodes pictures only without options', async () => {
    const { svc } = setup();
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async (_file: Blob, options?: unknown) => {
        if (options) throw new TypeError('bad enum');
        return { width: 4000, height: 2000, close: vi.fn() };
      }),
    );

    const res = await firstValueFrom(svc.uploadMedia(imageFile(), false));

    expect(res.info).toMatchObject({ w: 4000, h: 2000 });
  });

  it('still uploads the image when thumbnail generation fails', async () => {
    const { svc, client } = setup();
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(() => Promise.reject(new Error('decode failed'))),
    );

    const res = await firstValueFrom(svc.uploadMedia(imageFile(), false));

    expect(client.uploadContent).toHaveBeenCalledTimes(1); // main only
    expect(res.info.thumbnail_url).toBeUndefined();
    expect(res.info.thumbnail_file).toBeUndefined();
    expect(res.mxc).toBe('mxc://hs/up');
  });

  it('still sends when the thumbnail upload fails', async () => {
    const { svc, client } = setup();
    client.uploadContent
      .mockRejectedValueOnce(new Error('thumb upload failed'))
      .mockResolvedValueOnce({ content_uri: 'mxc://hs/full' });
    stubBitmap(1000, 800);

    const res = await firstValueFrom(svc.uploadMedia(imageFile(), false));

    expect(client.uploadContent).toHaveBeenCalledTimes(2);
    expect(res.info.thumbnail_url).toBeUndefined();
    expect(res.mxc).toBe('mxc://hs/full');
  });

  it('probes a video and captures a poster-frame thumbnail', async () => {
    const { svc, client } = setup();
    client.uploadContent
      .mockResolvedValueOnce({ content_uri: 'mxc://hs/poster' }) // poster first
      .mockResolvedValueOnce({ content_uri: 'mxc://hs/full' }); // then the video
    videoMeta = { duration: 12.5, videoWidth: 1280, videoHeight: 960 };
    devicePixelRatio = 3; // the poster ignores the sender's screen

    const res = await firstValueFrom(
      svc.uploadMedia(mediaFile('clip.mp4', 'video/mp4'), false),
    );

    expect(res.msgtype).toBe('m.video');
    expect(res.info.duration).toBe(12500);
    expect(res.info.w).toBe(1280);
    expect(res.info.h).toBe(960);
    expect(client.uploadContent).toHaveBeenCalledTimes(2);
    expect(res.mxc).toBe('mxc://hs/full');
    // 1280×960 scaled to the fixed 640px upload edge → 640×480.
    expect(res.info.thumbnail_url).toBe('mxc://hs/poster');
    expect(res.info.thumbnail_info?.mimetype).toBe('image/jpeg');
    expect(res.info.thumbnail_info?.w).toBe(640);
    expect(res.info.thumbnail_info?.h).toBe(480);
  });

  it('encrypts the video poster thumbnail for an E2EE room', async () => {
    const { svc, client } = setup();
    encryptMock
      .mockResolvedValueOnce({
        data: new Uint8Array([1]).buffer,
        info: {
          url: '',
          v: 'v2',
          key: {},
          iv: 'pv',
          hashes: { sha256: 'p' },
        },
      }) // poster (encrypted first)
      .mockResolvedValueOnce({
        data: new Uint8Array([2]).buffer,
        info: {
          url: '',
          v: 'v2',
          key: {},
          iv: 'mv',
          hashes: { sha256: 'm' },
        },
      }); // main video
    client.uploadContent
      .mockResolvedValueOnce({ content_uri: 'mxc://hs/poster-ct' })
      .mockResolvedValueOnce({ content_uri: 'mxc://hs/full-ct' });
    videoMeta = { duration: 8, videoWidth: 1280, videoHeight: 720 };

    const res = await firstValueFrom(
      svc.uploadMedia(mediaFile('clip.mp4', 'video/mp4'), true),
    );

    expect(encryptMock).toHaveBeenCalledTimes(2);
    expect(res.info.thumbnail_url).toBeUndefined();
    expect(res.info.thumbnail_file).toMatchObject({
      url: 'mxc://hs/poster-ct',
      iv: 'pv',
      v: 'v2',
    });
    expect(res.info.thumbnail_info?.mimetype).toBe('image/jpeg');
  });

  it('keeps the video dimensions when the poster seek never completes', async () => {
    const { svc, client } = setup();
    videoMeta = { duration: 12.5, videoWidth: 640, videoHeight: 480 };
    videoSeekFires = false; // seeked never fires → the poster timeout fires
    vi.useFakeTimers();
    try {
      const pending = firstValueFrom(
        svc.uploadMedia(mediaFile('clip.mp4', 'video/mp4'), false),
      );
      // Advance past POSTER_TIMEOUT_MS (3000ms in media.service.ts).
      await vi.advanceTimersByTimeAsync(3000);
      const res = await pending;

      // Dimensions/duration survive even though no poster was captured.
      expect(res.info.duration).toBe(12500);
      expect(res.info.w).toBe(640);
      expect(res.info.thumbnail_url).toBeUndefined();
      expect(client.uploadContent).toHaveBeenCalledTimes(1); // main only
    } finally {
      vi.useRealTimers();
    }
  });

  it('captures the first frame for an unknown-duration video without seeking', async () => {
    const { svc, client } = setup();
    // seekTo resolves to 0 (== currentTime), so no 'seeked' fires — the poster
    // must still be drawn from the current frame.
    videoMeta = { duration: NaN, videoWidth: 320, videoHeight: 240 };
    videoSeekFires = false;

    const res = await firstValueFrom(
      svc.uploadMedia(mediaFile('clip.mp4', 'video/mp4'), false),
    );

    expect(res.info.duration).toBeUndefined();
    expect(client.uploadContent).toHaveBeenCalledTimes(2); // poster + main
    expect(res.info.thumbnail_url).toBeDefined();
    // 320×240 already within the 640px bound → kept as-is.
    expect(res.info.thumbnail_info?.w).toBe(320);
    expect(res.info.thumbnail_info?.h).toBe(240);
  });

  it('keeps the video dimensions when the poster frame fails to encode', async () => {
    const { svc, client } = setup();
    videoMeta = { duration: 5, videoWidth: 640, videoHeight: 480 };
    canvasContext = 'null'; // getContext('2d') → null, so drawPoster bails

    const res = await firstValueFrom(
      svc.uploadMedia(mediaFile('clip.mp4', 'video/mp4'), false),
    );

    expect(res.info.duration).toBe(5000);
    expect(res.info.w).toBe(640);
    expect(res.info.thumbnail_url).toBeUndefined();
    expect(client.uploadContent).toHaveBeenCalledTimes(1); // main only
  });

  it('keeps the video dimensions when the poster seek errors', async () => {
    const { svc, client } = setup();
    videoMeta = { duration: 5, videoWidth: 640, videoHeight: 480 };
    videoErrorsOnSeek = true; // the element errors after metadata, during the seek

    const res = await firstValueFrom(
      svc.uploadMedia(mediaFile('clip.mp4', 'video/mp4'), false),
    );

    expect(res.info.duration).toBe(5000);
    expect(res.info.w).toBe(640);
    expect(res.info.thumbnail_url).toBeUndefined();
    expect(client.uploadContent).toHaveBeenCalledTimes(1); // main only
  });

  describe('with capture hints', () => {
    const hintedThumbnail = (w: number, h: number) => ({
      blob: new Blob([new Uint8Array([7, 7])], { type: 'image/jpeg' }),
      w,
      h,
    });

    it('lets complete video hints win and skips the WebView probe entirely', async () => {
      const { svc, client } = setup();
      client.uploadContent
        .mockResolvedValueOnce({ content_uri: 'mxc://hs/hinted-poster' })
        .mockResolvedValueOnce({ content_uri: 'mxc://hs/full' });
      // What a probe WOULD report, so one that ran would show in the result.
      videoMeta = { duration: 3, videoWidth: 640, videoHeight: 480 };
      const created = vi.spyOn(document, 'createElement');

      const res = await firstValueFrom(
        svc.uploadMedia(
          mediaFile('video.mov', 'video/quicktime'),
          false,
          undefined,
          undefined,
          undefined,
          {
            width: 1920,
            height: 1080,
            durationMs: 12_500,
            thumbnail: hintedThumbnail(480, 270),
          },
        ),
      );

      expect(created).not.toHaveBeenCalledWith('video');
      expect(res.msgtype).toBe('m.video');
      expect(res.info).toMatchObject({
        w: 1920,
        h: 1080,
        duration: 12_500,
        thumbnail_url: 'mxc://hs/hinted-poster',
        thumbnail_info: { mimetype: 'image/jpeg', w: 480, h: 270, size: 2 },
      });
    });

    it('probes only for what partial hints leave out', async () => {
      const { svc, client } = setup();
      client.uploadContent
        .mockResolvedValueOnce({ content_uri: 'mxc://hs/poster' })
        .mockResolvedValueOnce({ content_uri: 'mxc://hs/full' });
      videoMeta = { duration: 8, videoWidth: 640, videoHeight: 480 };

      const res = await firstValueFrom(
        svc.uploadMedia(
          mediaFile('video.mp4', 'video/mp4'),
          false,
          undefined,
          undefined,
          undefined,
          { width: 1920, height: 1080 },
        ),
      );

      // Hints win for the size; the probe supplies duration and poster.
      expect(res.info.w).toBe(1920);
      expect(res.info.h).toBe(1080);
      expect(res.info.duration).toBe(8000);
      expect(res.info.thumbnail_url).toBe('mxc://hs/poster');
      expect(res.info.thumbnail_info).toMatchObject({ w: 640, h: 480 });
    });

    it('renders its own thumbnail when the hinted one exceeds the thumbnail bound', async () => {
      const { svc, client } = setup();
      client.uploadContent
        .mockResolvedValueOnce({ content_uri: 'mxc://hs/poster' })
        .mockResolvedValueOnce({ content_uri: 'mxc://hs/full' });
      videoMeta = { duration: 3, videoWidth: 640, videoHeight: 480 };

      const res = await firstValueFrom(
        svc.uploadMedia(
          mediaFile('video.mov', 'video/quicktime'),
          false,
          undefined,
          undefined,
          undefined,
          {
            width: 1920,
            height: 1080,
            durationMs: 12_500,
            thumbnail: hintedThumbnail(1280, 720),
          },
        ),
      );

      expect(res.info.duration).toBe(12_500); // the hint still wins
      expect(res.info.thumbnail_info).toMatchObject({ w: 640, h: 480 });
    });

    it('keeps a hinted thumbnail as large as the 640 px upload bound', async () => {
      const { svc, client } = setup();
      client.uploadContent
        .mockResolvedValueOnce({ content_uri: 'mxc://hs/hinted-poster' })
        .mockResolvedValueOnce({ content_uri: 'mxc://hs/full' });

      const res = await firstValueFrom(
        svc.uploadMedia(
          mediaFile('video.mov', 'video/quicktime'),
          false,
          undefined,
          undefined,
          undefined,
          {
            width: 1920,
            height: 1080,
            durationMs: 12_500,
            thumbnail: hintedThumbnail(640, 360),
          },
        ),
      );

      expect(res.info.thumbnail_url).toBe('mxc://hs/hinted-poster');
      expect(res.info.thumbnail_info).toMatchObject({ w: 640, h: 360 });
    });

    it('lets complete photo hints skip decoding the image', async () => {
      const { svc, client } = setup();
      client.uploadContent
        .mockResolvedValueOnce({ content_uri: 'mxc://hs/thumb' })
        .mockResolvedValueOnce({ content_uri: 'mxc://hs/full' });
      stubBitmap(4000, 3000);
      const thumbnail = hintedThumbnail(480, 360);

      const res = await firstValueFrom(
        svc.uploadMedia(imageFile(), false, undefined, undefined, undefined, {
          width: 4032,
          height: 3024,
          thumbnail,
        }),
      );

      // Only the small thumbnail is decoded, for its BlurHash; never the photo.
      expect(vi.mocked(createImageBitmap).mock.calls).toEqual([
        [thumbnail.blob],
      ]);
      expect(res.info).toMatchObject({ w: 4032, h: 3024 });
      expect(res.info.thumbnail_url).toBe('mxc://hs/thumb');
    });

    describe('a host thumbnail with GPS Exif', () => {
      const gpsThumbnail = () => ({
        blob: new Blob([identifyingJpeg()], { type: 'image/jpeg' }),
        w: 480,
        h: 270,
      });
      const hints = () => ({
        width: 1920,
        height: 1080,
        durationMs: 4000,
        thumbnail: gpsThumbnail(),
      });

      it('uploads it without its location in a plaintext room', async () => {
        const { svc, client } = setup();
        client.uploadContent
          .mockResolvedValueOnce({ content_uri: 'mxc://hs/thumb' })
          .mockResolvedValueOnce({ content_uri: 'mxc://hs/full' });

        const res = await firstValueFrom(
          svc.uploadMedia(
            mediaFile('video.mov', 'video/quicktime'),
            false,
            undefined,
            undefined,
            undefined,
            hints(),
          ),
        );

        const [body, opts] = client.uploadContent.mock.calls[0] ?? [];
        expect(opts).toMatchObject({ name: 'thumbnail', type: 'image/jpeg' });
        const sent = new Uint8Array(await (body as Blob).arrayBuffer());
        expect(containsAscii(sent, '52.5200')).toBe(false);
        expect(containsAscii(sent, 'Canon')).toBe(false);
        expect(sent.length).toBeLessThan(gpsThumbnail().blob.size);
        expect(res.info.thumbnail_info).toMatchObject({
          mimetype: 'image/jpeg',
          size: sent.length,
        });
      });

      it('strips it before it is encrypted in an E2EE room', async () => {
        const { svc } = setup();

        await firstValueFrom(
          svc.uploadMedia(
            mediaFile('video.mov', 'video/quicktime'),
            true,
            undefined,
            undefined,
            undefined,
            hints(),
          ),
        );

        // The thumbnail is encrypted (and uploaded) before the main file.
        const plaintext = new Uint8Array(
          encryptMock.mock.calls[0]?.[0] as ArrayBuffer,
        );
        expect(plaintext.length).toBeGreaterThan(0);
        expect(containsAscii(plaintext, '52.5200')).toBe(false);
        expect(containsAscii(plaintext, 'Canon')).toBe(false);
      });

      it('strips it even when the video keeps its metadata', async () => {
        const { svc, client } = setup();
        const clip = mediaFile('video.mov', 'video/quicktime');

        await firstValueFrom(
          svc.uploadMedia(
            clip,
            false,
            undefined,
            undefined,
            undefined,
            hints(),
            'keep',
          ),
        );

        // A derived preview, not the person's file: keeping metadata covers the video only.
        const thumb = client.uploadContent.mock.calls[0]?.[0] as Blob;
        const sent = new Uint8Array(await thumb.arrayBuffer());
        expect(containsAscii(sent, '52.5200')).toBe(false);
        expect(client.uploadContent.mock.calls.at(-1)?.[0]).toBe(clip);
      });
    });

    it('still sends when a hinted thumbnail fails to upload', async () => {
      const { svc, client } = setup();
      client.uploadContent
        .mockRejectedValueOnce(new Error('thumb upload failed'))
        .mockResolvedValueOnce({ content_uri: 'mxc://hs/full' });

      const res = await firstValueFrom(
        svc.uploadMedia(
          mediaFile('video.mov', 'video/quicktime'),
          false,
          undefined,
          undefined,
          undefined,
          {
            width: 1920,
            height: 1080,
            durationMs: 4000,
            thumbnail: hintedThumbnail(480, 270),
          },
        ),
      );

      expect(res.mxc).toBe('mxc://hs/full');
      expect(res.info.thumbnail_url).toBeUndefined();
      expect(res.info.duration).toBe(4000);
    });
  });

  it('probes duration (ms) for audio without dimensions', async () => {
    const { svc } = setup();
    audioMeta = { duration: 30 };

    const res = await firstValueFrom(
      svc.uploadMedia(mediaFile('voice.ogg', 'audio/ogg'), false),
    );

    expect(res.msgtype).toBe('m.audio');
    expect(res.info.duration).toBe(30000);
    expect(res.info.w).toBeUndefined();
    expect(res.info.h).toBeUndefined();
  });

  it('omits duration when metadata loads but duration is unavailable', async () => {
    const { svc } = setup(); // videoMeta defaults to NaN duration / 0 dims

    const res = await firstValueFrom(
      svc.uploadMedia(mediaFile('clip.mp4', 'video/mp4'), false),
    );

    expect(res.info.duration).toBeUndefined();
    expect(res.info.w).toBeUndefined();
  });

  it('resolves empty (no hang) when metadata never arrives, via the timeout', async () => {
    const { svc, client } = setup();
    mediaElementMode = 'silent'; // neither loadedmetadata nor error ever fires
    vi.useFakeTimers();
    try {
      const pending = firstValueFrom(
        svc.uploadMedia(mediaFile('clip.mp4', 'video/mp4'), false),
      );
      // Advance past METADATA_TIMEOUT_MS (5000ms in media.service.ts) so the
      // probe's safety timeout fires and resolves to empty dims.
      await vi.advanceTimersByTimeAsync(5000);
      const res = await pending;

      expect(res.msgtype).toBe('m.video');
      expect(res.info.duration).toBeUndefined();
      expect(res.info.w).toBeUndefined();
      // The off-screen probe URL is revoked even on the timeout path.
      expect(revokeObjectURL).toHaveBeenCalled();
      // The main upload still ran.
      expect(client.uploadContent).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('resolves empty when the media element errors', async () => {
    const { svc } = setup();
    mediaElementMode = 'error'; // the element fires onerror instead of metadata

    const res = await firstValueFrom(
      svc.uploadMedia(mediaFile('voice.ogg', 'audio/ogg'), false),
    );

    expect(res.msgtype).toBe('m.audio');
    expect(res.info.duration).toBeUndefined();
    expect(revokeObjectURL).toHaveBeenCalled(); // URL revoked on the error path too
  });
});

describe('uploadLimit', () => {
  it('reads m.upload.size once per client and shares it', async () => {
    const getMediaConfig = vi
      .fn()
      .mockResolvedValue({ 'm.upload.size': 52_428_800 });
    const { svc, client } = setup({ getMediaConfig });
    const c = client as unknown as MatrixClient;

    expect(await firstValueFrom(svc.uploadLimit(c))).toBe(52_428_800);
    expect(await firstValueFrom(svc.uploadLimit(c))).toBe(52_428_800);
    expect(getMediaConfig).toHaveBeenCalledTimes(1);
    expect(getMediaConfig).toHaveBeenCalledWith(true); // authenticated media
  });

  it('is null when the server states no limit', async () => {
    const { svc, client } = setup({
      getMediaConfig: vi.fn().mockResolvedValue({}),
    });

    expect(
      await firstValueFrom(svc.uploadLimit(client as unknown as MatrixClient)),
    ).toBeNull();
  });

  it('is null when the server cannot be asked, and asks again next time', async () => {
    const getMediaConfig = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ 'm.upload.size': 1000 });
    const { svc, client } = setup({ getMediaConfig });
    const c = client as unknown as MatrixClient;

    expect(await firstValueFrom(svc.uploadLimit(c))).toBeNull();
    expect(await firstValueFrom(svc.uploadLimit(c))).toBe(1000);
  });
});
