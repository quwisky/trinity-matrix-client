import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  type ElementRef,
  afterRenderEffect,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed, toObservable } from '@angular/core/rxjs-interop';
import { TrnButton } from '@trinity/components/controls';
import { TrnAlertService } from '@trinity/components/overlay';
import {
  JoinRule,
  RoomAdministrationError,
  RoomEncryptionService,
} from '@trinity/data-access/room-administration';
import { TranslocoPipe } from '@jsverse/transloco';
import { filter, of, switchMap, tap } from 'rxjs';
import { RoomSettingsDraftService } from '../room-settings-draft.service';
import { injectRoomsTranslate } from '../../shared/rooms-translator';
import { settingsActionFailure } from '../settings-action-failure';

/**
 * `done`: the server took the event and this device encrypts there. `late`: the server has
 * it but this device could not apply it, so the SDK may still send unencrypted from here;
 * Turn on then retries applying it here, without asking again.
 */
type Phase = 'idle' | 'sending' | 'done' | 'late';

/** Room settings › General › Encryption: the room's status and the one-way Turn on. */
@Component({
  selector: 'trn-room-settings-encryption',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslocoPipe, TrnButton],
  templateUrl: './room-settings-encryption.component.html',
  styleUrl: './room-settings-encryption.component.scss',
})
export class RoomSettingsEncryptionComponent {
  private readonly draft = inject(RoomSettingsDraftService);
  private readonly encryption = inject(RoomEncryptionService);
  private readonly alert = inject(TrnAlertService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly translate = injectRoomsTranslate();
  private readonly phase = signal<Phase>('idle');
  private readonly errorState = signal<string | null>(null);
  private readonly statusLine =
    viewChild<ElementRef<HTMLElement>>('statusLine');
  private readonly lateLine = viewChild<ElementRef<HTMLElement>>('lateLine');

  readonly errorId = 'room-settings-encryption-error';
  readonly error = this.errorState.asReadonly();
  /** Sync may never deliver the event this device sent, so its own confirmed apply counts. */
  readonly encrypted = computed(() =>
    this.phase() === 'done' ? true : (this.draft.snapshot()?.encrypted ?? null),
  );
  readonly permission = computed(
    () => this.draft.snapshot()?.permissions.encryption ?? null,
  );
  readonly status = computed(() => {
    if (this.late())
      return this.translate('roomSettings.encryption.lateStatus');
    const encrypted = this.encrypted();
    if (encrypted === null) {
      return this.translate('roomSettings.encryption.statusUnavailable');
    }
    return encrypted
      ? this.translate('roomSettings.encryption.encrypted')
      : this.translate('roomSettings.encryption.notEncrypted');
  });
  readonly offered = computed(() => this.encrypted() === false);
  /** The phase as the user sees it: sync delivering the event ends any request. */
  readonly view = computed<Phase>(() => {
    const phase = this.phase();
    return phase !== 'idle' && this.encrypted() === true ? 'done' : phase;
  });
  readonly busy = computed(() => this.view() === 'sending');
  readonly late = computed(() => this.view() === 'late');
  readonly buttonLabel = computed(() =>
    this.busy()
      ? this.translate('roomSettings.encryption.busy')
      : this.late()
        ? this.translate('roomSettings.encryption.retryHere')
        : this.translate('roomSettings.encryption.turnOnEllipsis'),
  );
  readonly lateWarning = this.translate('roomSettings.encryption.late');
  /** Text for the one persistent live region, so each change is announced. */
  readonly announcement = computed(() => {
    switch (this.view()) {
      case 'sending':
        return this.translate('roomSettings.encryption.busy');
      case 'late':
        return this.translate('roomSettings.encryption.lateAnnouncement');
      case 'done':
        return this.translate('roomSettings.encryption.on');
      default:
        return this.error() ?? '';
    }
  });
  private readonly withdrawn$ = toObservable(this.offered).pipe(
    filter((offered) => !offered),
  );

  constructor() {
    // When the outcome replaces the button that held focus, focus follows it there.
    afterRenderEffect(() => {
      const view = this.view();
      if (view !== 'done' && view !== 'late') return;
      const target = view === 'done' ? this.statusLine() : this.lateLine();
      const active = target?.nativeElement.ownerDocument.activeElement;
      if (!active || active === active.ownerDocument.body) {
        target?.nativeElement.focus();
      }
    });
  }

  turnOn(): void {
    const snapshot = this.draft.snapshot();
    const from = this.phase();
    if (!snapshot || (from !== 'idle' && from !== 'late')) return;
    const { accountId, roomId } = snapshot.target;
    const message =
      snapshot.access.joinRule === JoinRule.Public
        ? this.translate('roomSettings.encryption.warningPublic')
        : this.translate('roomSettings.encryption.warning');
    // The room is already encrypted on the server, so a retry has nothing left to confirm.
    const confirmed$ =
      from === 'late'
        ? of(true)
        : this.alert.confirm$({
            cancelText: this.translate('roomSettings.encryption.cancel'),
            header: this.translate('roomSettings.encryption.confirmHeader'),
            message,
            confirmText: this.translate('roomSettings.encryption.turnOn'),
            variant: 'danger',
            closeWhen: this.withdrawn$,
          });
    confirmed$
      .pipe(
        filter(Boolean),
        filter(() => this.phase() === from),
        tap(() => {
          this.errorState.set(null);
          this.phase.set('sending');
        }),
        switchMap(() =>
          this.encryption
            .turnOn({ accountId, roomId })
            .pipe(tap({ complete: () => this.phase.set('done') })),
        ),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        error: (error: unknown) => {
          const partial =
            error instanceof RoomAdministrationError &&
            error.outcome.failure === 'partial-update';
          this.phase.set(partial ? 'late' : from);
          if (partial) return;
          this.errorState.set(
            settingsActionFailure(
              error,
              this.translate,
              this.translate('roomSettings.encryption.failed'),
            ),
          );
        },
      });
  }
}
