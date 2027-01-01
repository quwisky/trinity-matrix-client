import { heicToJpeg } from './heic-to-jpeg';
import { isAnimatedGif } from './image-metadata/gif-metadata';
import { isPng } from './image-metadata/png-metadata';
import { isAnimatedWebp } from './image-metadata/webp-metadata';
import {
  canvasToBlob,
  decodeImage,
  fitWithin,
  hasTransparency,
  isAnimatedPng,
} from './media-processing';
import { UnsupportedPhotoError } from './photo-upload';
import { isSvgFile } from './picture-format';

export type OpenedPicture =
  /** Upright, and at most 4096 px on its long edge. Whoever takes it closes the bitmap. */
  | { readonly kind: 'still'; readonly bitmap: ImageBitmap }
  /** The file as it was picked, with the type of its content. */
  | { readonly kind: 'animated'; readonly file: File };

/** A square in the unturned picture's own pixels. */
export interface PictureCrop {
  readonly centreX: number;
  readonly centreY: number;
  readonly side: number;
  /** Quarter turns to the right, applied after cutting. */
  readonly turns: number;
}

const OPENED_EDGE_PX = 4096;
const CROPPED_EDGE_PX = 1024;
const JPEG_QUALITY = 0.9;

/** Rejects with {@link UnsupportedPhotoError} for an SVG or a file this device cannot read. */
export async function openPicture(file: File): Promise<OpenedPicture> {
  try {
    if (await isSvgFile(file)) throw new UnsupportedPhotoError();
    const animatedType = animatedTypeOf(await file.arrayBuffer());
    if (animatedType) {
      (await decodeImage(file)).close();
      return { kind: 'animated', file: withType(file, animatedType) };
    }
    const upright = await heicToJpeg(file, undefined, OPENED_EDGE_PX);
    return {
      kind: 'still',
      bitmap: await shrunk(await decodeImage(upright)),
    };
  } catch (error) {
    if (error instanceof UnsupportedPhotoError) throw error;
    const refusal = new UnsupportedPhotoError();
    refusal.cause = error;
    throw refusal;
  }
}

/** Null for a still picture. */
function animatedTypeOf(buffer: ArrayBuffer): string | null {
  const bytes = new Uint8Array(buffer);
  if (isAnimatedGif(bytes)) return 'image/gif';
  if (isAnimatedWebp(bytes)) return 'image/webp';
  if (isPng(bytes) && isAnimatedPng(buffer)) return 'image/png';
  return null;
}

/** `uploadPhoto` redraws a file of any type it does not list, as one still frame. */
function withType(file: File, type: string): File {
  return file.type === type ? file : new File([file], file.name, { type });
}

/** `bitmap` itself when it is small enough, else a smaller one in its place. */
async function shrunk(bitmap: ImageBitmap): Promise<ImageBitmap> {
  const { w, h } = fitWithin(bitmap.width, bitmap.height, OPENED_EDGE_PX);
  if (w === bitmap.width && h === bitmap.height) return bitmap;
  try {
    return await createImageBitmap(bitmap, {
      resizeWidth: w,
      resizeHeight: h,
      resizeQuality: 'high',
    });
  } finally {
    bitmap.close();
  }
}

/** Cut out `crop`, at most 1024 px wide. Rejects with {@link UnsupportedPhotoError}. */
export async function cropPicture(
  source: CanvasImageSource,
  { centreX, centreY, side, turns }: PictureCrop,
): Promise<File> {
  const edge = Math.max(1, Math.min(CROPPED_EDGE_PX, Math.round(side)));
  const canvas = document.createElement('canvas');
  canvas.width = edge;
  canvas.height = edge;
  const context = canvas.getContext('2d');
  if (!context) throw new UnsupportedPhotoError();
  context.imageSmoothingQuality = 'high';
  context.translate(edge / 2, edge / 2);
  context.rotate((turns * Math.PI) / 2);
  context.scale(edge / side, edge / side);
  context.drawImage(source, -centreX, -centreY);
  const type = hasTransparency(context, edge, edge)
    ? 'image/webp'
    : 'image/jpeg';
  const blob = await canvasToBlob(canvas, type, JPEG_QUALITY);
  if (!blob) throw new UnsupportedPhotoError();
  // Safari answers a request for WebP with a PNG.
  return new File([blob], 'photo', { type: blob.type });
}
