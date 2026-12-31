import { Injectable, computed, signal } from '@angular/core';
import { Preferences } from '@capacitor/preferences';
import {
  preferenceInitializationDefaulted,
  preferenceInitializationReady,
  type PreferenceInitializationOutcome,
} from '../preference-initialization';
import { getTrinityDesktopBridge } from '../trinity-desktop-bridge';
import {
  hasModifier,
  isChord,
  matchesEvent,
  matchesQuotePosition,
  sameChord,
  withQuoteKey,
  type Chord,
} from './chord';

const OVERRIDES_KEY = 'trinity.shortcuts.overrides';

/** A configurable keyboard shortcut. */
export interface ShortcutDef {
  /** Stable id, also the persistence key for an override. */
  id: string;
  /** Grouping heading in the settings list; `settings.shortcuts.category.*` names it. */
  category: 'navigation' | 'general' | 'formatting';
  /** The `settings` key of the one-line description shown in the list. */
  descriptionKey: `settings.shortcuts.${string}`;
  /** The out-of-the-box binding; null for a shortcut that ships unassigned. */
  defaultChord: Chord | null;
  /** Whether the user may rebind it (false for the fixed digit family). */
  rebindable: boolean;
  /** Whether the default chord is browser-reserved (only works in the desktop shell). */
  desktopOnly?: boolean;
  /** A fixed extra chord matched on desktop only (e.g. Ctrl+Tab beside Ctrl+'). */
  desktopAlias?: Chord;
  /** `'digit'`: matches accel + 1…9 (desktop only), carrying the digit to the handler. */
  family?: 'digit';
}

/**
 * The outcome of a rebind: either it took (naming whichever rebindable shortcut lost the
 * chord), or a fixed shortcut already claims it and nothing changed.
 */
export type RebindResult =
  { ok: true; displaced: string | null } | { ok: false; conflict: string };

/** A shortcut resolved from a keydown: its id, plus the digit for the numbered-jump family. */
export interface ShortcutHit {
  id: string;
  digit?: number;
}

/** A shortcut row for the settings list: the definition plus its live binding state. */
export interface ShortcutView extends ShortcutDef {
  /** The effective binding, or null when unset (stolen away or shipped so) or a fixed family. */
  chord: Chord | null;
  isDefault: boolean;
  isUnset: boolean;
}

const A = (over: Partial<Chord>): Chord => ({
  accel: false,
  alt: false,
  shift: false,
  key: '',
  ...over,
});

/**
 * The shortcut catalog: every configurable shortcut, in the order the settings list renders.
 * Mirrors the shortcuts wired in {@link RoomsPage}.
 */
export const SHORTCUTS: readonly ShortcutDef[] = [
  {
    id: 'switcher.open',
    category: 'navigation',
    descriptionKey: 'settings.shortcuts.action.switcherOpen',
    defaultChord: A({ accel: true, key: 'k' }),
    rebindable: true,
  },
  {
    id: 'room.search',
    category: 'navigation',
    descriptionKey: 'settings.shortcuts.action.roomSearch',
    defaultChord: A({ accel: true, key: 'f' }),
    rebindable: true,
  },
  {
    id: 'room.hop.back',
    category: 'navigation',
    descriptionKey: 'settings.shortcuts.action.roomHopBack',
    defaultChord: A({ accel: true, key: "'" }),
    desktopAlias: A({ accel: true, key: 'Tab' }),
    rebindable: true,
  },
  {
    id: 'room.hop.forward',
    category: 'navigation',
    descriptionKey: 'settings.shortcuts.action.roomHopForward',
    defaultChord: A({ accel: true, shift: true, key: "'" }),
    desktopAlias: A({ accel: true, shift: true, key: 'Tab' }),
    rebindable: true,
  },
  {
    id: 'room.walk.down',
    category: 'navigation',
    descriptionKey: 'settings.shortcuts.action.roomWalkDown',
    defaultChord: A({ alt: true, key: 'ArrowDown' }),
    rebindable: true,
  },
  {
    id: 'room.walk.up',
    category: 'navigation',
    descriptionKey: 'settings.shortcuts.action.roomWalkUp',
    defaultChord: A({ alt: true, key: 'ArrowUp' }),
    rebindable: true,
  },
  {
    id: 'room.walk.unread.down',
    category: 'navigation',
    descriptionKey: 'settings.shortcuts.action.roomWalkUnreadDown',
    defaultChord: A({ alt: true, shift: true, key: 'ArrowDown' }),
    rebindable: true,
  },
  {
    id: 'room.walk.unread.up',
    category: 'navigation',
    descriptionKey: 'settings.shortcuts.action.roomWalkUnreadUp',
    defaultChord: A({ alt: true, shift: true, key: 'ArrowUp' }),
    rebindable: true,
  },
  {
    id: 'room.jump',
    category: 'navigation',
    descriptionKey: 'settings.shortcuts.action.roomJump',
    defaultChord: A({ accel: true, key: '1' }), // representative; the family matches 1…9
    rebindable: false,
    desktopOnly: true,
    family: 'digit',
  },
  // The Rooms shell checks it before its open-dialog guard, so it works over Settings too.
  // Ships unassigned so no habit locks the app by surprise; acts only while App lock is on
  // and unlocked.
  {
    id: 'lock.now',
    category: 'general',
    descriptionKey: 'settings.shortcuts.lock',
    defaultChord: null,
    rebindable: true,
  },
  // Formatting: the composer resolves these itself and stops the event before the page-level
  // handler. Active only while the composer has focus; elsewhere they fall through to the browser.
  {
    id: 'format.bold',
    category: 'formatting',
    descriptionKey: 'settings.shortcuts.action.formatBold',
    defaultChord: A({ accel: true, key: 'b' }),
    rebindable: true,
  },
  {
    id: 'format.italic',
    category: 'formatting',
    descriptionKey: 'settings.shortcuts.action.formatItalic',
    defaultChord: A({ accel: true, key: 'i' }),
    rebindable: true,
  },
  {
    id: 'format.strike',
    category: 'formatting',
    descriptionKey: 'settings.shortcuts.action.formatStrike',
    defaultChord: A({ accel: true, shift: true, key: 'x' }),
    rebindable: true,
  },
  {
    id: 'format.code',
    category: 'formatting',
    descriptionKey: 'settings.shortcuts.action.formatCode',
    defaultChord: A({ accel: true, key: '`' }),
    rebindable: true,
  },
  {
    // Not Accel+K: that is the quick switcher and `resolve` is first-hit-wins. Not
    // Accel+Shift+K either: it is Firefox's Web Console, which the browser eats before the
    // page sees it. Accel+Shift+U is not reserved anywhere we know of.
    id: 'format.link',
    category: 'formatting',
    descriptionKey: 'settings.shortcuts.action.formatLink',
    defaultChord: A({ accel: true, shift: true, key: 'u' }),
    rebindable: true,
  },
];

/**
 * Registry of keyboard shortcuts and the user's per-device custom bindings; `resolve` turns
 * a keydown into a shortcut id.
 *
 * A shortcut can be unset: rebinding onto a taken chord steals it, leaving the previous
 * holder with an explicit `null` override. One can also ship unset (`defaultChord: null`).
 */
@Injectable({ providedIn: 'root' })
export class KeyboardShortcutsService {
  private readonly isDesktop = !!getTrinityDesktopBridge()?.isElectron;

  /** id → override chord, or `null` for an explicitly-unset shortcut. */
  private readonly overrides = signal<Record<string, Chord | null>>({});
  /**
   * The captures in progress: while Settings waits for a new chord, a keypress is that
   * chord, not a shortcut. Each capture owns its entry, so one ending never ends another.
   */
  private readonly captures = new Set<symbol>();

  /** The catalog joined with each shortcut's live binding state, for the settings list. */
  readonly list = computed<ShortcutView[]>(() => {
    const overrides = this.overrides();
    return SHORTCUTS.map((def) => {
      const overridden = Object.prototype.hasOwnProperty.call(
        overrides,
        def.id,
      );
      const chord = overridden ? overrides[def.id] : def.defaultChord;
      return {
        ...def,
        chord: def.rebindable ? chord : null,
        isDefault: !overridden,
        // Unset: taken away by a rebind, or shipped without a binding.
        isUnset: def.rebindable && chord === null,
      };
    });
  });

  /** Load persisted overrides. Call once at app startup (before any shortcut fires). */
  async init(): Promise<PreferenceInitializationOutcome> {
    let value: string | null;
    try {
      ({ value } = await Preferences.get({ key: OVERRIDES_KEY }));
    } catch {
      return preferenceInitializationDefaulted('storage-unavailable');
    }
    if (!value) return preferenceInitializationReady;
    try {
      // Checked, not trusted: a malformed stored binding would otherwise reach `resolve` on
      // every keystroke. Anything unrecognised falls back to its default.
      this.overrides.set(acceptedOverrides(JSON.parse(value)));
      return preferenceInitializationReady;
    } catch {
      return preferenceInitializationDefaulted('invalid-stored-value');
    }
  }

  /** The effective binding for a shortcut: its override (which may be `null`), else default. */
  binding(id: string): Chord | null {
    const overrides = this.overrides();
    if (Object.prototype.hasOwnProperty.call(overrides, id)) {
      return overrides[id];
    }
    return SHORTCUTS.find((def) => def.id === id)?.defaultChord ?? null;
  }

  /**
   * Resolve a keydown to the shortcut it triggers, or null. A binding on the character typed
   * comes before one on the key's position, and both before the fixed desktop shortcuts, so a
   * binding someone chose always fires.
   */
  resolve(event: KeyboardEvent): ShortcutHit | null {
    if (this.captures.size > 0) {
      return null;
    }
    return (
      this.boundShortcut(event, matchesEvent) ??
      this.boundShortcut(event, matchesQuotePosition) ??
      (this.isDesktop ? desktopShortcut(event) : null)
    );
  }

  private boundShortcut(
    event: KeyboardEvent,
    matches: (chord: Chord, event: KeyboardEvent) => boolean,
  ): ShortcutHit | null {
    const def = SHORTCUTS.find(({ id, rebindable }) => {
      const chord = rebindable ? this.binding(id) : null;
      return chord !== null && matches(chord, event);
    });
    return def ? { id: def.id } : null;
  }

  /**
   * Hold every shortcut while Settings captures a new chord. The page's handler sees a key
   * before the capture listener (for Lock Trinity Chat, even over Settings), so without this,
   * pressing a chord to bind it would run the shortcut that holds it.
   *
   * Returns the release for this capture alone; calling it again does nothing.
   */
  holdForCapture(): () => void {
    const capture = Symbol('shortcut-capture');
    this.captures.add(capture);
    return () => {
      this.captures.delete(capture);
    };
  }

  /**
   * Rebind `id` to `chord`, stealing it from any *rebindable* shortcut that currently holds
   * it (that one becomes unset). Persists.
   *
   * Refused when a fixed shortcut already claims the chord: it cannot be rebound, so it
   * could not be given another one.
   */
  rebind(id: string, chord: Chord): RebindResult {
    const conflict = SHORTCUTS.find(
      (def) =>
        def.id !== id && !def.rebindable && claimsChord(this, def, chord),
    );
    if (conflict) {
      return { ok: false, conflict: conflict.id };
    }
    const displaced =
      SHORTCUTS.find(
        (def) =>
          def.id !== id && def.rebindable && sameEffective(this, def.id, chord),
      )?.id ?? null;
    this.overrides.update((current) => {
      const next = { ...current, [id]: chord };
      if (displaced) {
        next[displaced] = null;
      }
      return next;
    });
    this.persist();
    return { ok: true, displaced };
  }

  /** Restore a shortcut's default binding (drop its override). Persists. */
  reset(id: string): void {
    this.overrides.update((current) => {
      const next = { ...current };
      delete next[id];
      return next;
    });
    this.persist();
  }

  /** Restore every shortcut to its default. Persists. */
  resetAll(): void {
    this.overrides.set({});
    this.persist();
  }

  /**
   * Replace the whole set of custom bindings and persist it (how an applied settings
   * document seats its shortcuts). A binding the set does not mention returns to its default.
   *
   * Deliberately not routed through {@link rebind}: one at a time, each would steal a chord
   * from the next and leave unset shortcuts the document binds. Filtered through the same
   * acceptance rules as {@link init}.
   */
  setOverrides(overrides: Record<string, Chord | null>): void {
    this.overrides.set(acceptedOverrides(overrides));
    this.persist();
  }

  private persist(): void {
    void Preferences.set({
      key: OVERRIDES_KEY,
      value: JSON.stringify(this.overrides()),
    });
  }
}

/** The fixed shortcuts of the Electron shell: accel + 1…9, and the aliases. */
function desktopShortcut(event: KeyboardEvent): ShortcutHit | null {
  const digit = /^Digit([1-9])$/.exec(event.code);
  if (digit && (event.ctrlKey || event.metaKey) && !event.altKey) {
    const family = SHORTCUTS.find((def) => def.family === 'digit');
    return family ? { id: family.id, digit: Number(digit[1]) } : null;
  }
  const alias = SHORTCUTS.find(
    (def) => def.desktopAlias && matchesEvent(def.desktopAlias, event),
  );
  return alias ? { id: alias.id } : null;
}

/**
 * The bindings out of an untrusted set that this build will honour.
 *
 * Drops unknown shortcuts, non-rebindable ones, non-chord values, and chords with no
 * modifier, which would fire while the user typed. `null` survives: it is an explicitly
 * unset shortcut.
 */
function acceptedOverrides(value: unknown): Record<string, Chord | null> {
  const accepted: Record<string, Chord | null> = {};
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return accepted;
  }
  for (const [id, binding] of Object.entries(value)) {
    const def = SHORTCUTS.find((candidate) => candidate.id === id);
    if (!def?.rebindable) {
      continue;
    }
    if (binding === null) {
      accepted[id] = null;
    } else if (isShiftOnly(binding) && def.category !== 'formatting') {
      accepted[id] = null;
    } else if (isChord(binding) && (hasModifier(binding) || binding.shift)) {
      // Copied field by field so nothing extra rides along into storage.
      accepted[id] = {
        accel: binding.accel,
        alt: binding.alt,
        shift: binding.shift,
        key: binding.key,
      };
    }
  }
  return accepted;
}

/**
 * An earlier version could save one. The composer still runs it for a format; every other
 * shortcut needs Ctrl, Cmd or Alt, so it never fired and is listed as unset.
 */
function isShiftOnly(binding: unknown): boolean {
  return isChord(binding) && binding.shift && !hasModifier(binding);
}

/**
 * Whether a fixed shortcut already uses `chord`: via its binding, its desktop alias, or
 * (digit family) accel + any digit 1…9.
 *
 * The family check mirrors `resolve`'s, which tests only accel and `!alt`, so Ctrl+Shift+3
 * hits it too. Deliberately not gated on `isDesktop`: a binding exported from the web would
 * take the fixed shortcut away in the desktop app.
 */
function claimsChord(
  svc: KeyboardShortcutsService,
  def: ShortcutDef,
  chord: Chord,
): boolean {
  return hasDesktopKeys(def, chord) || sameEffective(svc, def.id, chord);
}

/** Whether binding `id` to `chord` takes the fixed desktop keys of another shortcut. */
export function replacesDesktopKeys(id: string, chord: Chord): boolean {
  return SHORTCUTS.some((def) => def.id !== id && hasDesktopKeys(def, chord));
}

function hasDesktopKeys(def: ShortcutDef, chord: Chord): boolean {
  if (def.family === 'digit') {
    return chord.accel && !chord.alt && /^[1-9]$/.test(chord.key);
  }
  return def.desktopAlias !== undefined && sameChord(def.desktopAlias, chord);
}

/** Whether shortcut `id`'s effective binding equals `chord` (helper for steal detection). */
function sameEffective(
  svc: KeyboardShortcutsService,
  id: string,
  chord: Chord,
): boolean {
  const current = svc.binding(id);
  return (
    current !== null && sameChord(withQuoteKey(current), withQuoteKey(chord))
  );
}
