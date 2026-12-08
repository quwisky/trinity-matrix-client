import { SOURCE_LANGUAGE } from './supported-languages';

export const SYSTEM_LANGUAGE = 'system';

/**
 * The reader's locale chain, most-preferred first. The full `navigator.languages` chain lets
 * `Intl` negotiate down when the engine lacks the first tag; a single tag would fall through
 * to the runtime default (`en-US` under jsdom and in the Electron shell).
 */
export function systemLocales(): readonly string[] | undefined {
  if (typeof navigator === 'undefined') {
    return undefined;
  }
  const chain = navigator.languages;
  const raw = chain?.length
    ? [...chain]
    : navigator.language
      ? [navigator.language]
      : undefined;
  return usable(raw);
}

/**
 * The tags `Intl` will actually accept, or `undefined` if none of them are.
 *
 * Needed in practice: Chromium derives `navigator.languages` from the OS locale, and a
 * POSIX-style one (`LANG=en_US`, `C`, an `@posix` modifier) arrives as `en-US@posix`, which
 * is not valid BCP-47. `new Intl.DateTimeFormat(...)` throws a `RangeError` on it, and since
 * timestamps format during render, the throw blanks the screen.
 *
 * Filtered per tag so one bad entry cannot cost the rest of the preference order.
 * `undefined` rather than `[]` when nothing survives: `[]` is a distinct cache key downstream.
 */
function usable(
  tags: readonly string[] | undefined,
): readonly string[] | undefined {
  if (!tags?.length) {
    return undefined;
  }
  const accepted = tags.filter((tag) => {
    try {
      Intl.getCanonicalLocales(tag);
      return true;
    } catch {
      return false;
    }
  });
  return accepted.length ? accepted : undefined;
}

/** Language and script with likely subtags added, so `zh-CN` is Hans and `zh-TW` is Hant. */
function languageAndScript(tag: string): string | undefined {
  try {
    const { language, script } = new Intl.Locale(tag).maximize();
    return `${language}-${script}`;
  } catch {
    return undefined;
  }
}

function sameLanguage(a: string, b: string): boolean {
  const key = languageAndScript(a);
  return key !== undefined && key === languageAndScript(b);
}

/** Whether a stored choice names a shipped language; `system` and unshipped tags do not. */
export function isShipped(choice: string, shipped: readonly string[]): boolean {
  return shipped.some((tag) => sameLanguage(tag, choice));
}

/** The shipped language for a stored choice; an unshipped choice resolves like `system`. */
export function resolveLanguage(
  choice: string,
  system: readonly string[] | undefined,
  shipped: readonly string[],
): string {
  const candidates =
    choice === SYSTEM_LANGUAGE ? (system ?? []) : [choice, ...(system ?? [])];
  for (const candidate of candidates) {
    // Exact first: `en-XA` maximizes to the same language and script as `en`.
    const match =
      shipped.find((tag) => tag === candidate) ??
      shipped.find((tag) => sameLanguage(tag, candidate));
    if (match) {
      return match;
    }
  }
  return SOURCE_LANGUAGE;
}

/** The locale chain for dates and numbers: the chosen language, in the system's regional variant if it has one. */
export function resolveFormatLocales(
  choice: string,
  system: readonly string[] | undefined,
): readonly string[] | undefined {
  if (choice === SYSTEM_LANGUAGE) {
    return system;
  }
  const chain = system ?? [];
  const variant = chain.find((tag) => sameLanguage(tag, choice));
  return variant
    ? [variant, ...chain.filter((tag) => tag !== variant)]
    : [choice, ...chain];
}
