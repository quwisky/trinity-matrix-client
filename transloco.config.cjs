// .cjs and `find --config .` are both required: when the keys manager does not load this
// file it falls back to `src`, finds nothing and exits 0. scripts/i18n-contract.mjs checks
// these paths exist for the same reason.
const { readdirSync } = require('node:fs');
const { join } = require('node:path');

const I18N_DIR = 'apps/trinity/src/assets/i18n';

// `common` is the global scope, so its catalog sits at the translations root. Every other
// directory is a Transloco scope whose catalog lives in that directory.
const scopePathMap = Object.fromEntries(
  readdirSync(join(__dirname, I18N_DIR), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== 'common')
    .map((entry) => [entry.name, `${I18N_DIR}/${entry.name}`]),
);

module.exports = {
  rootTranslationsPath: `${I18N_DIR}/common`,
  langs: ['en'],
  scopePathMap,
  keysManager: {
    input: ['apps/trinity/src', 'libs'],
  },
};
