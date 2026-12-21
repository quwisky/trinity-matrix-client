import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  OnInit,
  computed,
  inject,
  input,
  signal,
} from '@angular/core';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormField, form } from '@angular/forms/signals';
import {
  TrnButton,
  TrnCheckboxComponent,
  TrnInput,
} from '@trinity/components/controls';
import {
  AvatarComponent,
  EmptyStateComponent,
} from '@trinity/components/generic-content';
import { TrnAlertService } from '@trinity/components/overlay';
import {
  SpaceContentsService,
  type CreatedSpaceContent,
  type SpaceContentsItem,
  type SpaceContentsSnapshot,
  type SpaceContentsTarget,
} from '@trinity/data-access/room-library';
import { filter } from 'rxjs';
import { DateTimeFormatService } from '@trinity/platform-native';
import { injectRoomsTranslate } from '../shared/rooms-translator';
import { saveFields } from '../shared/save-fields';
import { SpaceSettingsContentsListComponent } from './space-settings-contents-list.component';
import { errorText } from '@trinity/util/matrix';

interface ContentsFeedback {
  readonly tone: 'success' | 'danger';
  readonly message: string;
}

@Component({
  selector: 'trn-space-settings-contents',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('roomSettings')],
  imports: [
    TranslocoDirective,
    AvatarComponent,
    EmptyStateComponent,
    FormField,
    TrnButton,
    TrnCheckboxComponent,
    TrnInput,
    SpaceSettingsContentsListComponent,
  ],
  templateUrl: './space-settings-contents.component.html',
  styleUrl: './space-settings-contents.component.scss',
})
export class SpaceSettingsContentsComponent implements OnInit {
  readonly showUnavailableReason = input(true);
  private readonly contents = inject(SpaceContentsService);
  private readonly alert = inject(TrnAlertService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly dateTime = inject(DateTimeFormatService);
  private readonly translate = injectRoomsTranslate();
  private readonly snapshotState = signal<SpaceContentsSnapshot | null>(null);
  private readonly searchModel = signal({ query: '' });
  private readonly selected = signal<ReadonlySet<string>>(new Set());
  private readonly pickerOpenState = signal(false);
  private readonly pendingState = signal<string | null>(null);
  private readonly feedbackState = signal<ContentsFeedback | null>(null);
  private readonly recoveryState = signal<CreatedSpaceContent | null>(null);

  readonly target = input.required<SpaceContentsTarget>();
  readonly spaceName = input(this.translate('roomSettings.contents.thisSpace'));
  readonly search = form(this.searchModel);
  readonly snapshot = this.snapshotState.asReadonly();
  readonly pickerOpen = this.pickerOpenState.asReadonly();
  readonly pending = this.pendingState.asReadonly();
  readonly feedback = this.feedbackState.asReadonly();
  readonly recovery = this.recoveryState.asReadonly();
  readonly curationBusy = signal(false);
  readonly loading = signal(true);
  readonly actionsBusy = computed(
    () => this.pending() !== null || this.curationBusy(),
  );
  readonly visibleCandidates = computed(() => {
    const term = this.searchModel().query.trim().toLowerCase();
    const candidates = this.snapshot()?.candidates ?? [];
    return term
      ? candidates.filter(
          ({ name, id }) =>
            name.toLowerCase().includes(term) ||
            id.toLowerCase().includes(term),
        )
      : candidates;
  });
  readonly selectedCount = computed(() => this.selected().size);

  ngOnInit(): void {
    this.contents
      .observe(this.target())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((snapshot) => this.publish(snapshot));
  }

  protected hierarchyReason(error: Error): string {
    return errorText(error, this.translate);
  }

  isSelected(id: string): boolean {
    return this.selected().has(id);
  }

  toggle(id: string, checked: boolean): void {
    this.selected.update((current) => {
      const next = new Set(current);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  openPicker(): void {
    if (this.actionsBusy()) return;
    this.feedbackState.set(null);
    this.pickerOpenState.set(true);
  }

  closePicker(): void {
    this.pickerOpenState.set(false);
    this.selected.set(new Set());
    this.searchModel.set({ query: '' });
  }

  addSelected(): void {
    const selected = this.selected();
    const chosen = (this.snapshot()?.candidates ?? []).filter(({ id }) =>
      selected.has(id),
    );
    if (chosen.length === 0 || this.actionsBusy()) return;
    this.pendingState.set('add');
    this.feedbackState.set(null);
    saveFields(
      chosen.map((item) => ({
        field: item.name,
        op: this.contents.link(this.target(), item.id),
      })),
    )
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(({ saved, failed }) => {
        this.pendingState.set(null);
        if (failed.length === 0) {
          this.feedbackState.set({
            tone: 'success',
            message:
              saved.length === 1
                ? this.translate('roomSettings.contents.added', {
                    name: saved[0],
                  })
                : this.translate('roomSettings.contents.addedCount', {
                    count: saved.length,
                  }),
          });
          this.closePicker();
        } else {
          this.feedbackState.set({
            tone: 'danger',
            message: saved.length
              ? this.translate('roomSettings.contents.addedSomeFailed', {
                  saved: this.list(saved),
                  failed: this.list(failed),
                })
              : this.translate('roomSettings.contents.addFailed', {
                  failed: this.list(failed),
                }),
          });
        }
        this.refresh();
      });
  }

  private list(names: readonly string[]): string {
    return new Intl.ListFormat(this.dateTime.prefs().locales as string[], {
      type: 'conjunction',
    }).format(names);
  }

  create(kind: CreatedSpaceContent['kind']): void {
    if (this.actionsBusy()) return;
    this.alert
      .prompt$({
        cancelText: this.translate('roomSettings.contents.cancel'),
        header: this.translate('roomSettings.contents.createHeader', { kind }),
        message: this.translate('roomSettings.contents.createMessage', {
          kind,
          space: this.spaceName(),
        }),
        placeholder: this.translate('roomSettings.contents.namePlaceholder', {
          kind,
        }),
        confirmText: this.translate('roomSettings.contents.create'),
        maxLength: 100,
      })
      .pipe(
        filter((name): name is string => name !== null),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((name) => this.runCreate(kind, name));
  }

  unlink(item: SpaceContentsItem): void {
    if (this.actionsBusy()) return;
    this.alert
      .confirm$({
        cancelText: this.translate('roomSettings.contents.cancel'),
        header: this.translate('roomSettings.contents.unlinkHeader', {
          kind: item.kind,
        }),
        message: this.translate('roomSettings.contents.unlinkMessage', {
          kind: item.kind,
          name: item.name,
          space: this.spaceName(),
        }),
        confirmText: this.translate('roomSettings.contents.remove'),
        variant: 'danger',
      })
      .pipe(filter(Boolean), takeUntilDestroyed(this.destroyRef))
      .subscribe(() => this.runUnlink(item));
  }

  retryLink(): void {
    const item = this.recovery();
    if (!item || this.actionsBusy()) return;
    this.pendingState.set(`retry:${item.id}`);
    this.feedbackState.set(null);
    this.contents
      .link(this.target(), item.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.pendingState.set(null);
          this.recoveryState.set(null);
          this.feedbackState.set({
            tone: 'success',
            message: this.translate('roomSettings.contents.linked', {
              kind: item.kind,
              name: item.name,
            }),
          });
          this.refresh();
        },
        error: (error: unknown) => {
          this.pendingState.set(null);
          this.feedbackState.set({
            tone: 'danger',
            message: this.translate('roomSettings.contents.linkFailed', {
              kind: item.kind,
              reason: errorText(error, this.translate),
            }),
          });
        },
      });
  }

  refresh(): void {
    this.loading.set(true);
    this.contents
      .read(this.target())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((snapshot) => this.publish(snapshot));
  }

  private runCreate(kind: CreatedSpaceContent['kind'], name: string): void {
    if (!name.trim()) return;
    this.pendingState.set(`create:${kind}`);
    this.feedbackState.set(null);
    this.contents
      .create(this.target(), kind, name)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (result) => {
          this.pendingState.set(null);
          if (result.kind === 'created-unlinked') {
            this.recoveryState.set(result.item);
            this.feedbackState.set({
              tone: 'danger',
              message: this.translate('roomSettings.contents.createdNotAdded', {
                name: result.item.name,
                id: result.item.id,
                reason: errorText(result.reason, this.translate),
              }),
            });
          } else {
            this.recoveryState.set(null);
            this.feedbackState.set({
              tone: 'success',
              message: this.translate('roomSettings.contents.createdAndAdded', {
                name: result.item.name,
              }),
            });
          }
          this.refresh();
        },
        error: (error: unknown) => {
          this.pendingState.set(null);
          this.feedbackState.set({
            tone: 'danger',
            message: this.translate('roomSettings.contents.createFailed', {
              kind,
              reason: errorText(error, this.translate),
            }),
          });
        },
      });
  }

  private runUnlink(item: SpaceContentsItem): void {
    this.pendingState.set(`unlink:${item.id}`);
    this.feedbackState.set(null);
    this.contents
      .unlink(this.target(), item.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.pendingState.set(null);
          this.feedbackState.set({
            tone: 'success',
            message: this.translate('roomSettings.contents.removed', {
              name: item.name,
              space: this.spaceName(),
            }),
          });
          this.refresh();
        },
        error: (error: unknown) => {
          this.pendingState.set(null);
          this.feedbackState.set({
            tone: 'danger',
            message: this.translate('roomSettings.contents.removeFailed', {
              name: item.name,
              reason: errorText(error, this.translate),
            }),
          });
        },
      });
  }

  private publish(snapshot: SpaceContentsSnapshot): void {
    const previous = this.snapshot();
    this.snapshotState.set(
      snapshot.availability !== 'available' &&
        previous &&
        previous.target.accountId === snapshot.target.accountId &&
        previous.target.spaceId === snapshot.target.spaceId
        ? {
            ...snapshot,
            items: previous.items,
            curationLinks: previous.curationLinks,
          }
        : snapshot,
    );
    this.loading.set(false);
  }
}
