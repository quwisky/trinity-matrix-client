import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { TrnButton } from '@trinity/components/controls';
import {
  TrnSettingsGroupComponent,
  TrnSurfaceService,
} from '@trinity/components/overlay';
import { settingsTranslator } from '../../shared/settings-translator';
import { ReportBugDialogComponent } from '../report-bug/report-bug-dialog.component';

/**
 * Settings › Advanced › Report a problem. The sign-in screen, System status and the desktop
 * title bar open the same dialog through `BUG_REPORT_LAUNCHER`; here it opens directly.
 */
@Component({
  selector: 'trn-report-bug-group',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './report-bug-group.component.html',
  providers: [provideTranslocoScope('settings')],
  imports: [TranslocoDirective, TrnButton, TrnSettingsGroupComponent],
})
export class ReportBugGroupComponent {
  private readonly surfaces = inject(TrnSurfaceService);
  private readonly translate = settingsTranslator();

  openReport(): void {
    this.surfaces.open(ReportBugDialogComponent, {
      ariaLabel: this.translate()('settings.advanced.report.dialog.title'),
      autoFocus: '[data-autofocus]',
    });
  }
}
