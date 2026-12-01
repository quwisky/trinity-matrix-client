/** The scanned-history store, loaded with search rather than at startup; inject what it resolves. */
export const loadScannedHistoryStore = () =>
  import('./scanned-history.store').then(
    (module) => module.ScannedHistoryStore,
  );
