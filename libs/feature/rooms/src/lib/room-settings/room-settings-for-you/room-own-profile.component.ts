import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  linkedSignal,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormField, disabled, form, maxLength } from '@angular/forms/signals';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { TrnButton, TrnInput } from '@trinity/components/controls';
import { TrnSettingsGroupComponent } from '@trinity/components/overlay';
import {
  MAX_OWN_ROOM_DISPLAY_NAME_LENGTH,
  RoomOwnProfileService,
} from '@trinity/data-access/room-administration';
import { initialOf } from '@trinity/util/matrix';
import { isImeKeydown } from '@trinity/util/ui';
import { type Observable, defer, finalize } from 'rxjs';
import { AvatarFieldComponent } from '../../shared/avatar-field/avatar-field.component';
import { roomsTranslator } from '../../shared/rooms-translator';
import type { PreferenceFeedback } from '../../shared/save-fields';
import { RoomSettingsDraftService } from '../room-settings-draft.service';

/**
 * The name and picture the opening Account shows in this Room only. Each change is written at
 * once, like the Room photo, so nothing here joins the For you section's staged preferences.
 */
@Component({
  selector: 'trn-room-own-profile',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('roomSettings')],
  imports: [
    TranslocoDirective,
    FormField,
    TrnButton,
    TrnInput,
    TrnSettingsGroupComponent,
    AvatarFieldComponent,
  ],
  templateUrl: './room-own-profile.component.html',
  styleUrl: './room-settings-for-you.component.scss',
})
export class RoomOwnProfileComponent {
  private readonly ownProfile = inject(RoomOwnProfileService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly translate = roomsTranslator('roomSettings');
  private readonly savedName = computed(
    () => this.room.snapshot()?.ownProfile.displayName ?? '',
  );
  // Follows the Room: a saved or reset name replaces the edit once the homeserver reports it.
  private readonly nameModel = linkedSignal(() => ({ name: this.savedName() }));

  protected readonly room = inject(RoomSettingsDraftService);
  protected readonly profile = computed(
    () => this.room.snapshot()?.ownProfile ?? null,
  );
  protected readonly maxNameLength = MAX_OWN_ROOM_DISPLAY_NAME_LENGTH;
  protected readonly saving = signal(false);
  protected readonly feedback = signal<PreferenceFeedback | null>(null);
  protected readonly nameForm = form(this.nameModel, (path) => {
    maxLength(path.name, MAX_OWN_ROOM_DISPLAY_NAME_LENGTH);
    disabled(path.name, {
      when: () => this.saving() || !this.room.targetAvailable(),
    });
  });
  protected readonly canSaveName = computed(
    () =>
      this.nameDirty() &&
      this.nameForm.name().valid() &&
      !this.nameForm.name().disabled(),
  );
  protected readonly avatarName = computed(
    () => this.savedName() || (this.room.snapshot()?.target.accountId ?? ''),
  );
  protected readonly initial = computed(() => initialOf(this.avatarName()));

  // Sets `saving` like the name and reset writes: two member-event writes must not overlap.
  protected readonly uploadPicture = (file: File): Observable<void> =>
    defer(() => {
      const target = this.room.snapshot()?.target;
      if (!target) throw new Error('Room settings have no target yet.');
      this.saving.set(true);
      return this.ownProfile
        .setOwnRoomProfile(target, { avatar: file })
        .pipe(finalize(() => this.saving.set(false)));
    });

  /** Whether a typed name has not been saved, for the dialog's unsaved-changes guard. */
  readonly nameDirty = computed(
    () => this.nameModel().name.trim() !== this.savedName(),
  );

  discardName(): void {
    this.nameModel.set({ name: this.savedName() });
  }

  protected saveNameOnEnter(event: Event): void {
    if (!isImeKeydown(event)) this.saveName();
  }

  protected saveName(): void {
    if (!this.canSaveName()) return;
    this.write(
      (target) =>
        this.ownProfile.setOwnRoomProfile(target, {
          displayName: this.nameModel().name.trim(),
        }),
      { saved: 'nameSaved', failed: 'nameNotSaved' },
    );
  }

  protected useAccountProfile(): void {
    this.write((target) => this.ownProfile.resetOwnRoomProfile(target), {
      saved: 'resetDone',
      failed: 'resetFailed',
    });
  }

  private write(
    command: (target: {
      readonly accountId: string;
      readonly roomId: string;
    }) => Observable<void>,
    outcome: { readonly saved: string; readonly failed: string },
  ): void {
    const target = this.room.snapshot()?.target;
    if (!target || this.saving()) return;
    const message = (key: string): string =>
      this.translate()(`roomSettings.ownProfile.${key}`);
    this.saving.set(true);
    this.feedback.set(null);
    command(target)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.saving.set(false);
          this.feedback.set({
            tone: 'success',
            message: message(outcome.saved),
          });
        },
        error: () => {
          this.saving.set(false);
          this.feedback.set({
            tone: 'danger',
            message: message(outcome.failed),
          });
        },
      });
  }
}
