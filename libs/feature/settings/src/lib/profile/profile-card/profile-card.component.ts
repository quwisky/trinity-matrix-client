import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  input,
} from '@angular/core';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { AvatarComponent } from '@trinity/components/generic-content';
import { TrnInsetGroup } from '@trinity/components/overlay';
import { type IdentityProfile } from '@trinity/data-access/identity';
import { DateTimeFormatService } from '@trinity/platform-native';
import { type PresenceState, initialOf } from '@trinity/util/matrix';
import { minuteClock } from '@trinity/util/ui';

/** Settings › Profile: what other people see about you. It shows saved values only. */
@Component({
  selector: 'trn-profile-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './profile-card.component.html',
  providers: [provideTranslocoScope('settings')],
  imports: [TranslocoDirective, AvatarComponent, TrnInsetGroup],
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

  readonly userId = input.required<string>();
  /** Null while it loads: the card then keeps its size and says so. */
  readonly profile = input.required<IdentityProfile | null>();
  readonly presence = input.required<PresenceState>();
  readonly status = input.required<string>();
  /** The shared zone; null when none is shared. */
  readonly timeZone = input.required<string | null>();
}
