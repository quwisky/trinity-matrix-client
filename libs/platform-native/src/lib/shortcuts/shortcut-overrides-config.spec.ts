import { TestBed } from '@angular/core/testing';
import { Preferences } from '@capacitor/preferences';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConfigEntry } from '../config-entry';
import { KeyboardShortcutsService } from './keyboard-shortcuts.service';
import {
  shortcutOverridesEntry,
  validateShortcutOverrides,
} from './shortcut-overrides-config';

vi.mock('@capacitor/preferences', () => ({
  Preferences: { get: vi.fn(), set: vi.fn(), remove: vi.fn() },
}));

const CTRL_J = { accel: true, alt: false, shift: false, key: 'j' };

function setup(): { entry: ConfigEntry; shortcuts: KeyboardShortcutsService } {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({ providers: [KeyboardShortcutsService] });
  const shortcuts = TestBed.inject(KeyboardShortcutsService);
  return { entry: shortcutOverridesEntry(shortcuts), shortcuts };
}

describe('validateShortcutOverrides', () => {
  it('accepts a set of well-formed bindings, and an explicitly unset one', () => {
    const outcome = validateShortcutOverrides({
      'switcher.open': CTRL_J,
      'format.bold': null,
    });

    expect(outcome).toEqual({
      ok: true,
      value: { 'switcher.open': CTRL_J, 'format.bold': null },
    });
  });

  it('refuses a malformed chord rather than persisting one resolve would choke on', () => {
    const outcome = validateShortcutOverrides({
      'switcher.open': { accel: 'yes', key: 42 },
    });

    expect(outcome.ok).toBe(false);
    expect(outcome).toMatchObject({
      problem: expect.stringContaining(
        "the binding for 'switcher.open' is not a keyboard chord",
      ),
      messageKey: 'settings.advanced.issue.notAChord',
      messageParams: { id: 'switcher.open' },
    });
  });

  it('refuses a chord with no modifier, which would fire while you type', () => {
    const outcome = validateShortcutOverrides({
      'switcher.open': { accel: false, alt: false, shift: false, key: 'k' },
    });

    expect(outcome.ok).toBe(false);
    expect(outcome.ok === false && outcome.problem).toContain(
      'would fire while you type',
    );
  });

  it('applies a document with a Shift-only binding, leaving that shortcut unset', () => {
    const outcome = validateShortcutOverrides({
      'switcher.open': CTRL_J,
      'format.bold': { accel: false, alt: false, shift: true, key: 'B' },
    });

    expect(outcome).toEqual({
      ok: true,
      value: { 'switcher.open': CTRL_J, 'format.bold': null },
      warnings: [
        {
          message:
            'the binding for format.bold has no Ctrl/Cmd or Alt, so it will be left without a shortcut',
          messageKey: 'settings.advanced.issue.shiftOnlyShortcuts',
          messageParams: { ids: 'format.bold', count: 1 },
        },
      ],
    });
  });

  it.each([
    ['another binding in it', { 'room.search': CTRL_J, 'format.bold': CTRL_J }],
    ['a default', { 'format.bold': { ...CTRL_J, key: 'K' } }],
  ])(
    'names a shortcut that never fires because %s has the same keys',
    (_, document) => {
      expect(validateShortcutOverrides(document)).toEqual({
        ok: true,
        value: document,
        warnings: [
          {
            message:
              'format.bold has the same keys as another shortcut, so it will not work',
            messageKey: 'settings.advanced.issue.shadowedShortcuts',
            messageParams: { ids: 'format.bold', count: 1 },
          },
        ],
      });
    },
  );

  it('names hop forward when a format takes its keys', () => {
    const document = { 'format.bold': { ...CTRL_J, shift: true, key: '"' } };

    expect(validateShortcutOverrides(document)).toMatchObject({
      ok: true,
      value: document,
      warnings: [
        {
          messageKey: 'settings.advanced.issue.shadowedShortcuts',
          messageParams: { ids: 'room.hop.forward', count: 1 },
        },
      ],
    });
  });

  it.each([
    ['a room number', { ...CTRL_J, key: '3' }],
    ['a room number with Shift', { ...CTRL_J, shift: true, key: '3' }],
    ['hop back', { ...CTRL_J, key: 'Tab' }],
  ])(
    'names a shortcut that replaces the fixed desktop keys of %s',
    (_, binding) => {
      const outcome = validateShortcutOverrides({ 'format.bold': binding });

      expect(outcome).toMatchObject({
        ok: true,
        value: { 'format.bold': binding },
      });
      expect(outcome.ok && outcome.warnings).toContainEqual({
        message:
          'format.bold uses fixed keys of the desktop app, so it will replace what they do there',
        messageKey: 'settings.advanced.issue.replacedDesktopKeys',
        messageParams: { ids: 'format.bold', count: 1 },
      });
    },
  );

  it('does not warn when a shortcut is put on its own fixed desktop keys', () => {
    const outcome = validateShortcutOverrides({
      'room.hop.back': { ...CTRL_J, key: 'Tab' },
    });

    expect(JSON.stringify(outcome)).not.toContain('replacedDesktopKeys');
  });

  it('refuses anything that is not a set of bindings at all', () => {
    expect(validateShortcutOverrides([]).ok).toBe(false);
    expect(validateShortcutOverrides('switcher.open').ok).toBe(false);
  });

  it('warns about a shortcut this build does not have, and drops it', () => {
    const outcome = validateShortcutOverrides({
      'switcher.open': CTRL_J,
      'time.travel': CTRL_J,
    });

    expect(outcome).toEqual({
      ok: true,
      value: { 'switcher.open': CTRL_J },
      warnings: [
        {
          message:
            'time.travel is not a shortcut this version of Trinity Chat has, so it will not be applied',
          messageKey: 'settings.advanced.issue.unknownShortcuts',
          messageParams: { ids: 'time.travel', count: 1 },
        },
      ],
    });
  });

  it('names several shortcuts this build does not have in one warning', () => {
    expect(
      validateShortcutOverrides({
        'time.travel': CTRL_J,
        'coffee.make': CTRL_J,
      }),
    ).toMatchObject({
      warnings: [
        {
          message:
            'time.travel, coffee.make are not shortcuts this version of Trinity Chat has, so they will not be applied',
        },
      ],
    });
  });

  it('warns about a shortcut that cannot be rebound, and drops it', () => {
    const outcome = validateShortcutOverrides({ 'room.jump': CTRL_J });

    expect(outcome.ok).toBe(true);
    expect(outcome.ok === true && outcome.warnings?.[0]?.message).toContain(
      'room.jump cannot be rebound',
    );
    expect(outcome.ok === true && outcome.value).toEqual({});
  });

  it('names a desktop-only binding on the web, and keeps it anyway', () => {
    // A document written in the desktop shell, applied in a browser: warn and proceed —
    // Ctrl+T never reaches the page here, but it still works where the document came from.
    const outcome = validateShortcutOverrides({
      'switcher.open': { accel: true, alt: false, shift: false, key: 't' },
    });

    expect(outcome.ok).toBe(true);
    expect(outcome.ok === true && outcome.warnings?.[0]?.message).toContain(
      'only work in the desktop app',
    );
    expect(outcome.ok === true && outcome.value).toEqual({
      'switcher.open': { accel: true, alt: false, shift: false, key: 't' },
    });
  });

  it('keeps only the four chord fields, so nothing extra rides into storage', () => {
    const outcome = validateShortcutOverrides({
      'switcher.open': { ...CTRL_J, label: 'mine' },
    });

    expect(outcome.ok === true && outcome.value).toEqual({
      'switcher.open': CTRL_J,
    });
  });
});

describe('the shortcut overrides entry', () => {
  beforeEach(() => {
    vi.mocked(Preferences.get).mockReset().mockResolvedValue({ value: null });
    vi.mocked(Preferences.set).mockReset().mockResolvedValue(undefined);
  });

  it('exports only what the user rebound', () => {
    const { entry, shortcuts } = setup();
    expect(entry.read()).toEqual({});

    shortcuts.rebind('switcher.open', CTRL_J);

    expect(entry.read()).toEqual({ 'switcher.open': CTRL_J });
  });

  it('applies a document to the running service', () => {
    const { entry, shortcuts } = setup();

    entry.write({ 'format.bold': CTRL_J });

    expect(shortcuts.binding('format.bold')).toEqual(CTRL_J);
    expect(
      shortcuts.resolve({
        key: 'j',
        code: 'KeyJ',
        ctrlKey: true,
        metaKey: false,
        altKey: false,
        shiftKey: false,
      } as KeyboardEvent),
    ).toEqual({ id: 'format.bold' });
  });

  it('carries a Lock Trinity Chat binding out and back, and leaves it out while unassigned', () => {
    const lock = { accel: true, alt: false, shift: true, key: 'l' };
    const first = setup();
    expect(first.entry.read()).toEqual({});
    first.shortcuts.rebind('lock.now', lock);
    const exported = first.entry.read();
    expect(exported).toEqual({ 'lock.now': lock });
    expect(validateShortcutOverrides(exported)).toEqual({
      ok: true,
      value: exported,
    });

    const second = setup();
    second.entry.write(exported);

    expect(second.shortcuts.binding('lock.now')).toEqual(lock);
  });

  it('puts a shortcut the document does not mention back to its default', () => {
    const { entry, shortcuts } = setup();
    shortcuts.rebind('switcher.open', CTRL_J);

    entry.write({});

    expect(shortcuts.list().every((shortcut) => shortcut.isDefault)).toBe(true);
  });
});
