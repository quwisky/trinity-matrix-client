/**
 * A keyboard chord: a key plus its modifiers. `accel` is the primary accelerator (Ctrl on
 * Windows/Linux, Cmd on macOS), matched against either so one binding works everywhere.
 */
export interface Chord {
  /** Ctrl or Cmd (matched against either). */
  accel: boolean;
  alt: boolean;
  shift: boolean;
  /**
   * The non-modifier key, as `KeyboardEvent.key`, except digits, which use the layout-stable
   * position (`'1'`…`'9'` from `event.code`). Compared case-insensitively.
   */
  key: string;
}

/** Modifier keys, which never form a chord on their own. */
const MODIFIER_KEYS = new Set([
  'Control',
  'Meta',
  'Alt',
  'Shift',
  'AltGraph',
  'CapsLock',
]);

/** Build a chord from a keydown, or null for a lone modifier press (nothing to bind to). */
export function chordFromEvent(event: KeyboardEvent): Chord | null {
  if (MODIFIER_KEYS.has(event.key)) {
    return null;
  }
  return {
    accel: event.ctrlKey || event.metaKey,
    alt: event.altKey,
    shift: event.shiftKey,
    key: keyOf(event),
  };
}

/** The chord's comparison key: a digit's layout-stable value, else `event.key`. */
function keyOf(event: KeyboardEvent): string {
  const digit = /^Digit([0-9])$/.exec(event.code);
  return digit ? digit[1] : event.key;
}

/** Whether a keydown matches a chord (accel = Ctrl or Cmd; all modifiers and the key agree). */
export function matchesEvent(chord: Chord, event: KeyboardEvent): boolean {
  return (
    sameModifiers(chord, event) &&
    chord.key.toLowerCase() === keyOf(event).toLowerCase()
  );
}

/** What the key at the US apostrophe types where Ctrl/Cmd with it is another shortcut. */
const LETTER_OR_HYPHEN = /^[a-zİı_-]$/i;

/**
 * Whether a keydown is an apostrophe chord pressed at that key's US position, or on the key
 * that types `"` elsewhere. Shift changes the character the key reports, and other layouts
 * print another one there.
 */
export function matchesQuotePosition(
  chord: Chord,
  event: KeyboardEvent,
): boolean {
  if (chord.key !== "'" || !sameModifiers(chord, event)) {
    return false;
  }
  return event.code === 'Quote'
    ? !LETTER_OR_HYPHEN.test(event.key)
    : chord.shift && event.key === '"' && !event.code.startsWith('Digit');
}

function sameModifiers(chord: Chord, event: KeyboardEvent): boolean {
  return (
    chord.accel === (event.ctrlKey || event.metaKey) &&
    chord.alt === event.altKey &&
    chord.shift === event.shiftKey
  );
}

/**
 * Whether an untrusted value (stored override, imported settings document) is a chord. An
 * empty key can match no event, so it is a corrupt record, not a binding.
 */
export function isChord(value: unknown): value is Chord {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  return (
    'accel' in value &&
    typeof value.accel === 'boolean' &&
    'alt' in value &&
    typeof value.alt === 'boolean' &&
    'shift' in value &&
    typeof value.shift === 'boolean' &&
    'key' in value &&
    typeof value.key === 'string' &&
    value.key.length > 0
  );
}

/** Whether two chords are the same binding. */
export function sameChord(a: Chord, b: Chord): boolean {
  return (
    a.accel === b.accel &&
    a.alt === b.alt &&
    a.shift === b.shift &&
    a.key.toLowerCase() === b.key.toLowerCase()
  );
}

/**
 * The chord with a shifted apostrophe named by its key: Shift+' is captured as `"` on a US
 * keyboard and as `@` on a UK one.
 */
export function withQuoteKey(chord: Chord): Chord {
  return chord.shift && /^["@]$/.test(chord.key)
    ? { ...chord, key: "'" }
    : chord;
}

/** Whether a chord carries any modifier — a rebind must, or it would fire while typing. */
export function hasModifier(chord: Chord): boolean {
  return chord.accel || chord.alt || chord.shift;
}

/** Human labels for a key, for readable key-caps and the chord format. */
const KEY_LABELS: Record<string, string> = {
  arrowup: '↑',
  arrowdown: '↓',
  arrowleft: '←',
  arrowright: '→',
  ' ': 'Space',
  escape: 'Esc',
  tab: 'Tab',
  enter: 'Enter',
};

/** Render a chord as ordered key-cap labels, e.g. `['Ctrl/Cmd', 'Shift', "'"]`. */
export function formatChord(chord: Chord): string[] {
  const caps: string[] = [];
  if (chord.accel) {
    caps.push('Ctrl/Cmd');
  }
  if (chord.alt) {
    caps.push('Alt');
  }
  if (chord.shift) {
    caps.push('Shift');
  }
  const key = chord.key.toLowerCase();
  caps.push(
    KEY_LABELS[key] ??
      (chord.key.length === 1 ? chord.key.toUpperCase() : chord.key),
  );
  return caps;
}

/**
 * Whether the browser reserves this chord for itself (tab switching, new tab/window, address
 * bar), so it can only work in the desktop shell. Deliberately a small, high-confidence set.
 */
export function isBrowserReserved(chord: Chord): boolean {
  if (!chord.accel || chord.alt) {
    return false;
  }
  const key = chord.key.toLowerCase();
  if (key === 'tab' || /^[1-9]$/.test(key)) {
    return true;
  }
  // Ctrl/Cmd + these open or close a tab/window/location and never reach the page.
  const window = ['w', 't', 'n', 'l'];
  if (!chord.shift) {
    return window.includes(key);
  }
  // Shift does not free them: Ctrl+Shift+T reopens a tab, Ctrl+Shift+N opens incognito and
  // Ctrl+Shift+W closes the window. `l` is the exception: Ctrl+Shift+L is claimed by neither
  // browser.
  //
  // Ctrl/Cmd+Shift+ the devtools keys open developer tools in Firefox (and most in Chrome),
  // which consumes them before the page sees them.
  const devtools = ['i', 'j', 'k', 'c', 'e', 'm'];
  return [...window.filter((k) => k !== 'l'), ...devtools].includes(key);
}

const ACCELERATOR_KEYS: Readonly<Record<string, string>> = {
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  ' ': 'Space',
  Escape: 'Esc',
  Enter: 'Enter',
  Tab: 'Tab',
};

/**
 * The chord in Electron accelerator syntax, for display in the desktop menu; null for a
 * key Electron cannot name (the menu then shows no shortcut, and the key still works).
 */
export function chordToAccelerator(chord: Chord | null): string | null {
  if (!chord) return null;
  const key = /^[a-z]$/i.test(chord.key)
    ? chord.key.toUpperCase()
    : /^([0-9]|F([1-9]|1[0-9]|2[0-4]))$/.test(chord.key)
      ? chord.key
      : ACCELERATOR_KEYS[chord.key];
  if (!key) return null;
  return [
    ...(chord.accel ? ['CommandOrControl'] : []),
    ...(chord.alt ? ['Alt'] : []),
    ...(chord.shift ? ['Shift'] : []),
    key,
  ].join('+');
}
