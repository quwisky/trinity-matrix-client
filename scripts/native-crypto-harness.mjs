/**
 * Shared by the native crypto interop and contract tests: the crate's JSON-lines CLI and the
 * WASM package as two kinds of device with one interface, a tiny homeserver between them, and
 * `covered`, which ties a test case to entries of native/crypto/surface.json.
 *
 * Without cargo on PATH the suites are skipped and say why; in CI (`CI` set) a missing cargo
 * fails instead, so the job cannot pass without running them.
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import * as wasm from '@matrix-org/matrix-sdk-crypto-wasm';
import { nativeDevice } from './native-crypto-harness-native.mjs';
import { wasmDevice } from './native-crypto-harness-wasm.mjs';

export { defined } from './native-crypto-harness-native.mjs';
export { fromWasm, plain } from './native-crypto-harness-wasm.mjs';

const root = resolve(import.meta.dirname, '..');
export const hasCargo = spawnSync('cargo', ['--version']).status === 0;
if (!hasCargo && process.env.CI) {
  throw new Error('The native crypto tests need cargo in CI.');
}
export const skipped = hasCargo ? '' : ' (skipped: cargo is not on PATH)';
if (!hasCargo) {
  console.warn(`native crypto tests${skipped}; install Rust to run them.`);
}

/** Builds the CLI (incrementally) and returns its path, or fails with cargo's output. */
export const buildCli = () => {
  const manifest = resolve(root, 'native/crypto/Cargo.toml');
  const args = ['build', '--locked', '--bin', 'trinity-crypto-cli'];
  const result = spawnSync(
    'cargo',
    [
      ...args,
      '--manifest-path',
      manifest,
      '--message-format=json-render-diagnostics',
    ],
    { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 },
  );
  if (result.status !== 0) {
    throw new Error(
      `cargo build of native/crypto failed:\n${result.stderr.slice(-4000)}`,
    );
  }
  const executable = result.stdout
    .split('\n')
    .filter((line) => line.startsWith('{'))
    .map((line) => JSON.parse(line))
    .find(
      (message) =>
        message.target?.name === 'trinity-crypto-cli' && message.executable,
    )?.executable;
  if (!executable)
    throw new Error('cargo build did not report the trinity-crypto-cli binary');
  return executable;
};

/** Native answer objects (and every object inside one) → the native method that answered. */
const answerOf = new WeakMap();
const claim = (method, node) => {
  if (!node || typeof node !== 'object' || answerOf.has(node)) return;
  answerOf.set(node, method);
  for (const child of Object.values(node)) claim(method, child);
};

/** Per running `both`/`each` step and device: the native calls made, with their results. */
const frames = [];

/**
 * The native methods whose own answers `value` holds: any object a call returned (or that is
 * inside one), or, when `value` is a primitive, the one call of the step that returned it.
 */
const answered = (value, calls = []) => {
  const methods = new Set();
  const seen = new Set();
  const walk = (node) => {
    if (!node || typeof node !== 'object' || seen.has(node)) return;
    seen.add(node);
    const method = answerOf.get(node);
    if (method) methods.add(method);
    for (const child of Object.values(node)) walk(child);
  };
  walk(value);
  if (value === null || typeof value !== 'object') {
    const same = calls.filter((call) => call.result === value);
    if (same.length === 1) methods.add(same[0].method);
  }
  return methods;
};

/** Answers of `both`/`each` → the native methods whose answers they hold. */
const answersOf = new WeakMap();
/** The native methods whose answers reached a comparison in the current `covered` case. */
const comparedCalls = new Set();

/** Runs `run` on each device in turn (native first) and keeps the raw answers. */
const stepOn = async (devices, run, map) => {
  const answers = [];
  const methods = new Set();
  for (const device of devices) {
    const calls = [];
    frames.push(calls);
    let value;
    try {
      value = await run(device);
    } finally {
      frames.splice(frames.indexOf(calls), 1);
    }
    for (const method of answered(value, calls)) methods.add(method);
    answers.push(map(value, device));
  }
  answersOf.set(answers, methods);
  return answers;
};

/** Runs the same step on each device (native first), with each device's own IDs replaced. */
export const both = (devices, run) => stepOn(devices, run, anonymise);

/** Runs the same step on each device (native first) and returns the raw answers. */
export const each = (devices, run) => stepOn(devices, run, (value) => value);

/**
 * Compares the native answer (first) with WASM's, both through `view` (answer, index), and
 * counts every native call whose own answer the compared answers hold. Answers made by
 * `both`/`each`, or holding native answer objects, count; a value computed from an answer
 * does not.
 */
export const expectSame = (answers, step, view = (answer) => answer) => {
  const [native, other] = answers.map((answer, index) => view(answer, index));
  expect(native, step).toEqual(other);
  for (const source of [answers, ...answers]) {
    if (source && typeof source === 'object') {
      for (const method of answersOf.get(source) ?? [])
        comparedCalls.add(method);
    }
  }
  for (const method of answered(answers)) comparedCalls.add(method);
};

const startCli = (executable) => {
  const child = spawn(executable, [], { stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = createInterface({ input: child.stdout })[
    Symbol.asyncIterator
  ]();
  return {
    async call(request) {
      child.stdin.write(`${JSON.stringify(request)}\n`);
      const { value, done } = await lines.next();
      if (done) throw new Error('trinity-crypto-cli exited');
      const response = JSON.parse(value);
      claim(request.method, response);
      for (const calls of frames) {
        calls.push({ method: request.method, result: response.result });
      }
      return response;
    },
    stop: () => child.stdin.end(),
  };
};

const surface = JSON.parse(
  readFileSync(resolve(root, 'native/crypto/surface.json'), 'utf8'),
);

/**
 * A test case for the surface entries it lists (`Class.member`), which
 * scripts/native-crypto-surface.spec.mjs reads statically. The case fails unless the answer of
 * each entry's native method reached a comparison with WASM (`expectSame`, or
 * `expectSameRequests` for the requests the homeserver saw), so neither setup calls nor calls
 * whose answer is dropped count.
 */
export const covered = (entries, title, run, timeout) =>
  it(`${title} [${entries.join(', ')}]`, { timeout }, async () => {
    comparedCalls.clear();
    await run();
    for (const entry of entries) {
      const [owner, member] = entry.split('.');
      const { native } = surface.stateful[owner]?.[member] ?? {};
      expect(
        comparedCalls.has(native),
        `${entry}: the answer of native ${native} is compared with WASM`,
      ).toBe(true);
    }
  });

let counter = 0;

/**
 * Starts the CLI for the enclosing `describe` and returns a factory for devices of either
 * kind, all closed after the suite.
 */
export const useDevices = () => {
  let cli;
  const devices = [];
  beforeAll(async () => {
    await wasm.initAsync();
    cli = startCli(buildCli());
  });
  afterAll(async () => {
    for (const created of devices) await created.close();
    cli?.stop();
  });
  /**
   * `ids` names a device of an existing user, such as a second device; `ids.init` holds the
   * native `init` parameters (a SQLite `storePath` and `storeKey`).
   */
  return async (kind, ids = {}) => {
    const userId = ids.userId ?? `@${kind}${counter++}:localhost`;
    const deviceId = ids.deviceId ?? `${kind.toUpperCase()}${counter}`;
    const created =
      kind === 'native'
        ? await nativeDevice(cli, userId, deviceId, ids.init)
        : await wasmDevice(userId, deviceId);
    devices.push(created);
    return created;
  };
};

/** Values that are kept in a shape; every other leaf becomes its type. */
const LITERAL = new Set([
  'type',
  'event_type',
  'algorithm',
  'algorithms',
  'color',
  'code',
  'reason',
]);

/** Leaves to types (except `LITERAL` fields), keys through `key`, sorted. */
export const shape = (node, key = (name) => name, name = undefined) => {
  if (LITERAL.has(name)) return node;
  if (Array.isArray(node)) return node.map((item) => shape(item, key));
  if (node && typeof node === 'object') {
    return Object.fromEntries(
      Object.entries(node)
        .map(([child, item]) => [key(child), shape(item, key, child)])
        .sort(([a], [b]) => a.localeCompare(b)),
    );
  }
  return node === null ? 'null' : typeof node;
};

/** Replaces what differs between two receivers of the same message: their IDs and keys. */
export const anonymise = (value, receiver) =>
  value === undefined
    ? value
    : JSON.parse(
        JSON.stringify(value)
          .replaceAll(receiver.userId, '<receiver>')
          .replaceAll(receiver.deviceId, '<receiver device>')
          .replaceAll(receiver.identityKeys.ed25519, '<receiver ed25519>')
          .replaceAll(
            receiver.identityKeys.curve25519,
            '<receiver curve25519>',
          ),
      );

export class Homeserver {
  /** User → device ID → signed device keys. */
  deviceKeys = new Map();
  /** User → `{ master_key, self_signing_key, user_signing_key }` as uploaded. */
  crossSigning = new Map();
  oneTimeKeys = new Map();
  inbox = new Map();
  /** The first request of each type a device kind sent, as a shape. */
  shapes = { native: {}, wasm: {} };
  /** markRequestAsSent's answer to the first request of each type a device kind sent. */
  marked = { native: {}, wasm: {} };
  /** The native methods whose answers are in `shapes` and `marked`. */
  answered = new Set();

  constructor(requestShape = () => undefined) {
    this.requestShape = requestShape;
  }

  #respond(device, request) {
    const body = JSON.parse(request.body);
    const { RequestType } = wasm;
    switch (request.type) {
      case RequestType.KeysUpload: {
        if (body.device_keys) {
          this.deviceKeys.set(device.userId, {
            ...this.deviceKeys.get(device.userId),
            [device.deviceId]: body.device_keys,
          });
        }
        const keys = this.#otks(device.userId, device.deviceId);
        keys.push(...Object.entries(body.one_time_keys ?? {}));
        return { one_time_key_counts: { signed_curve25519: keys.length } };
      }
      case RequestType.KeysQuery: {
        const found = Object.keys(body.device_keys).filter(
          (user) => this.deviceKeys.has(user) || this.crossSigning.has(user),
        );
        // A copy: the client must not see later changes to what the server holds.
        const keys = (name, users) =>
          structuredClone(
            Object.fromEntries(
              users
                .filter((user) => this.crossSigning.get(user)?.[name])
                .map((user) => [user, this.crossSigning.get(user)[name]]),
            ),
          );
        return {
          device_keys: structuredClone(
            Object.fromEntries(
              found.map((user) => [user, this.deviceKeys.get(user) ?? {}]),
            ),
          ),
          // As the spec has it, a user's signatures on someone else's master key are visible
          // only to that user.
          master_keys: Object.fromEntries(
            Object.entries(keys('master_key', found)).map(([user, key]) => [
              user,
              {
                ...key,
                signatures: Object.fromEntries(
                  Object.entries(key.signatures ?? {}).filter(([signer]) =>
                    [user, device.userId].includes(signer),
                  ),
                ),
              },
            ]),
          ),
          self_signing_keys: keys('self_signing_key', found),
          // Only the user's own user-signing key is visible.
          user_signing_keys: keys(
            'user_signing_key',
            found.filter((user) => user === device.userId),
          ),
          failures: {},
        };
      }
      case RequestType.KeysClaim: {
        const claimed = {};
        for (const [user, devices] of Object.entries(body.one_time_keys)) {
          for (const target of Object.keys(devices)) {
            const [id, key] = this.#otks(user, target).pop();
            claimed[user] = { ...claimed[user], [target]: { [id]: key } };
          }
        }
        return { one_time_keys: claimed, failures: {} };
      }
      case RequestType.ToDevice: {
        for (const [user, devices] of Object.entries(body.messages)) {
          for (const [target, content] of Object.entries(devices)) {
            // `*`: every device of the user but the sender.
            const targets =
              target === '*'
                ? Object.keys(this.deviceKeys.get(user) ?? {}).filter(
                    (id) => user !== device.userId || id !== device.deviceId,
                  )
                : [target];
            for (const id of targets)
              this.#queue(user, id).push({
                type: request.event_type,
                sender: device.userId,
                content,
              });
          }
        }
        return {};
      }
      case RequestType.SignatureUpload: {
        for (const [user, signed] of Object.entries(body)) {
          for (const [id, object] of Object.entries(signed)) {
            const target =
              this.deviceKeys.get(user)?.[id] ??
              Object.values(this.crossSigning.get(user) ?? {}).find((key) =>
                Object.values(key.keys).includes(id),
              );
            if (!target) throw new Error(`no key ${id} of ${user} to sign`);
            for (const [signer, signatures] of Object.entries(
              object.signatures,
            )) {
              target.signatures ??= {};
              target.signatures[signer] = {
                ...target.signatures[signer],
                ...signatures,
              };
            }
          }
        }
        return { failures: {} };
      }
      case RequestType.RoomMessage:
        return {
          event_id: this.sendRoomEvent(
            device,
            request.room_id,
            request.event_type,
            body,
          ),
        };
      default:
        throw new Error(`unexpected request type ${request.type}`);
    }
  }

  /** Room ID → `{ members, events }`, for in-room verification. */
  rooms = new Map();
  /** `user|device|room` → how many of the room's events that device has received. */
  #cursors = new Map();

  joinRoom(roomId, members) {
    this.rooms.set(roomId, { members, events: [] });
  }

  /** `PUT /rooms/{roomId}/send/{type}`: the new event's ID. */
  sendRoomEvent(device, roomId, type, content) {
    const eventId = `$${randomBytes(18).toString('base64url')}`;
    this.rooms.get(roomId).events.push({
      event_id: eventId,
      type,
      sender: device.userId,
      content,
      origin_server_ts: Date.now(),
    });
    return eventId;
  }

  /**
   * Hands `device` the room events it has not seen (its own included), as a sync would, and
   * returns receiveVerificationEvent's answers.
   */
  async syncRooms(device) {
    const answers = [];
    for (const [roomId, { members, events }] of this.rooms) {
      if (!members.includes(device)) continue;
      const key = `${device.userId}|${device.deviceId}|${roomId}`;
      const from = this.#cursors.get(key) ?? 0;
      this.#cursors.set(key, events.length);
      for (const event of events.slice(from)) {
        const answer = await device.receiveVerificationEvent(
          JSON.stringify(event),
          roomId,
        );
        expect(answer.error, 'receiveVerificationEvent').toBeUndefined();
        answers.push(answer);
      }
    }
    return answers;
  }

  #otks(user, device) {
    const id = `${user}|${device}`;
    if (!this.oneTimeKeys.has(id)) this.oneTimeKeys.set(id, []);
    return this.oneTimeKeys.get(id);
  }

  #queue(user, device) {
    const id = `${user}|${device}`;
    if (!this.inbox.has(id)) this.inbox.set(id, []);
    return this.inbox.get(id);
  }

  /** User → the dehydrated device of `PUT /dehydrated_device`. */
  dehydrated = new Map();
  /** mxc URL → uploaded bytes (base64). */
  media = new Map();

  /** `PUT /dehydrated_device`: publishes its keys as a device of the user. */
  putDehydratedDevice(device, request) {
    const body = JSON.parse(request.body);
    this.dehydrated.set(device.userId, body);
    this.deviceKeys.set(device.userId, {
      ...this.deviceKeys.get(device.userId),
      [body.device_id]: body.device_keys,
    });
    this.#otks(device.userId, body.device_id).push(
      ...Object.entries(body.one_time_keys ?? {}),
    );
    return body.device_id;
  }

  /** `POST /media/upload`: the content URI. */
  upload(base64) {
    const url = `mxc://localhost/${randomBytes(9).toString('base64url')}`;
    this.media.set(url, base64);
    return url;
  }

  /** `/keys/device_signing/upload`: replaces the user's cross-signing keys. */
  uploadSigningKeys(device, request) {
    const body = JSON.parse(request.body);
    this.crossSigning.set(
      device.userId,
      Object.fromEntries(Object.entries(body).filter(([, key]) => key)),
    );
  }

  /** Flips the first character of a stored device signature, as a tampering server would. */
  tamper(user, deviceId, signer, keyId) {
    const signatures = this.deviceKeys.get(user)[deviceId].signatures[signer];
    const signature = signatures[keyId];
    expect(signature, `signature ${keyId} to tamper with`).toBeDefined();
    signatures[keyId] =
      (signature.startsWith('A') ? 'B' : 'A') + signature.slice(1);
  }

  /** Answers `request`, marks it as sent and returns markRequestAsSent's answer. */
  async send(device, request) {
    const first = !(request.type in this.shapes[device.kind]);
    if (first) {
      this.shapes[device.kind][request.type] = this.requestShape(
        request,
        device,
      );
      for (const method of answered(request)) this.answered.add(method);
    }
    const response = this.#respond(device, request);
    // A signature upload returned by a call (not by outgoingRequests) has no ID to mark.
    if (request.id === undefined) return undefined;
    const marked = await device.markRequestAsSent(
      request.id,
      request.type,
      JSON.stringify(response),
    );
    if (first) {
      this.marked[device.kind][request.type] = marked;
      for (const method of answered(marked)) this.answered.add(method);
    }
    return marked;
  }

  /**
   * Compares the requests each device kind sent (the first of each type, by shape) and the
   * answers to marking them as sent, and counts the native calls that made them.
   */
  expectSameRequests() {
    expect(this.shapes.native, 'request shapes').toEqual(this.shapes.wasm);
    expect(this.marked.native, 'markRequestAsSent').toEqual(this.marked.wasm);
    for (const method of this.answered) comparedCalls.add(method);
  }

  async flush(device) {
    for (const request of await device.outgoingRequests())
      await this.send(device, request);
  }

  pending(device) {
    return [...this.#queue(device.userId, device.deviceId)];
  }

  deliver(device, events) {
    this.#queue(device.userId, device.deviceId).push(...events);
  }

  /** Hands `device` its to-device events; `msc4186` passes them as simplified sliding sync. */
  async sync(device, { msc4186 = false } = {}) {
    const events = this.#queue(device.userId, device.deviceId).splice(0);
    const counts = {
      signed_curve25519: this.#otks(device.userId, device.deviceId).length,
    };
    return msc4186
      ? device.receiveSyncChangesMsc4186(JSON.stringify(events), counts)
      : device.receiveSyncChanges(JSON.stringify(events), counts);
  }

  /** The to-device events queued for a device, taken (a dehydrated device's events). */
  take(userId, deviceId) {
    return this.#queue(userId, deviceId).splice(0);
  }
}

/** The result of a call that must not have failed. */
export const result = (answer) => {
  expect(answer.error, JSON.stringify(answer.error)).toBeUndefined();
  return answer.result;
};

/** Creates and uploads `device`'s cross-signing keys and signs its device with them. */
export const bootstrap = async (server, device) => {
  const requests = result(await device.bootstrapCrossSigning(true));
  if (requests.uploadKeysRequest) {
    await server.send(device, requests.uploadKeysRequest);
  }
  server.uploadSigningKeys(device, requests.uploadSigningKeysRequest);
  await server.send(device, requests.uploadSignaturesRequest);
  return requests;
};

/** `/keys/query` for `users` now, as matrix-js-sdk does with `queryKeysForUsers` (setup). */
export const fetchKeys = async (server, device, users) =>
  server.send(device, result(await device.queryKeysForUsers(users)));

export const shareKey = async (
  server,
  sender,
  users,
  roomId,
  sharingStrategy,
) => {
  for (const share of await sender.shareRoomKey(
    roomId,
    users,
    sharingStrategy,
  )) {
    await server.send(sender, share);
  }
};

/** Everyone publishes keys and tracks everyone; `sender` claims keys and shares a room key. */
export const shareRoom = async (server, sender, receivers, roomId) => {
  const everyone = [sender, ...receivers];
  const users = everyone.map(({ userId }) => userId);
  for (const device of everyone) await server.flush(device);
  for (const device of everyone) {
    await device.updateTrackedUsers(users);
    await server.flush(device);
  }
  const claim = await sender.getMissingSessions(
    receivers.map(({ userId }) => userId),
  );
  expect(claim?.type).toBe(wasm.RequestType.KeysClaim);
  await server.send(sender, claim);
  await shareKey(server, sender, users, roomId);
};

export const roomEvent = (sender, roomId, content) =>
  JSON.stringify({
    type: 'm.room.encrypted',
    event_id: `$${Math.random().toString(36).slice(2)}:localhost`,
    sender: sender.userId,
    origin_server_ts: Date.now(),
    room_id: roomId,
    content: JSON.parse(content),
  });
