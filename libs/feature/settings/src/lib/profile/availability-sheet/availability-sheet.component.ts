import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { TrnButton } from '@trinity/components/controls';
import { TrnIconComponent } from '@trinity/components/foundations';
import {
  TrnDialogRef,
  TrnDialogShellComponent,
  TrnInsetDividerComponent,
  TrnInsetGroup,
  TrnInsetRow,
} from '@trinity/components/overlay';
import { type PresenceState } from '@trinity/util/matrix';
import { settingsTranslator } from '../../shared/settings-translator';
import { OwnPresenceEditor } from '../own-presence-editor';
import { PRESENCE_CHOICES } from '../presence-choices';

/**
 * Settings › Profile › Availability. Open it with the injector of the page that provides
 * `OwnPresenceEditor`, which also reports a failed change.
 */
@Component({
  selector: 'trn-availability-sheet',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './availability-sheet.component.html',
  providers: [provideTranslocoScope('settings')],
  imports: [
    TranslocoDirective,
    TrnButton,
    TrnDialogShellComponent,
    TrnIconComponent,
    TrnInsetDividerComponent,
    TrnInsetGroup,
    TrnInsetRow,
  ],
})
export class AvailabilitySheetComponent {
  private readonly sheet = inject(TrnDialogRef);
  private readonly editor = inject(OwnPresenceEditor);

  protected readonly text = settingsTranslator();
  protected readonly choices = PRESENCE_CHOICES;
  protected readonly selectedState = this.editor.selectedState;

  protected choose(state: PresenceState): void {
    if (state !== this.selectedState()) {
      this.editor.choose(state);
    }
    this.sheet.close();
  }
}
