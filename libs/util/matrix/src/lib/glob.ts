/** Longest pattern or text {@link matchesGlob} looks at; anything longer never matches. */
export const GLOB_MAX_LENGTH = 512;

/**
 * Whether the whole of `text` matches a Matrix glob: `*` is any run of characters (also none),
 * `?` is exactly one, and everything else is literal. Case-sensitive unless `ignoreCase` is set.
 *
 * The pattern is untrusted room state, so it is never turned into a regular expression. The
 * scan below takes at most pattern length × text length steps, and the cap bounds both.
 */
export function matchesGlob(
  pattern: string,
  text: string,
  options: { readonly ignoreCase?: boolean } = {},
): boolean {
  if (pattern.length > GLOB_MAX_LENGTH || text.length > GLOB_MAX_LENGTH) {
    return false;
  }
  const glob = options.ignoreCase ? pattern.toLowerCase() : pattern;
  const subject = options.ignoreCase ? text.toLowerCase() : text;
  let globIndex = 0;
  let subjectIndex = 0;
  // The last `*` seen and how much text it has swallowed so far: on a mismatch the scan
  // returns here and lets that `*` take one more character.
  let starIndex = -1;
  let starSubjectIndex = 0;
  while (subjectIndex < subject.length) {
    const token = glob[globIndex];
    if (token === '*') {
      starIndex = globIndex;
      starSubjectIndex = subjectIndex;
      globIndex += 1;
    } else if (token === '?' || token === subject[subjectIndex]) {
      globIndex += 1;
      subjectIndex += 1;
    } else if (starIndex >= 0) {
      starSubjectIndex += 1;
      subjectIndex = starSubjectIndex;
      globIndex = starIndex + 1;
    } else {
      return false;
    }
  }
  while (glob[globIndex] === '*') globIndex += 1;
  return globIndex === glob.length;
}
