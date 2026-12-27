/**
 * Whether an address chosen outside Trinity (a homeserver, a sign-in provider, a widget) may
 * be opened: web pages only, so none can run a script or start another program. Plain http
 * stays allowed for homeservers in development.
 */
export function isSafeExternalUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}
