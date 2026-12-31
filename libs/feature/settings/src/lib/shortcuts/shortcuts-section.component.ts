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
import { TrnButton } from '@trinity/components/controls';
import { AppLockService } from '@trinity/data-access/app-lock';
import {
  KeyboardShortcutsService,
  chordFromEvent,
  formatChord,
  hasModifier,
  isBrowserReserved,
  type ShortcutView,
} from '@trinity/platform-native';
import { filter } from 'rxjs';
import {
  TrnAlertService,
  TrnSettingsGroupComponent,
  TrnSettingsRowComponent,
  TrnToastService,
} from '@trinity/components/overlay';
import { settingsTranslator } from '../shared/settings-translator';

/** A shortcut row plus the presentational bits the template needs. */
interface ShortcutRow extends ShortcutView {
  description: string;
  /** Key-cap labels for the current binding, or [] when unset/fixed. */
  caps: string[];
  /** The line under the description, if any. */
  hint: string | undefined;
}

/** One `category` heading and the shortcuts filed under it. */
interface ShortcutGroup {
  category: ShortcutRow['category'];
  rows: ShortcutRow[];
}

/**
 * Keyboard-shortcuts settings: lists every shortcut with its binding (the discoverability
 * surface), lets the user rebind one by capturing a chord, and resets — per row or all at
 * once. Bindings live in {@link KeyboardShortcutsService}; this is the view over it.
 */
@Component({
  selector: 'trn-shortcuts-section',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './shortcuts-section.component.html',
  providers: [provideTranslocoScope('settings')],
  imports: [
    TranslocoDirective,
    TrnSettingsRowComponent,
    TrnSettingsGroupComponent,
    TrnButton,
  ],
  host: {
    class: 'block',
    // Active only while capturing (guarded inside the handler), so it never intercepts
    // ordinary keys. `window` so a chord is caught wherever focus sits in the section.
    '(window:keydown)': 'onCapture($event)',
  },
})
export class ShortcutsSectionComponent {
  private readonly shortcuts = inject(KeyboardShortcutsService);
  private readonly alert = inject(TrnAlertService);
  private readonly toast = inject(TrnToastService);
  private readonly appLock = inject(AppLockService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly translate = settingsTranslator();
  /** Ends this section's hold on every shortcut; set only while a row captures. */
  private releaseCapture: (() => void) | null = null;

  /** The shortcut currently in capture (edit) mode, or null. */
  readonly capturingId = signal<string | null>(null);

  /**
   * Lock Trinity Chat is named after the running app ("Lock Trinity Chat Next" in the
   * prerelease).
   */
  readonly rows = computed<ShortcutRow[]>(() => {
    const lockOn = this.appLock.enabled();
    const text = this.translate();
    return this.shortcuts.list().map((view) => {
      const lockNow = view.id === 'lock.now';
      return {
        ...view,
        description: text(view.descriptionKey, {
          appName: this.appLock.appName,
        }),
        caps: view.chord ? formatChord(view.chord) : [],
        hint:
          lockNow && !lockOn
            ? text('settings.shortcuts.hint.lockOff')
            : view.desktopOnly
              ? text('settings.shortcuts.hint.desktopOnly')
              : view.desktopAlias
                ? text('settings.shortcuts.hint.desktopAlias')
                : undefined,
      };
    });
  });

  /**
   * The rows grouped under their category heading, in catalogue order (the order `SHORTCUTS`
   * documents itself as rendering in): a group appears where its first shortcut does.
   */
  readonly groups = computed<ShortcutGroup[]>(() => {
    // Lock Trinity Chat is listed only where App lock can be on (not on the web).
    const lockOffered = this.appLock.enabled() || this.appLock.offered();
    const byCategory = new Map<ShortcutRow['category'], ShortcutRow[]>();
    for (const row of this.rows()) {
      if (row.id === 'lock.now' && !lockOffered) {
        continue;
      }
      const rows = byCategory.get(row.category);
      if (rows) {
        rows.push(row);
      } else {
        byCategory.set(row.category, [row]);
      }
    }
    return [...byCategory].map(([category, rows]) => ({ category, rows }));
  });

  /**
   * Whether any listed shortcut carries a custom binding (enables "Reset all"). A hidden
   * Lock Trinity Chat binding (imported where App lock can't be on) doesn't count by itself.
   */
  readonly hasCustomBindings = computed(() =>
    this.groups().some((group) => group.rows.some((row) => !row.isDefault)),
  );

  constructor() {
    // Closing Settings mid-capture must not leave every shortcut held.
    this.destroyRef.onDestroy(() => this.setCapturing(null));
  }

  /** Enter capture mode for a rebindable shortcut. */
  edit(row: ShortcutRow): void {
    if (row.rebindable) {
      this.setCapturing(row.id);
    }
  }

  /** Leave capture mode without changing anything. */
  cancelCapture(): void {
    this.setCapturing(null);
  }

  /** Restore one shortcut's default binding. */
  reset(id: string): void {
    this.shortcuts.reset(id);
  }

  /** Restore every shortcut to its default, after a confirm. */
  resetAll(): void {
    this.alert
      .confirm$({
        header: this.translate()('settings.shortcuts.confirmReset.header'),
        message: this.translate()('settings.shortcuts.confirmReset.message'),
        confirmText: this.translate()(
          'settings.shortcuts.confirmReset.confirm',
        ),
        cancelText: this.translate()('settings.shortcuts.confirmReset.cancel'),
      })
      .pipe(filter(Boolean), takeUntilDestroyed(this.destroyRef))
      .subscribe(() => this.shortcuts.resetAll());
  }

  /** Capture the next chord while a row is in edit mode and apply it. */
  onCapture(event: Event): void {
    const id = this.capturingId();
    // Locked: keys typed at the lock screen never change a binding behind the cover. The
    // row keeps waiting for a chord once the person unlocks.
    if (!id || this.appLock.locked()) {
      return;
    }
    const e = event as KeyboardEvent;
    if (e.key === 'Escape') {
      e.preventDefault();
      this.cancelCapture();
      return;
    }
    const chord = chordFromEvent(e);
    if (!chord) {
      return; // a lone modifier — keep waiting for the full chord
    }
    e.preventDefault();
    if (!hasModifier(chord)) {
      this.toast.show(this.translate()('settings.shortcuts.needsModifier'), {
        variant: 'danger',
      });
      return;
    }
    const result = this.shortcuts.rebind(id, chord);
    if (!result.ok) {
      // Keep capturing: the chord was refused, so the row is still waiting for a usable one.
      const holder = this.rows().find(
        (row) => row.id === result.conflict,
      )?.description;
      this.toast.show(
        this.translate()('settings.shortcuts.taken', { holder }),
        { variant: 'danger' },
      );
      return;
    }
    this.setCapturing(null);
    this.announce(chord, result.displaced);
  }

  /** Enter or leave capture mode; while capturing, no shortcut fires anywhere. */
  private setCapturing(id: string | null): void {
    this.capturingId.set(id);
    if (id === null) {
      this.releaseCapture?.();
      this.releaseCapture = null;
    } else {
      this.releaseCapture ??= this.shortcuts.holdForCapture();
    }
  }

  private announce(
    chord: ReturnType<typeof chordFromEvent>,
    displaced: string | null,
  ): void {
    const text = this.translate();
    const reserved = !!chord && isBrowserReserved(chord);
    if (displaced) {
      const name = this.rows().find((row) => row.id === displaced)?.description;
      this.toast.show(
        text(
          reserved
            ? 'settings.shortcuts.removedDesktopOnlyChord'
            : 'settings.shortcuts.removed',
          { name },
        ),
      );
    } else if (reserved) {
      this.toast.show(text('settings.shortcuts.desktopOnlyChord'));
    }
  }
}
