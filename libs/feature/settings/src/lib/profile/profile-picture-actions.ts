import { Injectable, computed, inject, signal } from '@angular/core';
import { TrnToastService } from '@trinity/components/overlay';
import { IdentityService } from '@trinity/data-access/identity';
import { errorText } from '@trinity/util/matrix';
import { EMPTY, type Observable, defer, finalize, switchMap } from 'rxjs';
import { settingsTranslator } from '../shared/settings-translator';

type PictureAction = 'uploading' | 'removing';

/**
 * Uploads or removes the profile picture. Closing the page does not cancel a change on its
 * way. Page-scoped: provide it on the page, not in root.
 */
@Injectable()
export class ProfilePictureActions {
  private readonly identity = inject(IdentityService);
  private readonly toast = inject(TrnToastService);
  private readonly translate = settingsTranslator();
  private readonly running = signal<{
    readonly action: PictureAction;
    readonly accountId: string | null;
  } | null>(null);

  /** What is happening to the active account's picture now. */
  readonly current = computed(() => {
    const running = this.running();
    return running?.accountId === this.identity.activeUserId()
      ? running.action
      : null;
  });

  upload(file: File): void {
    // accept="image/*" is only a hint to the file chooser.
    if (!file.type.startsWith('image/')) {
      this.report(this.translate()('settings.profile.notImage'));
    } else if (file.size > MAX_PICTURE_BYTES) {
      this.report(this.translate()('settings.profile.tooLarge'));
    } else {
      this.run('uploading', this.identity.setAvatar(file));
    }
  }

  /** Cold. Waits for the picture, then uploads it, unless the active account changed meanwhile. */
  save(picture: () => Promise<File>): Observable<void> {
    return this.track('uploading', (accountId) =>
      defer(picture).pipe(
        switchMap((file) =>
          accountId === this.identity.activeUserId()
            ? this.identity.setAvatar(file)
            : EMPTY,
        ),
      ),
    );
  }

  remove(): void {
    this.run('removing', this.identity.removeAvatar());
  }

  /** Reports a failure as a toast, unless the active account changed meanwhile. */
  private run(action: PictureAction, request: Observable<void>): void {
    const accountId = this.identity.activeUserId();
    this.track(action, () => request).subscribe({
      error: (error: unknown) => {
        if (accountId === this.identity.activeUserId()) {
          this.report(errorText(error, this.translate()));
        }
      },
    });
  }

  /** `current` shows the action from subscribing until `request` ends. */
  private track(
    action: PictureAction,
    request: (accountId: string | null) => Observable<void>,
  ): Observable<void> {
    return defer(() => {
      const running = { action, accountId: this.identity.activeUserId() };
      this.running.set(running);
      return request(running.accountId).pipe(
        // Another account can have started its own change meanwhile.
        finalize(() =>
          this.running.update((latest) => (latest === running ? null : latest)),
        ),
      );
    });
  }

  private report(message: string): void {
    this.toast.show(message, { variant: 'danger' });
  }
}

/** Larger pictures are refused here, before the server answers 413. */
const MAX_PICTURE_BYTES = 8 * 1024 * 1024;
