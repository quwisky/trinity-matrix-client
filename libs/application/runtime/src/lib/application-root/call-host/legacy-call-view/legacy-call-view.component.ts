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
import type { LegacyCall } from '@trinity/data-access/calls';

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

  protected readonly initial = computed(
    () => this.name().trim().charAt(0).toUpperCase() || '?',
  );
  protected readonly status = computed(() =>
    this.call().state() === 'connected'
      ? `Connected to ${this.name()}`
      : `Connecting to ${this.name()}`,
  );
  // The video element stays mounted either way: it also plays a voice call's audio.
  protected readonly showRemoteVideo = computed(
    () =>
      this.call().video() &&
      (this.call().remoteStream()?.getVideoTracks().length ?? 0) > 0,
  );
}
