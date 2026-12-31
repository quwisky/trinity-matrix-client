import { shouldUseHydraForRoomVersion } from 'matrix-js-sdk/lib/utils/roomVersion';
import { splitUserId } from './user-id';
import { visibleName } from './visible-name';

export interface RoomPerson {
  readonly userId: string;
  /** Null when they have none, or one that shows as nothing. */
  readonly displayName: string | null;
  readonly avatarMxc: string | null;
  readonly isInRoom: boolean;
  /** Whether they are from the acting account's server. */
  readonly isLocal: boolean;
}

/** Whether the server can make someone an admin of the room. */
export type Handover =
  | {
      readonly kind: 'possible';
      /** In whose name, as far as can be told. */
      readonly by: RoomPerson;
    }
  | {
      readonly kind: 'elsewhere';
      /** An admin in the room, from another server. */
      readonly ask: RoomPerson;
    }
  | { readonly kind: 'nobody' };

export interface RoomAdmins {
  readonly roomId: string;
  readonly name: string | null;
  readonly alias: string | null;
  /** Those in the room first, then by name. */
  readonly admins: readonly RoomPerson[];
  /** Who can be made one: joined members of the own server who aren't, by name. */
  readonly candidates: readonly RoomPerson[];
  readonly handover: Handover;
}

type Content = Readonly<Record<string, unknown>>;

interface StateEvent {
  readonly type: string;
  readonly stateKey: string;
  readonly sender: unknown;
  readonly content: Content;
}

interface RoomPowers {
  /** People with a power of their own, unlike those with only the default. */
  readonly named: ReadonlyMap<string, number>;
  readonly byDefault: number;
  readonly toChangePermissions: number;
}

const ADMIN_POWER = 100;
/** Later versions ignore a creator named in the content: it is always the sender. */
const VERSIONS_NAMING_THE_CREATOR = /^([1-9]|10)$/;
/** A room's state may name anything; only people can be admins. */
const USER_ID = /^@[^:]*:./;

/** Reads a room's whole state, as the server's admin interface gives it. */
export function toRoomAdmins(
  accountId: string,
  roomId: string,
  state: readonly unknown[],
  nameCollator: Intl.Collator,
): RoomAdmins {
  const events = state.flatMap(toStateEvent);
  const roomEvent = (type: string) =>
    events.find((event) => event.type === type && event.stateKey === '');
  const memberships = new Map(
    events
      .filter(({ type }) => type === 'm.room.member')
      .map(({ stateKey, content }) => [stateKey, content]),
  );
  const powers = toPowers(
    roomEvent('m.room.create'),
    roomEvent('m.room.power_levels')?.content,
  );

  const { server } = splitUserId(accountId);
  const people = [...new Set([...memberships.keys(), ...powers.named.keys()])]
    .filter((key) => USER_ID.test(key))
    .map((userId) => toPerson(userId, memberships.get(userId), server))
    .sort((a, b) => comparePeople(a, b, nameCollator));
  // Default rights are only of use in the room, so they make nobody outside it an admin.
  const isAdmin = ({ userId, isInRoom }: RoomPerson) =>
    (powers.named.get(userId) ?? (isInRoom ? powers.byDefault : 0)) >=
    ADMIN_POWER;
  const admins = people.filter(isAdmin);

  return {
    roomId,
    name: visibleName(roomEvent('m.room.name')?.content['name']),
    alias: text(roomEvent('m.room.canonical_alias')?.content['alias']),
    admins,
    candidates: people.filter(
      (person) => person.isInRoom && person.isLocal && !isAdmin(person),
    ),
    handover: toHandover(admins, powers),
  };
}

function toStateEvent(raw: unknown): StateEvent[] {
  if (!isRecord(raw)) return [];
  const { type, state_key: stateKey, sender, content } = raw;
  return typeof type === 'string' &&
    typeof stateKey === 'string' &&
    isRecord(content)
    ? [{ type, stateKey, sender, content }]
    : [];
}

function toPowers(
  creation: StateEvent | undefined,
  permissions: Content | undefined,
): RoomPowers {
  const users = record(permissions?.['users']);
  const named = new Map(
    Object.entries(users).flatMap(([userId, value]) => {
      const power = wholeNumber(value);
      return power === null ? [] : [[userId, power] as const];
    }),
  );
  for (const [userId, power] of creatorPowers(creation, !!permissions)) {
    named.set(userId, power);
  }
  return {
    named,
    byDefault: wholeNumber(permissions?.['users_default']) ?? 0,
    toChangePermissions:
      wholeNumber(record(permissions?.['events'])['m.room.power_levels']) ??
      wholeNumber(permissions?.['state_default']) ??
      50,
  };
}

/** The powers creators have without being named in the permissions. */
function creatorPowers(
  creation: StateEvent | undefined,
  hasPermissions: boolean,
): readonly (readonly [userId: string, power: number])[] {
  if (!creation) return [];
  const { sender, content } = creation;
  const version = text(content['room_version']) ?? '1';
  const namedCreator = VERSIONS_NAMING_THE_CREATOR.test(version)
    ? text(content['creator'])
    : null;
  const creator = namedCreator ?? text(sender);
  const creators = creator === null ? [] : [creator];

  if (shouldUseHydraForRoomVersion(version)) {
    const additional = content['additional_creators'];
    const all = creators.concat(
      Array.isArray(additional)
        ? additional.filter((userId) => text(userId) !== null)
        : [],
    );
    return all.map((userId) => [userId, Infinity]);
  }
  return hasPermissions ? [] : creators.map((userId) => [userId, ADMIN_POWER]);
}

function toPerson(
  userId: string,
  membership: Content | undefined,
  ownServer: string,
): RoomPerson {
  return {
    userId,
    displayName: visibleName(membership?.['displayname']),
    avatarMxc: text(membership?.['avatar_url']),
    isInRoom: membership?.['membership'] === 'join',
    isLocal: splitUserId(userId).server === ownServer,
  };
}

function comparePeople(
  a: RoomPerson,
  b: RoomPerson,
  nameCollator: Intl.Collator,
): number {
  return (
    Number(b.isInRoom) - Number(a.isInRoom) ||
    nameCollator.compare(
      a.displayName ?? a.userId,
      b.displayName ?? b.userId,
    ) ||
    nameCollator.compare(a.userId, b.userId)
  );
}

/** The server acts in the name of its own member with the most power, whoever that is. */
function toHandover(
  admins: readonly RoomPerson[],
  { named, toChangePermissions }: RoomPowers,
): Handover {
  const powerOf = ({ userId }: RoomPerson) => named.get(userId) ?? 0;
  const inRoom = admins.filter(({ isInRoom }) => isInRoom);
  // The server passes over those with only the default power.
  const own = inRoom.filter(
    ({ userId, isLocal }) => isLocal && named.has(userId),
  );
  const mostPower = Math.max(...own.map(powerOf));
  const by = own.find((person) => powerOf(person) === mostPower);
  if (by && mostPower >= toChangePermissions) return { kind: 'possible', by };

  const ask = inRoom.find(({ isLocal }) => !isLocal);
  return ask ? { kind: 'elsewhere', ask } : { kind: 'nobody' };
}

/** Rooms of old versions may hold a power as text. */
function wholeNumber(value: unknown): number | null {
  if (typeof value === 'string' && /^\s*[+-]?\d+\s*$/.test(value)) {
    return Number(value);
  }
  return Number.isInteger(value) ? (value as number) : null;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null;
}

function record(value: unknown): Content {
  return isRecord(value) ? value : {};
}

function isRecord(value: unknown): value is Content {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
