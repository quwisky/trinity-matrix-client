import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
} from '@angular/core';
import { TrnButton } from '@trinity/components/controls';
import { TrnIconComponent } from '@trinity/components/foundations';
import { AvatarComponent } from '@trinity/components/generic-content';
import type {
  LegacyCall,
  LegacyCallEndReason,
} from '@trinity/data-access/calls';
import { commonTranslator } from '@trinity/runtime/i18n';
import { initialOf } from '@trinity/util/matrix';

/** Keys under `call` in the `common` translation file. */
const END_TEXT: Record<LegacyCallEndReason, string> = {
  missed: 'ended.missed',
  declined: 'ended.declined',
  'answered-elsewhere': 'ended.answered-elsewhere',
  ended: 'ended.ended',
};

/** A legacy 1:1 call's remote video or caller avatar, self-view and controls. */

@Component({
  selector: 'trn-legacy-call-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AvatarComponent, TrnButton, TrnIconComponent],
  templateUrl: './legacy-call-view.component.html',
  styleUrl: './legacy-call-view.component.scss',
})
export class LegacyCallViewComponent {
  readonly call = input.required<LegacyCall>();
  readonly name = input('');
  readonly hangUp = output();

  protected readonly t = commonTranslator();
  protected readonly initial = computed(() => initialOf(this.name()));
  // A failed call is explained by the host's failure strip instead.
  protected readonly ended = computed(() => {
    if (this.call().state() !== 'ended') return null;
    const reason = this.call().endReason();
    return reason ? END_TEXT[reason] : null;
  });
  protected readonly status = computed(
    () =>
      this.ended() ??
      (this.call().state() === 'connected' ? 'connected' : 'connecting'),
  );
  // The video element stays mounted either way: it also plays a voice call's audio.
  protected readonly showRemoteVideo = computed(
    () =>
      this.call().video() &&
      (this.call().remoteStream()?.getVideoTracks().length ?? 0) > 0,
  );
}
