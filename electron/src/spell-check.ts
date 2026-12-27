import { app, session } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';

const PREFS_FILE = 'spell-check.json';

/** Chromium's choice for this system. */
let systemLanguages: string[] = [];
let checking = false;

export function checksSpelling(): boolean {
  return checking;
}

/**
 * Before the window exists: Chromium asks a Google host for the dictionary as soon as the
 * session has a language to check. macOS has its own checker, which downloads nothing.
 */
export function startSpellCheck(): void {
  if (process.platform === 'darwin') return;
  systemLanguages = session.defaultSession.getSpellCheckerLanguages();
  try {
    apply(savedChoice() ?? hasDictionary());
  } catch {
    // Electron refuses a language this Chromium doesn't know; the window must still open.
    apply(false);
  }
}

export function setChecksSpelling(on: boolean): void {
  apply(on);
  try {
    fs.writeFileSync(userDataPath(PREFS_FILE), JSON.stringify({ on }));
  } catch {
    // The choice then holds until Trinity quits.
  }
}

function apply(on: boolean): void {
  checking = on;
  // Switching the checker off alone still downloads the dictionary; an empty list does not.
  session.defaultSession.setSpellCheckerLanguages(on ? systemLanguages : []);
  session.defaultSession.setSpellCheckerEnabled(on);
}

function savedChoice(): boolean | null {
  try {
    const prefs = JSON.parse(
      fs.readFileSync(userDataPath(PREFS_FILE), 'utf8'),
    ) as { on?: unknown } | null;
    return typeof prefs?.on === 'boolean' ? prefs.on : null;
  } catch {
    return null;
  }
}

/** Installs from before the switch existed checked spelling: a dictionary shows that. */
function hasDictionary(): boolean {
  try {
    return fs
      .readdirSync(userDataPath('Dictionaries'))
      .some((name) => name.endsWith('.bdic'));
  } catch {
    return false;
  }
}

function userDataPath(name: string): string {
  return path.join(app.getPath('userData'), name);
}
