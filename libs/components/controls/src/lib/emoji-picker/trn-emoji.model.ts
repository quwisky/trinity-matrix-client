/**
 * What the picker emits when someone chooses an emoji. Its `native` is never empty: an entry
 * without one (a custom emoji, or a set the browser cannot render) is dropped, not forwarded.
 */
export interface TrnEmojiPick {
  /** Stable vendor id, e.g. `+1`. Useful as a track-by key. */
  readonly id: string;
  /** The character to insert or react with. */
  readonly native: string;
  /** Shortcode form, e.g. `:+1:`. */
  readonly colons: string;
}
