/**
 * Edge (px) of the square a BlurHash is encoded from and decoded to. A hash describes its image
 * in proportions, not pixels, so the square stretches to any shape without loss.
 */
export const BLURHASH_EDGE_PX = 32;

/** The library checks a hash's length only, and decodes characters outside base83 as noise. */
const BASE83 = /^[0-9A-Za-z#$%*+,\-.:;=?@[\]^_{|}~]+$/;

/** The BlurHash of an image, or null when it cannot be made. Never rejects. */
export async function encodeBlurhash(image: Blob): Promise<string | null> {
  let bitmap: ImageBitmap | undefined;
  try {
    bitmap = await createImageBitmap(image);
    const canvas = document.createElement('canvas');
    canvas.width = BLURHASH_EDGE_PX;
    canvas.height = BLURHASH_EDGE_PX;
    const context = canvas.getContext('2d');
    if (!context) {
      return null;
    }
    context.drawImage(bitmap, 0, 0, BLURHASH_EDGE_PX, BLURHASH_EDGE_PX);
    const pixels = context.getImageData(
      0,
      0,
      BLURHASH_EDGE_PX,
      BLURHASH_EDGE_PX,
    );
    const { encode } = await import('blurhash');
    return encode(pixels.data, BLURHASH_EDGE_PX, BLURHASH_EDGE_PX, 4, 3);
  } catch {
    return null;
  } finally {
    bitmap?.close();
  }
}

/**
 * The RGBA pixels of a received BlurHash, {@link BLURHASH_EDGE_PX} square, or null when the
 * string is not a BlurHash. The hash comes from another user's event: nothing here throws.
 */
export async function decodeBlurhash(
  hash: string,
): Promise<Uint8ClampedArray | null> {
  try {
    const { decode, isBlurhashValid } = await import('blurhash');
    return BASE83.test(hash) && isBlurhashValid(hash).result
      ? decode(hash, BLURHASH_EDGE_PX, BLURHASH_EDGE_PX)
      : null;
  } catch {
    return null;
  }
}
