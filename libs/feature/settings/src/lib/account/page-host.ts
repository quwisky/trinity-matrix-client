/** The host of a sign-in provider's page, for display; null when its URL has none. */
export function pageHost(url: string): string | null {
  try {
    return new URL(url).host || null;
  } catch {
    return null;
  }
}
