/** `America/New_York` reads as "America/New York". */
export function zoneLabel(timeZone: string): string {
  return timeZone.replaceAll('_', ' ');
}

const HALF_YEAR_MS = 182 * 24 * 60 * 60 * 1000;

/**
 * Whether two zones show the same time now and in the other half of the year. The IANA
 * database renames zones (`Asia/Calcutta` became `Asia/Kolkata`), and which spelling a
 * runtime reports depends on its version, so names alone cannot tell two zones apart.
 */
export function keepSameClock(
  first: string,
  second: string,
  now: number,
): boolean {
  return [now, now + HALF_YEAR_MS].every(
    (at) => utcOffset(first, at) === utcOffset(second, at),
  );
}

function utcOffset(timeZone: string, at: number): string | undefined {
  return new Intl.DateTimeFormat('en', { timeZone, timeZoneName: 'longOffset' })
    .formatToParts(at)
    .find((part) => part.type === 'timeZoneName')?.value;
}
