/** The history scan, loaded when a search starts rather than at startup: it reads message text. */
export const loadHistoryScan = () =>
  import('./history-scan').then((module) => module.HistoryScan);
