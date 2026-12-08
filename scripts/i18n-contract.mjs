// Checks community translations against the English catalogs: a translation may only use
// keys and parameters that English defines, and each message must parse as ICU.
// `pnpm run i18n:check` runs it after the keys manager has checked the keys used in code.
import { parse } from '@messageformat/parser';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const I18N_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  '../apps/trinity/src/assets/i18n',
);
const GENERATED = new Set(['en', 'en-XA']);

function parameters(tokens, found = new Set()) {
  for (const token of tokens) {
    if ('arg' in token) found.add(token.arg);
    for (const branch of token.cases ?? []) parameters(branch.tokens, found);
  }
  return found;
}

function flatten(tree, prefix = '') {
  return Object.entries(tree).flatMap(([key, value]) =>
    typeof value === 'string'
      ? [[`${prefix}${key}`, value]]
      : flatten(value, `${prefix}${key}.`),
  );
}

/** Problems found in `otherMessages` relative to the English `enMessages`; empty when sound. */
export function checkTranslation(enMessages, otherMessages) {
  const english = new Map(flatten(enMessages));
  const problems = [];
  for (const [key, message] of flatten(otherMessages)) {
    const source = english.get(key);
    if (source === undefined) {
      problems.push(`${key}: not in en`);
      continue;
    }
    let used;
    try {
      used = parameters(parse(message));
    } catch (error) {
      problems.push(`${key}: not valid ICU (${error.message.split('\n')[0]})`);
      continue;
    }
    const allowed = parameters(parse(source));
    const unknown = [...used].filter((name) => !allowed.has(name));
    if (unknown.length > 0) {
      problems.push(
        `${key}: parameter ${unknown.join(', ')} is not in the English message`,
      );
    }
  }
  return problems;
}

function checkAll(dir = I18N_DIR) {
  const problems = [];
  for (const scope of readdirSync(dir)) {
    const scopeDir = join(dir, scope);
    if (!statSync(scopeDir).isDirectory()) continue;
    const english = JSON.parse(readFileSync(join(scopeDir, 'en.json'), 'utf8'));
    for (const file of readdirSync(scopeDir)) {
      const lang = file.replace(/\.json$/, '');
      if (!file.endsWith('.json') || GENERATED.has(lang)) continue;
      let translation;
      try {
        translation = JSON.parse(readFileSync(join(scopeDir, file), 'utf8'));
      } catch (error) {
        problems.push(`${scope}/${file}: ${error.message}`);
        continue;
      }
      if (typeof translation !== 'object' || translation === null) {
        problems.push(`${scope}/${file}: not a JSON object`);
        continue;
      }
      problems.push(
        ...checkTranslation(english, translation).map(
          (problem) => `${scope}/${file}: ${problem}`,
        ),
      );
    }
  }
  return problems;
}

if (import.meta.main) {
  const problems = checkAll();
  for (const problem of problems) console.error(problem);
  process.exitCode = problems.length > 0 ? 1 : 0;
}
