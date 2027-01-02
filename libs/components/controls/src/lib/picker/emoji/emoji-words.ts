/** Lower case without accents: what a search compares, in the typed text and in what it looks at. */
export function foldText(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

/** Lower case with its accents, then without them; once when there are none. */
export function searchForms(text: string): string[] {
  return [...new Set([text.normalize('NFC').toLowerCase(), foldText(text)])];
}

/** Splits text at everything that is not a letter or a number. */
export function wordsOf(text: string): string[] {
  return text.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}
