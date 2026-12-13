type Locales = readonly string[] | undefined;

let cached: { locales: Locales; format: Intl.RelativeTimeFormat } | undefined;

/** One formatter per locale chain; the chain keeps its identity until the language changes. */
function relativeFormat(locales: Locales): Intl.RelativeTimeFormat {
  if (cached && cached.locales === locales) return cached.format;
  const format = new Intl.RelativeTimeFormat(locales as string[] | undefined, {
    style: 'short',
  });
  cached = { locales, format };
  return format;
}

/**
 * How long ago `timestamp` was, relative to `now`: `justNow`, then minutes, hours and days
 * ("2 min. ago", "1 hr. ago", "3 days ago"). A future timestamp reads `justNow`.
 */
export function relativeTimeLabel(
  timestamp: number,
  now: number,
  locales: Locales,
  justNow: string,
): string {
  const relativeTime = relativeFormat(locales);
  const minutes = Math.floor(Math.max(0, now - timestamp) / 60_000);
  if (minutes === 0) return justNow;
  if (minutes < 60) return relativeTime.format(-minutes, 'minute');
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return relativeTime.format(-hours, 'hour');
  return relativeTime.format(-Math.floor(hours / 24), 'day');
}
