import { Injectable, inject } from '@angular/core';
import { WorkspaceNavigationService } from '@trinity/application/workspace';
import { TrnToastService } from '@trinity/components/overlay';
import { MediaPipeline } from '@trinity/data-access/media';
import { ConversationRuntime } from '@trinity/data-access/timeline';
import {
  isInstalledNativePlatform,
  type InboundShare,
  type InboundShareFiles,
} from '@trinity/platform-native';
import {
  EMPTY,
  catchError,
  defaultIfEmpty,
  finalize,
  from,
  map,
  of,
  switchMap,
  take,
  timeout,
  type Observable,
} from 'rxjs';
import {
  effectiveUploadLimit,
  tooLargeMessage,
  type UploadLimit,
} from '../message-composer/upload-limit';
import { SharedFilesInbox } from './shared-files-inbox';
import { QuickSwitcherService } from '../quick-switcher/quick-switcher.service';
import { injectRoomsTranslate } from '../shared/rooms-translator';

/** How long a share waits for the homeserver's upload limit before this device's applies. */
const UPLOAD_LIMIT_WAIT_MS = 3000;

/**
 * Puts what another app shared into a conversation's composer: the quick switcher picks the
 * conversation, the text joins its draft, and the files wait in the inbox for its composer to stage
 * them. Nothing is sent: the person reviews the draft and presses Send.
 */
@Injectable({ providedIn: 'root' })
export class ShareIntoRoomService {
  private readonly switcher = inject(QuickSwitcherService);
  private readonly runtime = inject(ConversationRuntime);
  private readonly pipeline = inject(MediaPipeline);
  private readonly workspace = inject(WorkspaceNavigationService);
  private readonly toast = inject(TrnToastService);
  private readonly translate = injectRoomsTranslate();
  private readonly inbox = inject(SharedFilesInbox);
  private readonly nativeMobile = isInstalledNativePlatform();

  /** Cold. Ask where the share goes and put it there; a cancelled pick drops the share. */
  deliver$(share: InboundShare): Observable<void> {
    return this.switcher.pick$().pipe(
      switchMap((selection) => {
        if (selection?.kind !== 'conversation') {
          if (selection) this.fail(this.translate('composer.share.chooseRoom'));
          return EMPTY;
        }
        const { accountId, roomId } = selection;
        return this.read(share, accountId).pipe(
          switchMap(({ loaded, limit }) => {
            if (loaded.oversized > 0) {
              this.fail(
                tooLargeMessage(
                  'file',
                  limit,
                  this.translate,
                  loaded.oversized,
                ),
              );
            }
            if (loaded.unreadable > 0) {
              this.fail(
                this.translate('composer.share.unreadable', {
                  count: loaded.unreadable,
                }),
              );
            }
            if (share.text) {
              this.runtime.keepDraft({ accountId, roomId }, share.text);
            }
            return this.workspace.navigate(selection).pipe(
              map((outcome) => {
                if (outcome.kind !== 'ready') {
                  this.fail(this.translate('composer.share.openFailed'));
                } else if (loaded.files.length > 0) {
                  // Only once the conversation is open: files left waiting would be staged
                  // whenever it next opened.
                  this.inbox.put({ accountId, roomId, files: loaded.files });
                }
              }),
            );
          }),
        );
      }),
      catchError(() => {
        this.fail(this.translate('composer.share.readFailed'));
        return EMPTY;
      }),
      // However it ends, the host's copy of the share is no longer needed.
      finalize(() => share.discard()),
    );
  }

  private read(
    share: InboundShare,
    accountId: string,
  ): Observable<{ loaded: InboundShareFiles; limit: UploadLimit }> {
    return this.pipeline.uploadLimit(accountId).pipe(
      take(1),
      timeout({ first: UPLOAD_LIMIT_WAIT_MS, with: () => of(null) }),
      catchError(() => of(null)),
      defaultIfEmpty(null),
      map((bytes) => effectiveUploadLimit(bytes, this.nativeMobile)),
      switchMap((limit) =>
        share.fileCount > 0
          ? from(share.load(limit.bytes)).pipe(
              // The text still reaches the draft when the files cannot be read at all.
              catchError(() =>
                of({ files: [], oversized: 0, unreadable: share.fileCount }),
              ),
              map((loaded) => ({ loaded, limit })),
            )
          : of({ loaded: { files: [], oversized: 0, unreadable: 0 }, limit }),
      ),
    );
  }

  private fail(message: string): void {
    this.toast.show(message, { duration: 5000, variant: 'danger' });
  }
}
