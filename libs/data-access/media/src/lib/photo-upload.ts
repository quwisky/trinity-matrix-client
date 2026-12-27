import { mimeEssence } from '@trinity/util/matrix';
import type { MatrixClient } from 'matrix-js-sdk';
import { Observable, defer, from, map, switchMap } from 'rxjs';
import { withoutImageMetadata } from './image-metadata/strip-file-metadata';

const PHOTO_EXTENSIONS: ReadonlyMap<string, string> = new Map([
  ['image/jpeg', '.jpg'],
  ['image/png', '.png'],
  ['image/gif', '.gif'],
  ['image/webp', '.webp'],
]);

/**
 * Upload a profile, room or space photo and emit its `mxc://`. Cold.
 *
 * Such a photo is readable well beyond one room, so it leaves without its location, camera and
 * capture time. Its file name can say the same, or name a person, and a homeserver gives the
 * name to whoever downloads the photo, so a neutral one goes up instead.
 */
export function uploadPhoto(
  client: MatrixClient,
  file: File,
): Observable<string> {
  return defer(() => from(withoutImageMetadata(file))).pipe(
    switchMap((photo) =>
      client.uploadContent(photo, {
        name: `photo${PHOTO_EXTENSIONS.get(mimeEssence(photo.type)) ?? ''}`,
        type: photo.type || 'application/octet-stream',
      }),
    ),
    map((response) => response.content_uri),
  );
}
