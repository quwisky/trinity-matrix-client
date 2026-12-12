import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import {
  TrnRadioGroupComponent,
  type TrnRadioOption,
} from '@trinity/components/controls';
import {
  TrnSettingsGroupComponent,
  TrnSettingsRowComponent,
} from '@trinity/components/overlay';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { InvitePermissionService } from '@trinity/data-access/room-library';
import { catchError, last, map, of } from 'rxjs';
import { settingsTranslator } from '../shared/settings-translator';

type InviteChoice = 'allow' | 'block';

/** Settings › Privacy › Invites: the server-enforced "Who can invite you" choice. */
@Component({
  selector: 'trn-invite-permission-setting',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './invite-permission-setting.component.html',
  providers: [provideTranslocoScope('settings')],
  imports: [
    TranslocoDirective,
    TrnSettingsGroupComponent,
    TrnSettingsRowComponent,
    TrnRadioGroupComponent,
  ],
})
export class InvitePermissionSettingComponent {
  private readonly permission = inject(InvitePermissionService);
  private readonly matrix = inject(MatrixClientService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly translate = settingsTranslator();
  /**
   * The choice shown ahead of the server. The native radio checks itself on click, so a failed
   * save must move the bound value back for the control to follow.
   */
  private readonly pending = signal<InviteChoice | null>(null);
  /** Writes still settling; the service runs them in order and finishes them if this closes. */
  private queued = 0;

  protected readonly options = computed<
    readonly TrnRadioOption<InviteChoice>[]
  >(() => {
    const text = this.translate();
    return [
      {
        value: 'allow',
        label: text('settings.privacy.invites.allow'),
        testId: 'privacy-invites-allow',
      },
      {
        value: 'block',
        label: text('settings.privacy.invites.block'),
        description: text('settings.privacy.invites.blockDescription'),
        testId: 'privacy-invites-block',
      },
    ];
  });
  protected readonly supported = this.permission.supported;
  protected readonly error = signal<string | null>(null);
  /** With several accounts signed in, says which one the setting belongs to. */
  protected readonly description = computed(() => {
    const account = this.matrix.activeUserId();
    return this.matrix.accountIds().length > 1 && account
      ? this.translate()('settings.privacy.invites.accountDescription', {
          account,
        })
      : undefined;
  });
  protected readonly choice = computed<InviteChoice>(
    () => this.pending() ?? (this.permission.blocked() ? 'block' : 'allow'),
  );

  constructor() {
    this.permission
      .runProjection()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe();
  }

  protected choose(choice: InviteChoice): void {
    if (choice === this.choice()) return;
    this.error.set(null);
    this.pending.set(choice);
    this.queued += 1;
    this.permission
      .setBlocked(choice === 'block')
      .pipe(
        last(undefined, undefined),
        map(() => true),
        catchError(() => of(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((saved) => {
        this.queued -= 1;
        this.error.set(
          saved
            ? null
            : this.translate()('settings.privacy.invites.saveFailed'),
        );
        if (this.queued === 0) this.pending.set(null);
      });
  }
}
