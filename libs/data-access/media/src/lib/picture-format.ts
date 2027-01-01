import { mimeEssence } from '@trinity/util/matrix';
import {
  strippableFormat,
  type StrippableImageFormat,
} from './image-metadata/image-metadata';
import { SVG_SNIFF_BYTES } from './image-metadata/svg-metadata';

/** The format the content is in, whatever the file's name and type say. */
export async function formatOf(
  file: File,
): Promise<StrippableImageFormat | null> {
  const head = await file.slice(0, SVG_SNIFF_BYTES).arrayBuffer();
  return strippableFormat(new Uint8Array(head));
}

export async function isSvgFile(file: File): Promise<boolean> {
  return (
    mimeEssence(file.type) === 'image/svg+xml' ||
    (await formatOf(file)) === 'svg'
  );
}
