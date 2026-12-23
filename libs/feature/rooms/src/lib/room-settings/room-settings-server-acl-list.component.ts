import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
} from '@angular/core';
import { FormField } from '@angular/forms/signals';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { TrnButton, TrnInput } from '@trinity/components/controls';
import { visibleServerName } from '@trinity/data-access/room-administration';
import { isImeKeydown } from '@trinity/util/ui';
import {
  RoomSettingsServerAclDraftService,
  type ServerAclList,
} from './room-settings-server-acl-draft.service';

/** One list of the staged server ACL, with its add box while the role may edit it. */
@Component({
  selector: 'trn-room-settings-server-acl-list',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('roomSettings')],
  imports: [FormField, TranslocoDirective, TrnButton, TrnInput],
  templateUrl: './room-settings-server-acl-list.component.html',
})
export class RoomSettingsServerAclListComponent {
  /** Entries are written by other admins too, so invisible characters are spelled out. */
  protected readonly visibleServerName = visibleServerName;
  readonly acl = inject(RoomSettingsServerAclDraftService);
  readonly list = input.required<ServerAclList>();
  readonly title = input.required<string>();
  readonly emptyText = input.required<string>();
  readonly inputLabel = input.required<string>();
  /** Names the Add button apart from the other list's. */
  readonly addLabel = input.required<string>();
  readonly entries = computed(() => this.acl.draft()[this.list()]);
  readonly entryError = computed(() => this.acl.entryError()[this.list()]);

  /** Enter adds the entry; the enclosing Access form must not take it as Save. */
  addOnEnter(event: Event): void {
    if (isImeKeydown(event)) return;
    event.preventDefault();
    this.acl.addEntry(this.list());
  }
}
