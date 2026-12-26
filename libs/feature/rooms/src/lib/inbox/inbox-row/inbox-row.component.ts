import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  output,
} from '@angular/core';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { AvatarComponent } from '@trinity/components/generic-content';
import { type InboxRow } from '@trinity/data-access/notifications';
import { toShield } from '@trinity/data-access/timeline';
import { DateTimeFormatService } from '@trinity/platform-native';
import { initialOf } from '@trinity/util/matrix';
import { UnencryptedMarkComponent } from '../../shared/unencrypted-mark/unencrypted-mark.component';
import { roomsTranslator } from '../../shared/rooms-translator';

@Component({
  selector: 'trn-inbox-row',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('rooms')],
  imports: [TranslocoDirective, AvatarComponent, UnencryptedMarkComponent],
  templateUrl: './inbox-row.component.html',
  styleUrl: './inbox-row.component.scss',
})
export class InboxRowComponent {
  protected readonly fmt = inject(DateTimeFormatService);
  private readonly translate = roomsTranslator();
  protected readonly initial = computed(() => initialOf(this.row().roomName));
  protected readonly shield = computed(() => toShield(this.row().origin));
  protected readonly previewText = computed(() => {
    const preview = this.row().preview;
    switch (preview.kind) {
      case 'text':
        return preview.text;
      case 'call':
        return this.translate()(
          preview.ring ? 'call.ring.label' : 'notification.callStarted',
        );
      case 'hidden':
        return this.translate()('notification.newMessage');
      case 'encrypted':
        return this.translate()('rooms.inbox.encrypted');
      case 'unavailable':
        return this.translate()('rooms.inbox.unavailable');
    }
  });

  readonly row = input.required<InboxRow>();
  readonly unread = input(false);
  readonly current = input(false);
  readonly opened = output<void>();
}
