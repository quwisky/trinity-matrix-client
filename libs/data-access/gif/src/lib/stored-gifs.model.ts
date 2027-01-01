import type { GifProviderId } from './gif.model';

const GIF_ID: Readonly<Record<GifProviderId, RegExp>> = {
  // KLIPY refuses a whole request over one id that is not an integer it can hold.
  klipy: /^[1-9]\d{0,17}$/,
  giphy: /^[A-Za-z0-9]+$/,
};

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
  return (
    extra === undefined &&
    (provider === 'klipy' || provider === 'giphy') &&
    isGifId(provider, id)
  );
}

/** The valid entries of an untrusted stored list, without repeats, at most `limit`. */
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
