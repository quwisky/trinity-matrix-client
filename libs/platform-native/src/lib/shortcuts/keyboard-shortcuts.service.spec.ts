import { TestBed } from '@angular/core/testing';
import { Preferences } from '@capacitor/preferences';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from 'vitest';
import { KeyboardShortcutsService } from './keyboard-shortcuts.service';
import { type Chord } from './chord';
import { desktopBridgeFixture } from '@trinity/testing';

vi.mock('@capacitor/preferences', () => ({
  Preferences: { get: vi.fn(), set: vi.fn() },
}));
const get = Preferences.get as unknown as Mock;
const set = Preferences.set as unknown as Mock;

/** A KeyboardEvent-like carrying the fields resolve() reads. */
function keydown(init: Partial<KeyboardEvent>): KeyboardEvent {
  return {
    key: '',
    code: '',
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    ...init,
  } as KeyboardEvent;
}

function chord(over: Partial<Chord>): Chord {
  return { accel: false, alt: false, shift: false, key: '', ...over };
}

function build(): KeyboardShortcutsService {
  // Resettable so a test can build a web instance then a desktop one (the service reads
  // the desktop marker at construction).
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({ providers: [KeyboardShortcutsService] });
  return TestBed.inject(KeyboardShortcutsService);
}

describe('KeyboardShortcutsService', () => {
  beforeEach(() => {
    get.mockReset().mockResolvedValue({ value: null });
    set.mockReset().mockResolvedValue(undefined);
    delete (globalThis as { trinityDesktop?: unknown }).trinityDesktop;
  });
  afterEach(() => {
    delete (globalThis as { trinityDesktop?: unknown }).trinityDesktop;
  });

  it('resolves default bindings, folding Ctrl and Cmd into accel', () => {
    const svc = build();
    expect(svc.resolve(keydown({ key: 'k', metaKey: true }))).toEqual({
      id: 'switcher.open',
    });
    expect(svc.resolve(keydown({ key: 'f', ctrlKey: true }))).toEqual({
      id: 'room.search',
    });
    expect(svc.resolve(keydown({ key: "'", ctrlKey: true }))).toEqual({
      id: 'room.hop.back',
    });
    expect(
      svc.resolve(keydown({ key: 'ArrowDown', altKey: true, shiftKey: true })),
    ).toEqual({ id: 'room.walk.unread.down' });
    expect(svc.resolve(keydown({ key: 'x', ctrlKey: true }))).toBeNull();
  });

  describe('the apostrophe key', () => {
    /** What Ctrl+Shift and the key right of `;` send on each layout. */
    const forward = (key: string) =>
      keydown({ key, code: 'Quote', ctrlKey: true, shiftKey: true });
    const back = (key: string) =>
      keydown({ key, code: 'Quote', ctrlKey: true });

    it.each([
      ['US', "'", '"'],
      ['UK', "'", '@'],
      ['German', 'ä', 'Ä'],
      ['French', 'ù', '%'],
    ])('hops back and forward on a %s keyboard', (_layout, plain, shifted) => {
      const svc = build();
      expect(svc.resolve(back(plain))).toEqual({ id: 'room.hop.back' });
      expect(svc.resolve(forward(shifted))).toEqual({ id: 'room.hop.forward' });
      expect(svc.resolve(keydown({ key: plain, code: 'Quote' }))).toBeNull();
    });

    it.each([
      ['Dvorak', '-', '_'],
      ['Neo', 'y', 'Y'],
      ['BEPO', 'm', 'M'],
      ['Turkish Q', 'i', 'İ'],
      ['Turkish Q without a dot', 'ı', 'I'],
    ])(
      'leaves the key alone on a %s keyboard, where it types a letter or a hyphen',
      (_layout, plain, shifted) => {
        const svc = build();
        expect(svc.resolve(back(plain))?.id).not.toBe('room.hop.back');
        expect(svc.resolve(forward(shifted))).toBeNull();
      },
    );

    it('hops back and forward where dead keys sit on that key', () => {
      const svc = build();
      expect(svc.resolve(back('Dead'))).toEqual({ id: 'room.hop.back' });
      expect(svc.resolve(forward('Dead'))).toEqual({ id: 'room.hop.forward' });
    });

    it('hops back and forward with the key that types the quotes on Dvorak', () => {
      const svc = build();
      const quote = { code: 'KeyQ', ctrlKey: true };
      expect(svc.resolve(keydown({ ...quote, key: "'" }))).toEqual({
        id: 'room.hop.back',
      });
      expect(
        svc.resolve(keydown({ ...quote, key: '"', shiftKey: true })),
      ).toEqual({ id: 'room.hop.forward' });
    });

    it('does not take a digit key that types a double quote', () => {
      expect(
        build().resolve(
          keydown({ key: '"', code: 'Digit2', ctrlKey: true, shiftKey: true }),
        ),
      ).toBeNull();
    });

    it('leaves the key to a shortcut someone saved on it', async () => {
      get.mockResolvedValue({
        value: JSON.stringify({
          'format.bold': chord({ accel: true, shift: true, key: '"' }),
          'format.italic': chord({ accel: true, key: 'ä' }),
        }),
      });
      const svc = build();
      await svc.init();

      expect(svc.resolve(forward('"'))).toEqual({ id: 'format.bold' });
      expect(svc.resolve(back('ä'))).toEqual({ id: 'format.italic' });
    });

    it('takes the chord from hop forward when it is captured for another shortcut', () => {
      const svc = build();
      expect(
        svc.rebind(
          'format.bold',
          chord({ accel: true, shift: true, key: '"' }),
        ),
      ).toEqual({ ok: true, displaced: 'room.hop.forward' });
    });
  });

  it('lets a saved binding win over a fixed desktop shortcut on the same keys', () => {
    (globalThis as { trinityDesktop?: unknown }).trinityDesktop =
      desktopBridgeFixture();
    const svc = build();
    svc.setOverrides({
      'format.bold': chord({ accel: true, key: 'Tab' }),
      'format.italic': chord({ accel: true, key: '3' }),
    });

    expect(svc.resolve(keydown({ key: 'Tab', ctrlKey: true }))).toEqual({
      id: 'format.bold',
    });
    expect(
      svc.resolve(keydown({ key: '3', code: 'Digit3', ctrlKey: true })),
    ).toEqual({ id: 'format.italic' });
  });

  it('gates the digit family and the Tab alias to the desktop shell', () => {
    const web = build();
    expect(
      web.resolve(keydown({ key: '1', code: 'Digit1', ctrlKey: true })),
    ).toBeNull();
    expect(web.resolve(keydown({ key: 'Tab', ctrlKey: true }))).toBeNull();

    (globalThis as { trinityDesktop?: unknown }).trinityDesktop =
      desktopBridgeFixture();
    const desktop = build();
    expect(
      desktop.resolve(keydown({ key: '3', code: 'Digit3', ctrlKey: true })),
    ).toEqual({ id: 'room.jump', digit: 3 });
    // Ctrl+Tab is the desktop alias of hop-back.
    expect(desktop.resolve(keydown({ key: 'Tab', ctrlKey: true }))).toEqual({
      id: 'room.hop.back',
    });
  });

  it('rebinds a shortcut, and resolves the new chord instead of the old', () => {
    const svc = build();
    svc.rebind('room.hop.back', chord({ alt: true, key: 'j' }));

    expect(svc.resolve(keydown({ key: 'j', altKey: true }))).toEqual({
      id: 'room.hop.back',
    });
    expect(svc.resolve(keydown({ key: "'", ctrlKey: true }))).toBeNull();
    expect(set).toHaveBeenCalledWith(
      expect.objectContaining({ key: 'trinity.shortcuts.overrides' }),
    );
  });

  it('steals a chord from whoever held it, leaving them unset', () => {
    const svc = build();
    // Bind the switcher onto the hop's chord — the hop loses its binding.
    const result = svc.rebind(
      'switcher.open',
      chord({ accel: true, key: "'" }),
    );

    expect(result.ok && result.displaced).toBe('room.hop.back');
    expect(svc.resolve(keydown({ key: "'", ctrlKey: true }))).toEqual({
      id: 'switcher.open',
    });
    const hop = svc.list().find((s) => s.id === 'room.hop.back');
    expect(hop?.isUnset).toBe(true);
    expect(hop?.chord).toBeNull();
  });

  describe('lock.now', () => {
    const CTRL_SHIFT_L = keydown({ key: 'l', ctrlKey: true, shiftKey: true });

    it('is listed under General as a rebindable shortcut', () => {
      const row = build()
        .list()
        .find((view) => view.id === 'lock.now');
      expect(row).toMatchObject({
        category: 'general',
        descriptionKey: 'settings.shortcuts.lock',
        defaultChord: null,
        rebindable: true,
      });
    });

    it('ships Lock Trinity Chat unassigned, so no key locks the app until chosen', () => {
      const svc = build();
      const row = svc.list().find((view) => view.id === 'lock.now');
      expect(row).toMatchObject({
        chord: null,
        isDefault: true,
        isUnset: true,
        rebindable: true,
      });
      expect(svc.binding('lock.now')).toBeNull();
      expect(svc.resolve(CTRL_SHIFT_L)).toBeNull();
    });

    it('locks with the chord once bound, and Reset unassigns it again', () => {
      const svc = build();
      expect(
        svc.rebind('lock.now', chord({ accel: true, shift: true, key: 'l' })),
      ).toEqual({ ok: true, displaced: null });
      expect(
        svc.resolve(keydown({ key: 'L', metaKey: true, shiftKey: true })),
      ).toEqual({ id: 'lock.now' });
      expect(svc.list().find((view) => view.id === 'lock.now')).toMatchObject({
        isDefault: false,
        isUnset: false,
      });

      svc.reset('lock.now');

      expect(svc.binding('lock.now')).toBeNull();
      expect(svc.resolve(CTRL_SHIFT_L)).toBeNull();
      expect(svc.list().find((view) => view.id === 'lock.now')).toMatchObject({
        isDefault: true,
        isUnset: true,
      });
    });

    it('takes a chord from another shortcut, and gives one up the same way', () => {
      const svc = build();
      expect(svc.rebind('lock.now', chord({ accel: true, key: 'k' }))).toEqual({
        ok: true,
        displaced: 'switcher.open',
      });
      expect(svc.resolve(keydown({ key: 'k', ctrlKey: true }))).toEqual({
        id: 'lock.now',
      });

      expect(
        svc.rebind('room.search', chord({ accel: true, key: 'k' })),
      ).toEqual({ ok: true, displaced: 'lock.now' });
      expect(svc.binding('lock.now')).toBeNull();
      // Taken away, unlike shipped without one: an override that Reset removes.
      expect(svc.list().find((view) => view.id === 'lock.now')).toMatchObject({
        isDefault: false,
        isUnset: true,
      });
    });

    it('displaces nothing when a chord is bound while it is unassigned', () => {
      const svc = build();
      expect(
        svc.rebind(
          'room.search',
          chord({ accel: true, shift: true, key: 'l' }),
        ),
      ).toEqual({ ok: true, displaced: null });
      expect(svc.list().find((view) => view.id === 'lock.now')?.isDefault).toBe(
        true,
      );
    });

    it('reloads a stored binding on init', async () => {
      get.mockResolvedValue({
        value: JSON.stringify({
          'lock.now': { accel: true, alt: false, shift: true, key: 'l' },
        }),
      });
      const svc = build();
      await svc.init();
      expect(svc.resolve(CTRL_SHIFT_L)).toEqual({ id: 'lock.now' });
    });
  });

  it('resolves nothing while Settings captures a new chord', () => {
    const svc = build();
    const release = svc.holdForCapture();
    expect(svc.resolve(keydown({ key: 'k', ctrlKey: true }))).toBeNull();

    release();
    expect(svc.resolve(keydown({ key: 'k', ctrlKey: true }))).toEqual({
      id: 'switcher.open',
    });
  });

  it('keeps shortcuts held until every capture that started has ended', () => {
    const svc = build();
    const ctrlK = keydown({ key: 'k', ctrlKey: true });
    const first = svc.holdForCapture();
    const second = svc.holdForCapture();

    first();
    first(); // releasing twice cannot end someone else's capture
    expect(svc.resolve(ctrlK)).toBeNull();

    second();
    expect(svc.resolve(ctrlK)).toEqual({ id: 'switcher.open' });
  });

  it('refuses a chord the fixed digit family already claims', () => {
    // The family cannot be rebound, so losing a digit would leave no way to get it back.
    // It matches accel + any digit and ignores shift.
    const svc = build();

    for (const attempt of [
      chord({ accel: true, key: '1' }),
      chord({ accel: true, shift: true, key: '7' }),
    ]) {
      const result = svc.rebind('format.bold', attempt);

      expect(result.ok, JSON.stringify(attempt)).toBe(false);
      expect(result.ok ? null : result.conflict).toBe('room.jump');
    }
    // The old binding survives a refusal.
    expect(svc.resolve(keydown({ key: 'b', ctrlKey: true }))).toEqual({
      id: 'format.bold',
    });
    expect(set).not.toHaveBeenCalled();
  });

  it('resets one shortcut and all shortcuts to their defaults', () => {
    const svc = build();
    svc.rebind('switcher.open', chord({ accel: true, key: 'p' }));
    svc.rebind('room.hop.back', chord({ alt: true, key: 'j' }));

    svc.reset('switcher.open');
    expect(svc.resolve(keydown({ key: 'k', ctrlKey: true }))).toEqual({
      id: 'switcher.open',
    });
    expect(svc.resolve(keydown({ key: 'j', altKey: true }))).toEqual({
      id: 'room.hop.back',
    }); // still custom

    svc.resetAll();
    expect(svc.resolve(keydown({ key: "'", ctrlKey: true }))).toEqual({
      id: 'room.hop.back',
    });
    expect(svc.list().every((s) => s.isDefault)).toBe(true);
  });

  it('reloads persisted overrides on init', async () => {
    get.mockResolvedValue({
      value: JSON.stringify({
        'switcher.open': { accel: true, alt: false, shift: false, key: 'p' },
      }),
    });
    const svc = build();
    await svc.init();

    expect(svc.resolve(keydown({ key: 'p', ctrlKey: true }))).toEqual({
      id: 'switcher.open',
    });
    expect(svc.resolve(keydown({ key: 'k', ctrlKey: true }))).toBeNull();
  });

  it('reports the built-in bindings when storage is unavailable', async () => {
    get.mockRejectedValue(new Error('access_token=do-not-export'));
    const svc = build();

    await expect(svc.init()).resolves.toEqual({
      kind: 'defaulted',
      reason: 'storage-unavailable',
    });
    expect(svc.resolve(keydown({ key: 'k', ctrlKey: true }))).toEqual({
      id: 'switcher.open',
    });
  });

  it('drops a stored binding that is not a usable chord, rather than resolving through it', async () => {
    // This used to parse straight into the signal, so a malformed binding was consulted on
    // every keystroke for the life of the session.
    get.mockResolvedValue({
      value: JSON.stringify({
        'switcher.open': { accel: 'yes', key: 42 },
        'format.bold': { accel: false, alt: false, shift: false, key: 'b' },
        'time.travel': { accel: true, alt: false, shift: false, key: 'z' },
        'format.italic': { accel: true, alt: false, shift: false, key: 'q' },
      }),
    });
    const svc = build();
    await svc.init();

    // The two broken ones fall back to their defaults; the good one is honoured.
    expect(svc.resolve(keydown({ key: 'k', ctrlKey: true }))).toEqual({
      id: 'switcher.open',
    });
    expect(svc.resolve(keydown({ key: 'b' }))).toBeNull();
    expect(svc.resolve(keydown({ key: 'b', ctrlKey: true }))).toEqual({
      id: 'format.bold',
    });
    expect(svc.resolve(keydown({ key: 'q', ctrlKey: true }))).toEqual({
      id: 'format.italic',
    });
    expect(svc.list().find((s) => s.id === 'switcher.open')?.isDefault).toBe(
      true,
    );
  });

  it('keeps a saved Shift-only format, and unsets the others, which never fired', async () => {
    get.mockResolvedValue({
      value: JSON.stringify({
        'format.bold': chord({ shift: true, key: 'F8' }),
        'switcher.open': chord({ shift: true, key: 'F9' }),
      }),
    });
    const svc = build();
    await svc.init();

    expect(svc.resolve(keydown({ key: 'F8', shiftKey: true }))).toEqual({
      id: 'format.bold',
    });
    expect(svc.list().find((s) => s.id === 'switcher.open')).toMatchObject({
      isUnset: true,
      isDefault: false,
    });
  });

  describe('setOverrides', () => {
    it('replaces the whole set and persists it', () => {
      const svc = build();
      svc.rebind('switcher.open', chord({ accel: true, key: 'p' }));
      set.mockClear();

      svc.setOverrides({ 'format.bold': chord({ accel: true, key: 'j' }) });

      expect(svc.resolve(keydown({ key: 'j', ctrlKey: true }))).toEqual({
        id: 'format.bold',
      });
      // Not mentioned by the new set, so it is back at its default rather than left as-is.
      expect(svc.resolve(keydown({ key: 'k', ctrlKey: true }))).toEqual({
        id: 'switcher.open',
      });
      expect(set).toHaveBeenCalledWith({
        key: 'trinity.shortcuts.overrides',
        value: JSON.stringify({
          'format.bold': { accel: true, alt: false, shift: false, key: 'j' },
        }),
      });
    });

    it('keeps an explicitly unset shortcut unset', () => {
      const svc = build();

      svc.setOverrides({ 'switcher.open': null });

      expect(svc.binding('switcher.open')).toBeNull();
      expect(svc.resolve(keydown({ key: 'k', ctrlKey: true }))).toBeNull();
    });

    it('refuses a binding a stored one would have been refused', () => {
      const svc = build();

      svc.setOverrides({
        'room.jump': chord({ accel: true, key: 'j' }),
        'format.bold': chord({ key: 'b' }),
      });

      expect(svc.list().every((s) => s.isDefault)).toBe(true);
    });
  });
});
