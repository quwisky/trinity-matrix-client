import type { MatrixClient, MatrixEvent } from 'matrix-js-sdk';
import { liveRoomState } from '@trinity/util/matrix';
import { AccountPackTarget, packEntries } from './image-pack-target';
import {
  IMAGE_PACK_EVENT_TYPE,
  IMAGE_PACK_ROOMS_EVENT_TYPE,
  LEGACY_IMAGE_PACK_EVENT_TYPE,
  LEGACY_IMAGE_PACK_ROOMS_EVENT_TYPE,
  LEGACY_TRINITY_IMAGE_PACK_ENABLED_USAGE,
  PERSONAL_IMAGE_PACK_ID,
  PERSONAL_IMAGE_PACK_NAME,
  TRINITY_IMAGE_PACK_ENABLED_USAGE,
  isImagePackUsage,
  isValidMxcUri,
  parseUsage,
  type ImagePack,
  type ImagePackImage,
  type ImagePackScope,
  type ImagePackScopeByUsage,
  type ImagePackUsage,
} from './image-pack.model';

const MAX_PACKS = 100;
const MAX_IMAGES_PER_PACK = 500;
const MAX_IMAGES = 1000;
const MAX_LABEL_LENGTH = 256;
const MAX_STATE_KEY_BYTES = 255;

export function readImagePacks(
  client: MatrixClient | null,
  currentRoomId: string,
  selection: {
    readonly present: boolean;
    readonly content: unknown;
  } | null = null,
): readonly ImagePack[] {
  if (!client) return [];
  const sources = selectedPackSources(client, selection);
  const currentRoom = client.getRoom?.(currentRoomId);
  const currentState = currentRoom ? liveRoomState(currentRoom) : undefined;
  if (currentState) {
    const stableKeys = new Set(
      currentState
        .getStateEvents(IMAGE_PACK_EVENT_TYPE)
        .map((event) => event.getStateKey() ?? '')
        .filter(isSafeImagePackStateKey)
        .sort(),
    );
    for (const stateKey of [...stableKeys].sort()) {
      addRoomSource(sources, currentRoomId, stateKey);
    }
    for (const event of [
      ...currentState.getStateEvents(LEGACY_IMAGE_PACK_EVENT_TYPE),
    ].sort((a, b) =>
      (a.getStateKey() ?? '').localeCompare(b.getStateKey() ?? ''),
    )) {
      const stateKey = event.getStateKey() ?? '';
      if (isSafeImagePackStateKey(stateKey) && !stableKeys.has(stateKey)) {
        addRoomSource(sources, currentRoomId, stateKey);
      }
    }
  }

  const personal = personalPack(client);
  const packs: ImagePack[] = personal ? [personal] : [];
  let totalImages = personal?.images.length ?? 0;
  for (const source of sources) {
    if (packs.length >= MAX_PACKS || totalImages >= MAX_IMAGES) break;
    const sourceRoom = client.getRoom?.(source.roomId);
    const event = packEvent(client, source.roomId, source.stateKey);
    const pack = event
      ? parsePack(event, source, boundedText(sourceRoom?.name))
      : null;
    if (!pack) continue;
    const available = MAX_IMAGES - totalImages;
    const bounded =
      pack.images.length > available
        ? { ...pack, images: pack.images.slice(0, available) }
        : pack;
    packs.push(bounded);
    totalImages += bounded.images.length;
  }
  return packs;
}

function personalPack(client: MatrixClient): ImagePack | null {
  if (!client.getAccountData) return null;
  const id = PERSONAL_IMAGE_PACK_ID;
  const name = PERSONAL_IMAGE_PACK_NAME;
  const images: ImagePackImage[] = packEntries(
    new AccountPackTarget().read(client),
  )
    .slice(0, MAX_IMAGES_PER_PACK)
    .map((entry) => {
      const info = entry.info ?? {};
      return {
        shortcode: entry.shortcode.slice(0, MAX_LABEL_LENGTH),
        url: entry.url,
        body: entry.body ?? entry.shortcode,
        mimetype: boundedText(info['mimetype']),
        width: positiveNumber(info['w']),
        height: positiveNumber(info['h']),
        info: { ...info },
        usage: entry.usage,
        packId: id,
      };
    });
  if (images.length === 0) return null;
  const scopeFor = (usage: ImagePackUsage): ImagePackScope | null =>
    images.some((image) => image.usage.includes(usage)) ? 'account' : null;
  return {
    id,
    roomId: '',
    stateKey: '',
    name,
    attribution: null,
    scope: { emoticon: scopeFor('emoticon'), sticker: scopeFor('sticker') },
    images,
  };
}

interface PackSource {
  roomId: string;
  stateKey: string;
  /** Undefined means the source is not account-installed; null means all usages. */
  accountUsage: readonly ImagePackUsage[] | null | undefined;
  roomScoped: boolean;
}

function selectedPackSources(
  client: MatrixClient,
  selection: { readonly present: boolean; readonly content: unknown } | null,
): PackSource[] {
  // matrix-js-sdk's account-data map is intentionally closed over spec events;
  // MSC2545's stable and legacy custom keys are therefore accessed through a
  // narrow string-keyed view until the SDK includes them in AccountDataEvents.
  const getAccountData = client.getAccountData
    ? (client.getAccountData.bind(client) as (
        type: string,
      ) => MatrixEvent | undefined)
    : () => undefined;
  const stableEvent = getAccountData(IMAGE_PACK_ROOMS_EVENT_TYPE);
  const stablePresent = selection?.present ?? stableEvent !== undefined;
  const selected = accountPackRoomsContent(
    stablePresent
      ? selection
        ? selection.content
        : stableEvent?.getContent()
      : getAccountData(LEGACY_IMAGE_PACK_ROOMS_EVENT_TYPE)?.getContent(),
    !stablePresent,
  );
  return selected.sort((a, b) => sourceKey(a).localeCompare(sourceKey(b)));
}

function accountPackRoomsContent(
  content: unknown,
  legacy: boolean,
): PackSource[] {
  if (!isRecord(content) || !isRecord(content['rooms'])) return [];
  const sources: PackSource[] = [];
  for (const roomId of Object.keys(content['rooms']).sort()) {
    const stateKeys = content['rooms'][roomId];
    // The SDK looks rooms up in a plain object: `constructor` would find something.
    if (!roomId.startsWith('!') || !isRecord(stateKeys)) continue;
    for (const stateKey of Object.keys(stateKeys).sort()) {
      // MSC2545 requires an object. Only the experimental legacy event accepted
      // the earlier boolean representation.
      if (
        isSafeImagePackStateKey(stateKey) &&
        (isRecord(stateKeys[stateKey]) ||
          (legacy && stateKeys[stateKey] === true))
      ) {
        sources.push({
          roomId,
          stateKey,
          accountUsage: isRecord(stateKeys[stateKey])
            ? enabledUsage(stateKeys[stateKey])
            : null,
          roomScoped: false,
        });
      }
    }
  }
  return sources;
}

function packEvent(
  client: MatrixClient,
  roomId: string,
  stateKey: string,
): MatrixEvent | null {
  const room = client.getRoom?.(roomId);
  if (room?.getMyMembership() !== 'join') return null;
  const state = room ? liveRoomState(room) : undefined;
  if (!state) return null;
  const stable = state.getStateEvents(IMAGE_PACK_EVENT_TYPE, stateKey);
  const legacy = state.getStateEvents(LEGACY_IMAGE_PACK_EVENT_TYPE, stateKey);
  // Stable state wins regardless of whether the source was selected through
  // stable or legacy account data. The legacy event is strictly a fallback.
  return (stable ?? legacy) as MatrixEvent | null;
}

function parsePack(
  event: MatrixEvent,
  source: PackSource,
  roomName: string | null,
): ImagePack | null {
  const content: unknown = event.getContent();
  if (!isRecord(content) || !isRecord(content['images'])) return null;
  const packMeta = isRecord(content['pack']) ? content['pack'] : {};
  const publisherUsage = parseUsage(packMeta['usage']);
  if (publisherUsage.length === 0) return null;
  const scope = scopeByUsage(source, publisherUsage);
  const usage = publisherUsage.filter((item) => scope[item] !== null);
  if (usage.length === 0) return null;
  const id = sourceKey(source);
  const name = boundedText(packMeta['display_name']) ?? roomName;
  const images: ImagePackImage[] = [];
  for (const shortcode of Object.keys(content['images']).sort()) {
    if (images.length >= MAX_IMAGES_PER_PACK) break;
    const raw = content['images'][shortcode];
    if (!isRecord(raw) || !isValidMxcUri(raw['url'])) continue;
    const info = isRecord(raw['info']) ? raw['info'] : {};
    images.push({
      shortcode: shortcode.slice(0, MAX_LABEL_LENGTH),
      url: raw['url'],
      body: typeof raw['body'] === 'string' ? raw['body'] : shortcode,
      mimetype: boundedText(info['mimetype']),
      width: positiveNumber(info['w']),
      height: positiveNumber(info['h']),
      info: { ...info },
      usage,
      packId: id,
    });
  }
  if (images.length === 0) return null;
  return {
    id,
    roomId: source.roomId,
    stateKey: source.stateKey,
    name,
    attribution: boundedText(packMeta['attribution']),
    scope,
    images,
  };
}

function addRoomSource(
  sources: PackSource[],
  roomId: string,
  stateKey: string,
): void {
  const existing = sources.find(
    (source) => source.roomId === roomId && source.stateKey === stateKey,
  );
  if (existing) {
    existing.roomScoped = true;
  } else {
    sources.push({
      roomId,
      stateKey,
      accountUsage: undefined,
      roomScoped: true,
    });
  }
}

function scopeByUsage(
  source: PackSource,
  publisherUsage: readonly ImagePackUsage[],
): ImagePackScopeByUsage {
  const accountSelected = source.accountUsage !== undefined;
  const accountUsage = source.accountUsage ?? publisherUsage;
  const scopeFor = (usage: ImagePackUsage): ImagePackScope | null => {
    if (!publisherUsage.includes(usage)) return null;
    if (accountSelected && accountUsage.includes(usage)) return 'account';
    return source.roomScoped ? 'room' : null;
  };
  return {
    emoticon: scopeFor('emoticon'),
    sticker: scopeFor('sticker'),
  };
}

function enabledUsage(value: unknown): readonly ImagePackUsage[] | null {
  if (!isRecord(value)) return null;
  const configured =
    value[TRINITY_IMAGE_PACK_ENABLED_USAGE] ??
    value[LEGACY_TRINITY_IMAGE_PACK_ENABLED_USAGE];
  if (
    configured === undefined ||
    !Array.isArray(configured) ||
    !configured.every(isImagePackUsage)
  ) {
    return null;
  }
  const usage: ImagePackUsage[] = [];
  if (configured.includes('emoticon')) usage.push('emoticon');
  if (configured.includes('sticker')) usage.push('sticker');
  return usage;
}

/** Bounds new state-key selections without changing their identity. */
export function isSafeImagePackStateKey(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    !/[\u0000-\u001f\u007f]/.test(value) &&
    new TextEncoder().encode(value).length <= MAX_STATE_KEY_BYTES
  );
}

function boundedText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, MAX_LABEL_LENGTH) : null;
}

function positiveNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : null;
}

function sourceKey(source: Pick<PackSource, 'roomId' | 'stateKey'>): string {
  return `${source.roomId}\u0000${source.stateKey}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
