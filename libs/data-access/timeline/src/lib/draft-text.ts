import type { Mention } from '@trinity/util/matrix';

/** What a composer holds: its text and the members picked for it. */
export interface ComposeDraft {
  readonly text: string;
  readonly mentions: readonly Mention[];
}

export const EMPTY_DRAFT: ComposeDraft = Object.freeze({
  text: '',
  mentions: Object.freeze([]),
});

/** `draft` with `text` added after it as its own paragraph. */
export function appendDraft(draft: string, text: string): string {
  if (!text.trim()) return draft;
  return draft.trim() ? `${draft.trimEnd()}\n\n${text}` : text;
}

/**
 * `picked` with `added`: a newer pick owns its text, so an earlier one of the same name, which
 * may be gone from the text, does not ride along.
 */
export function mergeMentions(
  picked: readonly Mention[],
  added: readonly Mention[],
): readonly Mention[] {
  const names = new Set(added.map((mention) => mention.display));
  return [...picked.filter((mention) => !names.has(mention.display)), ...added];
}
