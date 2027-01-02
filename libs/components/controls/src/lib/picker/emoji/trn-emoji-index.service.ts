import {
  computed,
  DestroyRef,
  effect,
  inject,
  Injectable,
  signal,
  untracked,
} from '@angular/core';
import { LocaleService } from '@trinity/runtime/i18n';
import type { TrnEmojiEntry, TrnEmojiSuggestion } from '../trn-picker.model';
import { loadEmojiEntries } from './emoji-data';
import { searchForms, wordsOf } from './emoji-words';

/** What a search looks at, in the forms of `searchForms`. */
type Searchable = Pick<TrnEmojiEntry, 'shortcodes' | 'words'> &
  Partial<Pick<TrnEmojiEntry, 'nameForms'>>;

/** One form of the typed text. */
interface TypedForm {
  /** Its words with one space between them. */
  readonly text: string;
  readonly terms: readonly { whole: string; parts: readonly string[] }[];
}

/** How many completions a `:shortcode` query returns. */
const SUGGESTION_LIMIT = 8;

/** How many ranks `rankOf` and `rankOfAll` give: 0 to 4. */
const RANK_COUNT = 5;

/**
 * Search and lookups over the emoji data. The data (a few hundred kilobytes) loads on the first
 * lookup, not at startup; until it arrives lookups answer empty and the signal read re-runs
 * the caller.
 */
@Injectable({ providedIn: 'root' })
export class TrnEmojiIndex {
  private readonly locale = inject(LocaleService);
  private readonly data = signal<readonly TrnEmojiEntry[] | null>(null);
  private language: string | null = null;
  private loading: Promise<void> | null = null;
  private destroyed = false;

  private readonly byShortcode = computed(
    () =>
      new Map(
        this.entries().flatMap((entry) =>
          entry.shortcodes.map((code) => [code, entry] as const),
        ),
      ),
  );
  private readonly byNative = computed(
    () =>
      new Map(
        this.entries().flatMap((entry) =>
          [entry.native, ...entry.tones, entry.mixedForm]
            .filter(Boolean)
            .map((native) => [withoutModifiers(native), entry] as const),
        ),
      ),
  );

  readonly loaded = computed(() => this.data() !== null);
  readonly entries = computed(() => this.data() ?? []);

  constructor() {
    inject(DestroyRef).onDestroy(() => (this.destroyed = true));
    effect(() => {
      this.locale.language();
      // Only data somebody already asked for follows a language change.
      if (this.language !== null) untracked(() => void this.load());
    });
  }

  /** Loads the data for the app's language. Lookups start it themselves. */
  load(): Promise<void> {
    const language = this.locale.language();
    if (this.loading && language === this.language) return this.loading;
    this.language = language;
    this.loading = loadEmojiEntries(language).then(
      (entries) => {
        // A newer language was asked for while this one loaded.
        if (language !== this.language) return this.loading!;
        if (!this.destroyed) this.data.set(entries);
        return undefined;
      },
      async (error: unknown) => {
        // Names in English are better than no emoji, such as offline.
        const english =
          language === 'en' || this.loaded()
            ? null
            : await loadEmojiEntries('en').catch(() => null);
        if (language !== this.language) return this.loading!;
        if (english && !this.destroyed) this.data.set(english);
        // With no load kept, the next lookup tries again.
        this.loading = null;
        throw error;
      },
    );
    // Most callers do not wait for it, and a failure nobody handles is an uncaught error.
    this.loading.catch(() => undefined);
    return this.loading;
  }

  /**
   * Emoji matching every typed word, best first: exact shortcode, exact name, shortcode start,
   * word start, then anywhere. What only matches without the typed accents follows in the same
   * order. `others` are searched too, and come before emoji that match as well.
   */
  search<T extends Searchable = never>(
    query: string,
    limit?: number,
    others: readonly T[] = [],
  ): readonly (T | TrnEmojiEntry)[] {
    this.ensureLoaded();
    const forms = searchForms(query).map(typedForm);
    if (!forms[0].terms.length) return [];
    return [...others, ...this.entries()]
      .map((entry) => ({ entry, rank: rankInForms(entry, forms) }))
      .filter(({ rank }) => rank < Infinity)
      .sort((a, b) => a.rank - b.rank)
      .slice(0, limit)
      .map(({ entry }) => entry);
  }

  /** Completions for a `:shortcode` fragment, most relevant first. */
  suggest(
    query: string,
    limit = SUGGESTION_LIMIT,
  ): readonly TrnEmojiSuggestion[] {
    return this.search(query, limit).map(({ id, native }) => ({
      id,
      native,
      colons: `:${id}:`,
    }));
  }

  /** The character for a shortcode, or null when it names nothing. */
  nativeFor(shortcode: string): string | null {
    this.ensureLoaded();
    return this.byShortcode().get(shortcode)?.native ?? null;
  }

  /** The entry for a character, also as another client may spell it, or null. */
  find(native: string): TrnEmojiEntry | null {
    this.ensureLoaded();
    return this.byNative().get(withoutModifiers(native)) ?? null;
  }

  private ensureLoaded(): void {
    if (!this.loading) void this.load();
  }
}

function typedForm(form: string): TypedForm {
  const words = form.split(/\s+/).filter(Boolean);
  return {
    text: words.join(' '),
    terms: words.map((whole) => ({ whole, parts: wordsOf(whole) })),
  };
}

/**
 * The rank in the first form that matches. Any match with the typed accents goes before all
 * matches without: "hús" (meat) is not "hushed", though that is the start of a shortcode.
 */
function rankInForms(entry: Searchable, forms: readonly TypedForm[]): number {
  for (const [position, form] of forms.entries()) {
    const rank = rankOfAll(entry, form);
    if (rank < Infinity) return position * RANK_COUNT + rank;
  }
  return Infinity;
}

/** The worst rank among the terms; Infinity when one is nowhere, or none holds anything to find. */
function rankOfAll(entry: Searchable, { text, terms }: TypedForm): number {
  const ranks = terms.flatMap(({ whole, parts }) => {
    const rank = rankOf(entry, whole);
    if (rank < Infinity) return [rank];
    // "man:" or "see-no-evil" as typed from a name: look for the words inside it.
    return parts.map((part) => rankOf(entry, part));
  });
  const rank = ranks.length ? Math.max(...ranks) : Infinity;
  return entry.nameForms?.includes(text) ? Math.min(rank, 1) : rank;
}

/** Lower is better; Infinity when the term is nowhere. 1 is for the whole name, in `rankOfAll`. */
function rankOf(entry: Searchable, term: string): number {
  const { shortcodes, words } = entry;
  if (shortcodes.includes(term)) return 0;
  if (shortcodes.some((code) => code.startsWith(term))) return 2;
  if (words.some((word) => word.startsWith(term))) return 3;
  const holds = (text: string) => text.includes(term);
  return shortcodes.some(holds) || words.some(holds) ? 4 : Infinity;
}

/** Drops variation selector 16 and the skin tone modifiers. */
function withoutModifiers(native: string): string {
  return native.replace(/\uFE0F|[\u{1F3FB}-\u{1F3FF}]/gu, '');
}
