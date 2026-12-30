import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
} from '@angular/core';
import { TrnButton } from '@trinity/components/controls';
import { TrnIconComponent } from '@trinity/components/foundations';
import {
  AvatarComponent,
  type AvatarShape,
} from '@trinity/components/generic-content';
import { initialOf } from '@trinity/util/matrix';
import {
  ServerAdminNavigation,
  type ServerAdminSection,
} from '../server-admin-navigation';

/** A row that opens its item from anywhere in it. Its content goes beside the picture. */
@Component({
  selector: 'trn-server-admin-list-row',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './admin-list-row.component.html',
  host: { class: 'block' },
  imports: [AvatarComponent, TrnButton, TrnIconComponent],
})
export class AdminListRowComponent {
  protected readonly nav = inject(ServerAdminNavigation);

  /** The item's address: its section, then the segments after it. */
  readonly address =
    input.required<readonly [ServerAdminSection, ...string[]]>();
  /** Picks the picture's colour, so it is the same wherever the item is shown. */
  readonly itemId = input.required<string>();
  readonly name = input.required<string>();
  readonly avatarMxc = input<string | null>(null);
  readonly shape = input<AvatarShape>('person');
  /** The button's `data-testid`. */
  readonly testId = input.required<string>();

  protected readonly initialOf = initialOf;
  /** Whether the item was just left, and so its row takes focus. */
  protected readonly isReturnedFrom = computed(
    () => this.nav.returnedFrom() === this.address().join('/'),
  );
}
