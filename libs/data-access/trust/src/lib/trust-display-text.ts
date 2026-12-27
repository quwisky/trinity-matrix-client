/**
 * A device or user ID to show, with everything but printable ASCII spelled out as `\u{...}`. Different IDs
 * always read differently: invisible characters and lookalikes such as Cyrillic `А` cannot pass
 * for another ID, and the backslash is escaped so typing the escaped form out cannot match it.
 */
export function visibleId(value: string): string {
  return value.replace(
    /[^\x21-\x5B\x5D-\x7E]/gu,
    (char) => `\\u{${(char.codePointAt(0) ?? 0).toString(16).toUpperCase()}}`,
  );
}
