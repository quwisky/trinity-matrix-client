import type { MatrixClient } from 'matrix-js-sdk';
import { Observable, from, switchMap } from 'rxjs';
import { withoutImageMetadata } from '@trinity/data-access/media';

/** Upload a picked image without its location, camera and capture-time metadata. Cold. */
export function uploadImage(
  client: MatrixClient,
  file: File,
): Observable<{ content_uri: string }> {
  return from(withoutImageMetadata(file)).pipe(
    switchMap((upload) =>
      client.uploadContent(upload, {
        name: file.name,
        type: file.type || 'application/octet-stream',
      }),
    ),
  );
}
