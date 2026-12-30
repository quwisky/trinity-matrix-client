/** Anything but spaces, control and format characters, and the fillers that are drawn as blanks. */
const VISIBLE = /[^\s\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]/u;

/** A name someone chose, or null when it would show as nothing. */
export function visibleName(value: unknown): string | null {
  return typeof value === 'string' && VISIBLE.test(value) ? value : null;
}
