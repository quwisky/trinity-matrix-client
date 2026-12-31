import {
  CONFIG_EXPORT_VERSION,
  type ConfigEntry,
  type ConfigMessageKey,
  type ConfigValue,
} from './config-entry';
import { isConfigRecord } from './config-validation';

const MAX_SUMMARY = 60;

/** Import-only aliases for Appearance paths written by portable format version 1. */
const VERSION_ONE_APPEARANCE_PATHS: Readonly<Record<string, string>> = {
  'theme.mode': 'appearance.mode',
  'theme.palette': 'appearance.theme',
  'theme.textScale': 'appearance.textSize',
  'theme.density': 'appearance.density',
  'theme.codeScale': 'appearance.codeSize',
  'theme.codeLineNumbers': 'appearance.codeLinePresentation',
};

/** Import-only: Midnight (and Onyx before it) became Graphite, kept as dark by true black. */
const TRUE_BLACK_THEMES: ReadonlySet<unknown> = new Set(['midnight', 'onyx']);

/** One setting the document would move, and where it would move it. */
export interface ConfigChange {
  readonly path: string;
  /** What the app holds right now. */
  readonly from: ConfigValue;
  /** The validated value, which is what actually gets stored. */
  readonly to: ConfigValue;
}

/**
 * One problem or warning, for a UI that words it in the user's language. `message` is the
 * English line, the same text as in the plan's `problems` or `warnings`. With a
 * `messageKey` the UI shows that message instead, after `path` when the issue has one.
 */
export interface ConfigIssue extends Partial<ConfigMessageKey> {
  readonly severity: 'problem' | 'warning';
  readonly message: string;
  /** The setting a validator refused or warned about. */
  readonly path?: string;
}

/**
 * A document that can be applied. `changes` is empty when the document matches the app
 * exactly, so re-applying an untouched export is a no-op.
 */
export interface AcceptedConfigPlan {
  readonly ok: true;
  readonly changes: readonly ConfigChange[];
  readonly warnings: readonly string[];
  readonly issues: readonly ConfigIssue[];
}

/**
 * A document that will not be applied at all; `problems` names the offending path of
 * each. `AppConfigService.apply` takes only the accepted plan, so the type enforces that
 * nothing partial is written.
 */
export interface RejectedConfigPlan {
  readonly ok: false;
  readonly problems: readonly string[];
  readonly warnings: readonly string[];
  readonly issues: readonly ConfigIssue[];
}

/** What checking a document produced. Warnings appear on both: they never block. */
export type ConfigApplyPlan = AcceptedConfigPlan | RejectedConfigPlan;

/** One change as a UI line: `appearance.theme: "trinity" → "amethyst"`. */
export function describeConfigChange(change: ConfigChange): string {
  return `${change.path}: ${summarise(change.from)} → ${summarise(change.to)}`;
}

/**
 * Check a whole document against the registered settings, and say what applying it would
 * do. Pure: nothing is written here; `AppConfigService.apply` writes, from a plan this
 * returned.
 *
 * Outcomes:
 *   - a value its owning setting refuses: the whole document is rejected, naming the path,
 *     because a half-applied config is worse than none;
 *   - a path this build does not know (a newer export, or a typo): a warning, and the rest
 *     still applies;
 *   - a setting absent from the document: left alone, so a fragment that sets one
 *     preference is a legitimate document.
 */
export function planConfigApply(
  document: unknown,
  entries: readonly ConfigEntry[],
): ConfigApplyPlan {
  if (!isConfigRecord(document)) {
    return rejectedConfigPlan(
      'This is not a settings document: expected a JSON object holding a version and a settings block.',
      { messageKey: 'settings.advanced.issue.notDocument' },
    );
  }
  const version = document['version'];
  if (
    typeof version !== 'number' ||
    !Number.isInteger(version) ||
    version < 1
  ) {
    // Without a version an older export cannot be told from a damaged file.
    return rejectedConfigPlan(
      'This is not a settings document: it has no version number, so it cannot be read as an export.',
      { messageKey: 'settings.advanced.issue.noVersion' },
    );
  }
  const settings = document['settings'];
  if (!isConfigRecord(settings)) {
    return rejectedConfigPlan(
      'This is not a settings document: its settings block is missing, or is not a JSON object.',
      { messageKey: 'settings.advanced.issue.noSettings' },
    );
  }

  const warnings: ConfigIssue[] = [];
  if (version > CONFIG_EXPORT_VERSION) {
    warnings.push({
      severity: 'warning',
      message: `This document was written by a newer version of Trinity Chat (format version ${version}; this build reads version ${CONFIG_EXPORT_VERSION}). Settings it added are named below and will not be applied.`,
      messageKey: 'settings.advanced.issue.newerVersion',
      messageParams: { version, supported: CONFIG_EXPORT_VERSION },
    });
  }

  const pasted = new Map<string, unknown>();
  const migratedPaths = new Set<string>();
  collect(
    settings,
    '',
    new Set(entries.map((entry) => entry.path)),
    {
      pasted,
      directPaths: new Set<string>(),
      migratedPaths,
      warnings,
    },
    version,
  );
  if (
    TRUE_BLACK_THEMES.has(pasted.get('appearance.theme')) &&
    !pasted.has('appearance.trueBlack') &&
    entries.some(({ path }) => path === 'appearance.trueBlack')
  ) {
    pasted.set('appearance.trueBlack', true);
  }
  if (migratedPaths.size > 0) {
    warnings.unshift({
      severity: 'warning',
      message:
        'Appearance settings from portable format version 1 were migrated to their current paths.',
      messageKey: 'settings.advanced.issue.migratedAppearance',
    });
  }

  const problems: ConfigIssue[] = [];
  const changes: ConfigChange[] = [];
  for (const entry of entries) {
    if (!pasted.has(entry.path)) {
      continue;
    }
    const outcome = entry.validate(pasted.get(entry.path));
    if (!outcome.ok) {
      problems.push({
        severity: 'problem',
        message: `${entry.path}: ${outcome.problem}`,
        path: entry.path,
        ...(outcome.messageKey
          ? {
              messageKey: outcome.messageKey,
              messageParams: outcome.messageParams,
            }
          : {}),
      });
      continue;
    }
    for (const warning of outcome.warnings ?? []) {
      warnings.push({
        ...warning,
        severity: 'warning',
        message: `${entry.path}: ${warning.message}`,
        path: entry.path,
      });
    }
    const current = entry.read();
    if (!sameValue(current, outcome.value)) {
      changes.push({ path: entry.path, from: current, to: outcome.value });
    }
  }

  const issues = [...problems, ...warnings];
  const warningLines = warnings.map(({ message }) => message);
  return problems.length > 0
    ? {
        ok: false,
        problems: problems.map(({ message }) => message),
        warnings: warningLines,
        issues,
      }
    : { ok: true, changes, warnings: warningLines, issues };
}

/**
 * Walk the nested settings down to the paths the registry knows, collecting their values
 * and warning about everything else.
 *
 * Stops descending once a prefix is a registered path: a setting's own value can be an
 * object (shortcut overrides, the push gateway), and its fields would otherwise be
 * reported as unknown paths.
 */
function collect(
  node: { readonly [key: string]: unknown },
  prefix: string,
  paths: ReadonlySet<string>,
  out: {
    pasted: Map<string, unknown>;
    directPaths: Set<string>;
    migratedPaths: Set<string>;
    warnings: ConfigIssue[];
  },
  version: number,
): void {
  for (const [key, value] of Object.entries(node)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (paths.has(path)) {
      out.pasted.set(path, value);
      out.directPaths.add(path);
      continue;
    }
    const migratedPath =
      version === 1 ? VERSION_ONE_APPEARANCE_PATHS[path] : undefined;
    if (migratedPath && paths.has(migratedPath)) {
      if (!out.directPaths.has(migratedPath)) {
        out.pasted.set(migratedPath, value);
      }
      out.migratedPaths.add(migratedPath);
      continue;
    }
    if (isConfigRecord(value)) {
      collect(value, path, paths, out, version);
      continue;
    }
    out.warnings.push({
      severity: 'warning',
      message: `${path} is not a setting this version of Trinity Chat has, so it will not be applied.`,
      messageKey: 'settings.advanced.issue.unknownSetting',
      messageParams: { path },
    });
  }
}

/** A document refused as a whole, for one reason that names no setting. */
export function rejectedConfigPlan(
  message: string,
  key: ConfigMessageKey,
): RejectedConfigPlan {
  return {
    ok: false,
    problems: [message],
    warnings: [],
    issues: [{ severity: 'problem', message, ...key }],
  };
}

/**
 * Structural equality, so an unchanged setting produces no change. Not `JSON.stringify`,
 * which would call equal objects different when their keys are in another order and
 * rewrite untouched settings on every re-import of a hand-edited document.
 */
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) {
    return true;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    return a.every((item, index) => sameValue(item, b[index]));
  }
  if (!isConfigRecord(a) || !isConfigRecord(b)) {
    return false;
  }
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) {
    return false;
  }
  return keys.every(
    (key) =>
      Object.prototype.hasOwnProperty.call(b, key) && sameValue(a[key], b[key]),
  );
}

function summarise(value: ConfigValue): string {
  const text = JSON.stringify(value) ?? 'nothing';
  return text.length > MAX_SUMMARY ? `${text.slice(0, MAX_SUMMARY)}…` : text;
}
