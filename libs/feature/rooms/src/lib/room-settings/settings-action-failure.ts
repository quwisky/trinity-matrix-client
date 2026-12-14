import { RoomAdministrationError } from '@trinity/data-access/room-administration';
import { matrixRequestFailureText } from '@trinity/util/matrix';
import type { RoomsTranslate } from '../shared/rooms-translator';

/**
 * Plain words for a failed Room settings action: the service's own explanation when it
 * refused the action, otherwise the request failure without any server text.
 */
export function settingsActionFailure(
  error: unknown,
  translate: RoomsTranslate,
  fallback: string,
): string {
  if (error instanceof RoomAdministrationError) {
    if (error.messageKey) return translate(error.messageKey);
    if (error.cause !== undefined) {
      return matrixRequestFailureText(error.cause, translate, fallback);
    }
  }
  return matrixRequestFailureText(error, translate, fallback);
}
