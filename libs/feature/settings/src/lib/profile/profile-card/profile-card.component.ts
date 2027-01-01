import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  input,
  output,
} from '@angular/core';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { TrnActionAvailability, TrnButton } from '@trinity/components/controls';
import { TrnIconComponent } from '@trinity/components/foundations';
import { AvatarComponent } from '@trinity/components/generic-content';
import { TrnInsetGroup } from '@trinity/components/overlay';
import { type IdentityProfile } from '@trinity/data-access/identity';
import { DateTimeFormatService } from '@trinity/platform-native';
import { type PresenceState, initialOf } from '@trinity/util/matrix';
import { minuteClock } from '@trinity/util/ui';
import { type PictureAction } from '../profile-picture-actions';

/**
 * Settings › Profile: what other people see about you, with a button that changes the picture.
 * It shows saved values only.
 */
@Component({
  selector: 'trn-profile-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './profile-card.component.html',
  providers: [provideTranslocoScope('settings')],
  imports: [
    AvatarComponent,
    TranslocoDirective,
    TrnActionAvailability,
    TrnButton,
    TrnIconComponent,
    TrnInsetGroup,
  ],
})
export class ProfileCardComponent {
  private readonly format = inject(DateTimeFormatService);
  private readonly now = minuteClock(inject(DestroyRef));

  protected readonly displayName = computed(
    () => this.profile()?.displayName || this.userId(),
  );
  protected readonly initial = computed(() => initialOf(this.displayName()));
  protected readonly localTime = computed(() => {
    const timeZone = this.timeZone();
    return timeZone && this.format.timeInZone(this.now(), timeZone);
  });
  protected readonly canChangePicture = computed(
    () => this.profile() !== null && this.pictureAction() === null,
  );
  protected readonly buttonKey = computed(() => {
    switch (this.pictureAction()) {
      case 'uploading':
        return 'pictureUploading';
      case 'removing':
        return 'pictureRemoving';
      default:
        return this.profile()?.avatarMxc === null
          ? 'addPicture'
          : 'changePicture';
    }
  });

  readonly userId = input.required<string>();
  /** Null while it loads: the card then keeps its size and says so. */
  readonly profile = input.required<IdentityProfile | null>();
  readonly presence = input.required<PresenceState>();
  readonly status = input.required<string>();
  /** The shared zone; null when none is shared. */
  readonly timeZone = input.required<string | null>();
  /** What is happening to the picture now. */
  readonly pictureAction = input.required<PictureAction | null>();
  /** The pressed button, to hang a menu on. */
  readonly changePicture = output<HTMLElement>();
}
