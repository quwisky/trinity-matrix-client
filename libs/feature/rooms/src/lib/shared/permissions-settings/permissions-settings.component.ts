import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterRenderEffect,
  computed,
  effect,
  inject,
  input,
  signal,
  viewChildren,
} from '@angular/core';
import {
  provideTranslocoScope,
  TranslocoDirective,
  TranslocoPipe,
} from '@jsverse/transloco';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { of, switchMap } from 'rxjs';
import {
  TrnButton,
  TrnInput,
  TrnSelectComponent,
  type TrnSelectOption,
} from '@trinity/components/controls';
import { TrnIconComponent } from '@trinity/components/foundations';
import {
  BannerComponent,
  TrnFieldLockComponent,
} from '@trinity/components/generic-content';
import {
  TrnAlertService,
  TrnSettingsGroupComponent,
  TrnSettingsRowComponent,
} from '@trinity/components/overlay';
import {
  MAX_POWER_LEVEL,
  RoomPermissionsService,
  type PermissionRowView,
  type PermissionTargetKind,
} from '@trinity/data-access/room-administration';
import { roomsTranslator } from '../rooms-translator';
import { settingsActionFailure } from '../../room-settings/settings-action-failure';

type Choice = number | 'custom' | 'mixed';

const STANDARD: readonly { value: Choice; labelKey: string }[] = [
  { value: 0, labelKey: 'roomSettings.permissions.member' },
  { value: 50, labelKey: 'roomSettings.permissions.moderator' },
  { value: 100, labelKey: 'roomSettings.permissions.admin' },
  { value: 'custom', labelKey: 'roomSettings.permissions.custom' },
];

/** "Roles and permissions" editor for one room or space; the hub guards closing via `dirty()`. */
@Component({
  selector: 'trn-permissions-settings',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('roomSettings')],
  imports: [
    TranslocoDirective,
    TranslocoPipe,
    TrnFieldLockComponent,
    BannerComponent,
    TrnButton,
    TrnIconComponent,
    TrnInput,
    TrnSelectComponent,
    TrnSettingsGroupComponent,
    TrnSettingsRowComponent,
  ],
  templateUrl: './permissions-settings.component.html',
  styleUrl: './permissions-settings.component.scss',
})
export class PermissionsSettingsComponent {
  private readonly service = inject(RoomPermissionsService);
  private readonly alerts = inject(TrnAlertService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly translate = roomsTranslator('roomSettings');

  readonly accountId = input.required<string>();
  readonly roomId = input.required<string>();
  readonly kind = input.required<PermissionTargetKind>();

  protected readonly changes = signal<ReadonlyMap<string, number>>(new Map());
  protected readonly customText = signal<ReadonlyMap<string, string>>(
    new Map(),
  );
  // Saved levels shown until the row's level moves off what it was when Save was pressed:
  // our event or a later one has synced, so the view is current again.
  private readonly saved = signal<
    ReadonlyMap<string, { level: number; before: PermissionRowView['level'] }>
  >(new Map());
  protected readonly saving = signal(false);
  protected readonly error = signal<string | null>(null);

  protected readonly view = computed(() =>
    this.service.view(
      { accountId: this.accountId(), roomId: this.roomId() },
      this.kind(),
    ),
  );
  protected readonly groups = computed(() => {
    const groups = new Map<string, PermissionRowView[]>();
    for (const row of this.view().rows) {
      groups.set(row.row.group, [...(groups.get(row.row.group) ?? []), row]);
    }
    return [...groups].map(([title, rows]) => ({ title, rows }));
  });
  private readonly cap = computed(() => {
    const power = this.view().myPower;
    return Number.isFinite(power) ? power : null;
  });
  protected readonly customError = computed(() => {
    const cap = this.cap();
    return cap === null
      ? this.translate()('roomSettings.permissions.wholeNumber')
      : this.translate()('roomSettings.permissions.wholeNumberUpTo', { cap });
  });
  protected readonly invalidIds = computed(() => {
    const invalid = new Set<string>();
    for (const [id, text] of this.customText()) {
      if (this.parse(text) === null) invalid.add(id);
    }
    return invalid;
  });
  protected readonly canSave = computed(
    () =>
      this.view().editable &&
      this.changes().size > 0 &&
      this.invalidIds().size === 0 &&
      !this.saving(),
  );

  private readonly customErrors =
    viewChildren<ElementRef<HTMLElement>>('customErrorText');
  private readonly scrolledErrors = new WeakSet<HTMLElement>();

  constructor() {
    // A new Custom error can land under the sticky Save bar; bring it into view.
    afterRenderEffect(() => {
      for (const { nativeElement } of this.customErrors()) {
        if (this.scrolledErrors.has(nativeElement)) continue;
        this.scrolledErrors.add(nativeElement);
        nativeElement.scrollIntoView({ block: 'nearest' });
      }
    });
    effect(() => {
      const levels = new Map(
        this.view().rows.map((item) => [item.row.id, item.level]),
      );
      const saved = this.saved();
      const pending = [...saved].filter(
        ([id, { level, before }]) =>
          levels.get(id) === before && before !== level,
      );
      if (pending.length < saved.size) this.saved.set(new Map(pending));
    });
  }

  dirty(): boolean {
    return this.changes().size > 0 || this.customText().size > 0;
  }

  discard(): void {
    this.changes.set(new Map());
    this.customText.set(new Map());
    this.error.set(null);
  }

  protected optionsFor(item: PermissionRowView): TrnSelectOption<Choice>[] {
    const cap = this.cap();
    const tr = this.translate();
    const options = STANDARD.map(
      ({ value, labelKey }): TrnSelectOption<Choice> => ({
        value,
        label: tr(labelKey),
        ...(typeof value === 'number' && cap !== null && value > cap
          ? { disabled: true }
          : {}),
      }),
    );
    const level = this.changes().get(item.row.id) ?? this.baseline(item);
    if (level === 'mixed') {
      return [
        {
          value: 'mixed',
          label: tr('roomSettings.permissions.mixed'),
          disabled: true,
        },
        ...options,
      ];
    }
    if (
      typeof level === 'number' &&
      this.choiceOf(item) === 'custom' &&
      this.customText().get(item.row.id) === undefined
    ) {
      return options.map((o) =>
        o.value === 'custom'
          ? {
              ...o,
              label: tr('roomSettings.permissions.customLevelValue', {
                level,
              }),
            }
          : o,
      );
    }
    return options;
  }

  /** Why a row's controls are locked: a permission outlasts a save, so it comes first. */
  protected lockReasonFor(item: PermissionRowView): string | null {
    if (!item.editable) {
      const reasonKey = item.reasonKey ?? this.view().reasonKey;
      return reasonKey ? this.translate()(reasonKey) : null;
    }
    return this.saving()
      ? this.translate()('roomSettings.permissions.waitForSave')
      : null;
  }

  protected choiceOf(item: PermissionRowView): Choice {
    const id = item.row.id;
    if (this.customText().has(id)) return 'custom';
    const level = this.changes().get(id) ?? this.baseline(item);
    if (level === 'mixed') return 'mixed';
    return level === 0 || level === 50 || level === 100 ? level : 'custom';
  }

  protected choose(item: PermissionRowView, choice: Choice | null): void {
    if (choice === null || choice === 'mixed') return;
    const id = item.row.id;
    this.error.set(null);
    if (choice === 'custom') {
      const level = this.changes().get(id) ?? this.baseline(item);
      this.customText.update((m) =>
        new Map(m).set(id, typeof level === 'number' ? String(level) : ''),
      );
      return;
    }
    this.customText.update((m) => without(m, id));
    this.setChange(item, choice);
  }

  protected typeCustom(item: PermissionRowView, text: string): void {
    const id = item.row.id;
    this.error.set(null);
    this.customText.update((m) => new Map(m).set(id, text));
    const level = this.parse(text);
    if (level === null) {
      this.changes.update((m) => without(m, id));
    } else {
      this.setChange(item, level);
    }
  }

  protected save(): void {
    if (!this.canSave()) return;
    const view = this.view();
    const changes = this.changes();
    const before = new Map(view.rows.map((item) => [item.row.id, item.level]));
    const next = changes.get('users-default');
    const locksOut =
      view.powerFromDefault &&
      next !== undefined &&
      next < view.permissionsLevel;
    this.saving.set(true);
    this.error.set(null);
    (locksOut
      ? this.alerts.confirm$({
          cancelText: this.translate()('roomSettings.permissions.cancel'),
          header: this.translate()('roomSettings.permissions.lockOutHeader'),
          message: this.translate()('roomSettings.permissions.lockOutMessage'),
          confirmText: this.translate()('roomSettings.permissions.saveAnyway'),
        })
      : of(true)
    )
      .pipe(
        switchMap((go) =>
          go
            ? this.service.save(
                { accountId: this.accountId(), roomId: this.roomId() },
                this.kind(),
                changes,
              )
            : of(null),
        ),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (done) => {
          this.saving.set(false);
          if (done === null) return;
          this.saved.update((m) => {
            const next = new Map(m);
            for (const [id, level] of changes) {
              next.set(id, { level, before: before.get(id) ?? level });
            }
            return next;
          });
          this.discard();
        },
        error: (err: unknown) => {
          this.saving.set(false);
          this.error.set(
            settingsActionFailure(
              err,
              this.translate(),
              this.translate()('roomSettings.permissions.saveFailed'),
            ),
          );
        },
      });
  }

  private setChange(item: PermissionRowView, level: number): void {
    this.changes.update((m) =>
      level === this.baseline(item)
        ? without(m, item.row.id)
        : new Map(m).set(item.row.id, level),
    );
  }

  private baseline(item: PermissionRowView): PermissionRowView['level'] {
    return this.saved().get(item.row.id)?.level ?? item.level;
  }

  private parse(text: string): number | null {
    if (!/^-?\d+$/.test(text.trim())) return null;
    const n = Number(text);
    const cap = this.cap() ?? MAX_POWER_LEVEL;
    return Number.isSafeInteger(n) && n <= cap && n >= -MAX_POWER_LEVEL
      ? n
      : null;
  }
}

function without<V>(map: ReadonlyMap<string, V>, id: string): Map<string, V> {
  const next = new Map(map);
  next.delete(id);
  return next;
}
