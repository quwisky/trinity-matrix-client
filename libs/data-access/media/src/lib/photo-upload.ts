import { KeyedError, mimeEssence } from '@trinity/util/matrix';
import type { MatrixClient } from 'matrix-js-sdk';
import { Observable, defer, from, map, switchMap } from 'rxjs';
import { heicToJpeg } from './heic-to-jpeg';
import { strippableFormat } from './image-metadata/image-metadata';
import { withoutImageMetadata } from './image-metadata/strip-file-metadata';
import { SVG_SNIFF_BYTES } from './image-metadata/svg-metadata';
import { encodeBitmap, fitWithin } from './media-processing';

/**
 * The types homeservers make thumbnails of. Everyone sees such a photo as a thumbnail only, so
 * one of any other type would show as initials.
 */
const PHOTO_EXTENSIONS: ReadonlyMap<string, string> = new Map([
  ['image/jpeg', '.jpg'],
  ['image/jpg', '.jpg'],
  ['image/png', '.png'],
  ['image/gif', '.gif'],
  ['image/webp', '.webp'],
]);

const SCALED_FORMATS: ReadonlySet<string | null> = new Set([
  'jpeg',
  'png',
  'gif',
  'webp',
]);
/** Bounds a converted photo: where a WebP cannot be encoded it becomes a PNG, which is large. */
const CONVERTED_EDGE_PX = 1024;

/** The picked file is not a picture that can be shown as a photo. */
export class UnsupportedPhotoError extends KeyedError {
  constructor() {
    super('The file cannot be used as a photo.', 'photo.unsupported');
  }
}

/**
 * Upload a profile, room or space photo and emit its `mxc://`. Cold. Fails with
 * {@link UnsupportedPhotoError} for a file nobody could see as a photo.
 *
 * Such a photo is readable well beyond one room, so it leaves without its location, camera and
 * capture time. Its file name can say the same, or name a person, and a homeserver gives the
 * name to whoever downloads the photo, so a neutral one goes up instead.
 */
export function uploadPhoto(
  client: MatrixClient,
  file: File,
): Observable<string> {
  return defer(() => from(scalablePhoto(file))).pipe(
    switchMap((photo) => withoutImageMetadata(photo)),
    switchMap((photo) =>
      client.uploadContent(photo, {
        name: `photo${PHOTO_EXTENSIONS.get(mimeEssence(photo.type)) ?? ''}`,
        type: photo.type || 'application/octet-stream',
      }),
    ),
    map((response) => response.content_uri),
  );
}

/** `picked` in a format homeservers scale: itself when it is in one, else converted. */
async function scalablePhoto(picked: File): Promise<File> {
  if (
    mimeEssence(picked.type) === 'image/svg+xml' ||
    (await formatOf(picked)) === 'svg'
  ) {
    throw new UnsupportedPhotoError();
  }
  const file = await heicToJpeg(picked);
  if (typeof createImageBitmap !== 'function') {
    if (PHOTO_EXTENSIONS.has(mimeEssence(file.type))) return file;
    throw new UnsupportedPhotoError();
  }
  const bitmap = await createImageBitmap(file, {
    imageOrientation: 'from-image',
  }).catch(() => {
    throw new UnsupportedPhotoError();
  });
  try {
    const isScalable =
      PHOTO_EXTENSIONS.has(mimeEssence(file.type)) &&
      SCALED_FORMATS.has(await formatOf(file));
    if (isScalable) return file;
    const { w, h } = fitWithin(bitmap.width, bitmap.height, CONVERTED_EDGE_PX);
    const converted = await encodeBitmap(bitmap, w, h, 'image/webp');
    if (!converted) throw new UnsupportedPhotoError();
    return new File([converted], 'photo', { type: converted.type });
  } finally {
    bitmap.close();
  }
}

/** The format the content is in, whatever the file's name and type say. */
async function formatOf(file: File): Promise<string | null> {
  const head = await file.slice(0, SVG_SNIFF_BYTES).arrayBuffer();
  return strippableFormat(new Uint8Array(head));
}
