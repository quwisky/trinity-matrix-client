import { computed, inject, signal } from '@angular/core';
import { TrnToastService } from '@trinity/components/overlay';
import { IdentityService } from '@trinity/data-access/identity';
import { errorText } from '@trinity/util/matrix';
import { type Observable } from 'rxjs';
import { settingsTranslator } from '../shared/settings-translator';

type PictureAction = 'uploading' | 'removing';

/**
 * Uploads or removes the profile picture and reports a failure as a toast. Closing the page
 * does not cancel a change on its way. Create it in the page's injection context.
 */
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

  remove(): void {
    this.run('removing', this.identity.removeAvatar());
  }

  private run(action: PictureAction, request: Observable<void>): void {
    const running = { action, accountId: this.identity.activeUserId() };
    this.running.set(running);
    // Another account can have started its own change meanwhile.
    const settle = (): void =>
      this.running.update((latest) => (latest === running ? null : latest));
    request.subscribe({
      error: (error: unknown) => {
        settle();
        if (running.accountId === this.identity.activeUserId()) {
          this.report(errorText(error, this.translate()));
        }
      },
      complete: settle,
    });
  }

  private report(message: string): void {
    this.toast.show(message, { variant: 'danger' });
  }
}

/** Larger pictures are refused here, before the server answers 413. */
const MAX_PICTURE_BYTES = 8 * 1024 * 1024;
