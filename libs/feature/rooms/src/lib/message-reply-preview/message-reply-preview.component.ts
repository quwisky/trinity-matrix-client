import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
} from '@angular/core';
import { provideTranslocoScope } from '@jsverse/transloco';
import { AvatarComponent } from '@trinity/components/generic-content';
import { type ReplyPreview } from '@trinity/data-access/timeline';
import { roomsTranslator } from '../shared/rooms-translator';
import { UnencryptedMarkComponent } from '../shared/unencrypted-mark/unencrypted-mark.component';

@Component({
  selector: 'trn-message-reply-preview',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('timeline')],
  imports: [AvatarComponent, UnencryptedMarkComponent],
  templateUrl: './message-reply-preview.component.html',
  styleUrl: './message-reply-preview.component.scss',
})
export class MessageReplyPreviewComponent {
  private readonly translate = roomsTranslator('timeline');

  readonly reply = input.required<ReplyPreview>();
  readonly jump = output<string>();
  readonly label = computed(() => {
    const { senderName, shield } = this.reply();
    return shield
      ? this.translate()('timeline.replyPreview.labelShield', {
          name: senderName,
          reason: this.translate()(shield.reasonKey).toLowerCase(),
        })
      : this.translate()('timeline.replyPreview.label', { name: senderName });
  });
}
