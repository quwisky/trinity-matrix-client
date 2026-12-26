import { Injectable, inject } from '@angular/core';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import {
  pillMentions,
  unformattedText,
  type Mention,
} from '@trinity/util/matrix';
import { editedContent } from './shields';

/** What an edit starts from besides the message's text. */
export interface EditSource {
  readonly mentions: readonly Mention[];
  /** The message's text when it has no formatting of its own, else null. */
  readonly unformatted: string | null;
}

@Injectable({ providedIn: 'root' })
export class EditSourceService {
  private readonly matrix = inject(MatrixClientService);

  /** Null while the message is not loaded or cannot be read. */
  of(
    accountId: string | null,
    roomId: string | null,
    messageId: string,
  ): EditSource | null {
    const event = this.matrix
      .clientFor(accountId ?? '')
      ?.getRoom(roomId ?? '')
      ?.findEventById(messageId);
    try {
      const content = editedContent(event);
      const mentions = pillMentions(content);
      return { mentions, unformatted: unformattedText(content, mentions) };
    } catch {
      return null;
    }
  }
}
