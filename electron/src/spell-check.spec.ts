import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const mocks = vi.hoisted(() => ({
  userData: '',
  languages: ['hu'],
  setSpellCheckerEnabled: vi.fn(),
  setSpellCheckerLanguages: vi.fn(),
}));
vi.mock('electron', () => ({
  app: { getPath: () => mocks.userData },
  session: {
    defaultSession: {
      getSpellCheckerLanguages: () => mocks.languages,
      setSpellCheckerEnabled: mocks.setSpellCheckerEnabled,
      setSpellCheckerLanguages: mocks.setSpellCheckerLanguages,
    },
  },
}));

const realPlatform = process.platform;
function setPlatform(value: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value, configurable: true });
}

/** A fresh module, as after an app start. */
const start = async () => {
  vi.resetModules();
  const spellCheck = await import('./spell-check');
  spellCheck.startSpellCheck();
  return spellCheck;
};

function addDictionary(name: string): void {
  mkdirSync(path.join(mocks.userData, 'Dictionaries'));
  writeFileSync(path.join(mocks.userData, 'Dictionaries', name), 'x');
}

describe('spell checking', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.userData = mkdtempSync(path.join(tmpdir(), 'spell-check-'));
    setPlatform('linux');
  });
  afterEach(() => {
    setPlatform(realPlatform);
    rmSync(mocks.userData, { recursive: true });
  });

  it('is off in a new install, with no language to download a dictionary for', async () => {
    const spellCheck = await start();

    expect(spellCheck.checksSpelling()).toBe(false);
    expect(mocks.setSpellCheckerLanguages).toHaveBeenLastCalledWith([]);
    expect(mocks.setSpellCheckerEnabled).toHaveBeenLastCalledWith(false);
  });

  it('stays on where a dictionary is already there', async () => {
    addDictionary('hu-HU-3-0.bdic');

    expect((await start()).checksSpelling()).toBe(true);
    expect(mocks.setSpellCheckerLanguages).toHaveBeenLastCalledWith(['hu']);
    expect(mocks.setSpellCheckerEnabled).toHaveBeenLastCalledWith(true);
  });

  it('uses the system language once switched on, also after a restart', async () => {
    const spellCheck = await start();
    spellCheck.setChecksSpelling(true);

    expect(spellCheck.checksSpelling()).toBe(true);
    expect(mocks.setSpellCheckerLanguages).toHaveBeenLastCalledWith(['hu']);
    expect((await start()).checksSpelling()).toBe(true);
  });

  it('stays off after being switched off, although the dictionary is there', async () => {
    addDictionary('hu-HU-3-0.bdic');
    (await start()).setChecksSpelling(false);

    expect(mocks.setSpellCheckerLanguages).toHaveBeenLastCalledWith([]);
    expect((await start()).checksSpelling()).toBe(false);
  });

  it('still switches when the choice cannot be saved', async () => {
    const spellCheck = await start();
    mkdirSync(path.join(mocks.userData, 'spell-check.json'));

    expect(() => spellCheck.setChecksSpelling(true)).not.toThrow();
    expect(spellCheck.checksSpelling()).toBe(true);
  });

  it('starts with the check off when the saved language is refused', async () => {
    addDictionary('hu-HU-3-0.bdic');
    mocks.setSpellCheckerLanguages.mockImplementationOnce(() => {
      throw new Error('Invalid language code provided');
    });

    expect((await start()).checksSpelling()).toBe(false);
    expect(mocks.setSpellCheckerLanguages).toHaveBeenLastCalledWith([]);
  });

  it("leaves macOS's own checker alone", async () => {
    setPlatform('darwin');
    await start();

    expect(mocks.setSpellCheckerLanguages).not.toHaveBeenCalled();
    expect(mocks.setSpellCheckerEnabled).not.toHaveBeenCalled();
  });
});
