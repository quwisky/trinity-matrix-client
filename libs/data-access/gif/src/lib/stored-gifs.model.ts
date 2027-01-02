import type { GifProviderId } from './gif.model';

const GIF_ID: Readonly<Record<GifProviderId, RegExp>> = {
  // KLIPY refuses a whole request over one id that is not an integer it can hold.
  klipy: /^[1-9]\d{0,17}$/,
  giphy: /^[A-Za-z0-9]+$/,
};

/** An entry that a version with another service may have saved. */
const OTHER_SERVICE_GIF = /^[a-z][a-z0-9_-]{0,31}:[^\s:]{1,128}$/;

export function isGifId(provider: GifProviderId, id: string): boolean {
  return GIF_ID[provider].test(id);
}

/** A saved GIF: `klipy:<id>` or `giphy:<id>`, so each provider's picks survive a switch. */
export function storedGif(provider: GifProviderId, id: string): string {
  return `${provider}:${id}`;
}

function isStoredGif(entry: unknown): entry is string {
  if (typeof entry !== 'string') return false;
  const [provider, id = '', extra] = entry.split(':');
  return provider === 'klipy' || provider === 'giphy'
    ? extra === undefined && isGifId(provider, id)
    : OTHER_SERVICE_GIF.test(entry);
}

/**
 * The valid entries of an untrusted stored list, without repeats, at most `limit`. Those of an
 * unknown service stay, so that writing the list does not delete them.
 */
export function parseStoredGifs(list: unknown, limit: number): string[] {
  if (!Array.isArray(list)) return [];
  return [...new Set(list.filter(isStoredGif))].slice(0, limit);
}

/** The bare ids of one provider's entries, in order. */
export function gifIdsOf(
  provider: GifProviderId,
  entries: readonly string[],
): string[] {
  const prefix = storedGif(provider, '');
  return entries
    .filter((entry) => entry.startsWith(prefix))
    .map((entry) => entry.slice(prefix.length));
}
