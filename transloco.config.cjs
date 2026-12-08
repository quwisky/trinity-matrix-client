// Only English is checked: other languages are legitimately incomplete.
// `common` is the global scope, so its catalog sits at the translations root.
module.exports = {
  rootTranslationsPath: 'apps/trinity/src/assets/i18n/common',
  langs: ['en'],
  keysManager: {
    input: ['apps/trinity/src', 'libs'],
  },
};
