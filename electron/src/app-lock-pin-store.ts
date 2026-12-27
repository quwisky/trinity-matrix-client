/**
 * The main-only PIN store: {@link PinVerifier} with its encrypted record file, clock and
 * status. The pure rules it applies live in `./app-lock-pin`. Only an `import type` of
 * `electron`, so it runs in plain Node tests.
 * Nothing here logs, and no error or outcome carries the PIN, its hash or its salt.
 */
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import { uptime } from 'node:os';
import type { SafeStorage } from 'electron';
import {
  checkPin,
  createPinRecord,
  decodePinRecord,
  encodePinRecord,
  isValidPin,
  nextAttemptAt,
  type PinCheck,
  type PinClock,
  type PinRecord,
  type ScryptParams,
} from './app-lock-pin';
import {
  atomicWriteFile,
  secureStorageUsable,
  tempFilesOf,
} from './secure-store';

/** The verifier record's file in `userData`; main-only, never in the secure-store map. */
export const PIN_FILE_NAME = 'app-lock.bin';

/**
 * File access, injectable so tests never touch disk. `read` returns null only for ENOENT;
 * `remove` also takes any temp file an interrupted write left beside the record.
 */
export interface PinFileIo {
  read(path: string): string | null;
  write(path: string, data: string): void;
  remove(path: string): void;
}

function removeRecord(file: string): void {
  fs.rmSync(file, { force: true });
  let temps: string[];
  try {
    temps = tempFilesOf(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  for (const temp of temps) fs.rmSync(temp, { force: true });
}

const defaultIo: PinFileIo = {
  read(file) {
    try {
      return fs.readFileSync(file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  },
  // Temp file, fsync and rename, mode 0600: a crash leaves the old record or the new one.
  write: (file, data) => atomicWriteFile(file, data),
  // A crash between the temp write and the rename leaves ciphertext the reset must take.
  remove: (file) => removeRecord(file),
};

/**
 * Wall-clock time and seconds since boot. `os.uptime()` is libuv's `uv_uptime`, which
 * counts from boot and keeps counting through sleep on every desktop: on macOS it is now
 * minus `kern.boottime` (XNU moves boottime with any wall-clock change, so setting the
 * clock does not move it), on Linux `/proc/uptime` (CLOCK_BOOTTIME, suspend included) and
 * on Windows `GetTickCount64` (sleep and hibernation included). `process.uptime()` counts
 * from this process's start and `performance.now()` stops during sleep on macOS, so
 * neither can carry a wait across a restart or a night's sleep.
 */
const systemClock = (): PinClock => ({
  nowMs: Date.now(),
  uptimeS: uptime(),
  bootId: readBootId(),
});

/**
 * The kernel's own id for this boot. Windows documents none, and its `BootId` registry value
 * is not tied to `GetTickCount64`, which keeps counting through a fast startup.
 */
function readBootId(): string | null {
  try {
    if (process.platform === 'linux') {
      const id = fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8');
      return id.trim() || null;
    }
    if (process.platform === 'darwin') {
      const id = execFileSync(
        '/usr/sbin/sysctl',
        ['-n', 'kern.bootsessionuuid'],
        {
          encoding: 'utf8',
          timeout: 2000,
          stdio: ['ignore', 'pipe', 'ignore'],
        },
      );
      return id.trim() || null;
    }
  } catch {
    // Unknown: the wait then goes by uptime alone.
  }
  return null;
}

export type PinStatus =
  | {
      readonly kind: 'ready';
      readonly set: boolean;
      readonly nextAttemptAt: number | null;
    }
  | { readonly kind: 'unavailable' }
  /** No usable encryption and no PIN file: this host cannot keep a PIN, and none was kept. */
  | { readonly kind: 'not-supported' };

export interface PinVerifierDeps {
  readonly safeStorage: SafeStorage;
  readonly file: string;
  readonly io?: PinFileIo;
  readonly clock?: () => PinClock;
  readonly params?: ScryptParams;
}

const UNAVAILABLE = { kind: 'unavailable' } as const;
const NO_STORE = { kind: 'not-supported' } as const;

/**
 * The desktop Trinity PIN: one record, encrypted with safeStorage, read and written by
 * the main process only. A record that exists but cannot be read is `unavailable`, never
 * "no PIN": treating it as absent would let a damaged file open the lock, and setting a
 * new PIN over it would skip the full reset, so `set` refuses it. Only {@link clear} removes
 * it: the full reset, turning the lock off, and Settings, which the renderer allows only
 * while App lock is readably off or after a fresh system-prompt check (`AppLockService`
 * `clearUnreadablePin` and `changePin`). Without usable
 * encryption (none at all, or Linux without a keyring) and with no file, there is no PIN store
 * (`not-supported`), so a lock that cannot be read does not ask for a PIN never set. A record
 * already saved under Linux's fixed key still opens the lock, but no new PIN is set there.
 *
 * `set` and `verify` run one at a time, and each saves its record before it answers, so
 * two quick submits cannot both pass a wait and a crash cannot forget a failure.
 */
export class PinVerifier {
  private readonly io: PinFileIo;
  private readonly clock: () => PinClock;
  /** Bumped by {@link clear}: work requested before a reset never writes after it. */
  private generation = 0;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: PinVerifierDeps) {
    this.io = deps.io ?? defaultIo;
    this.clock = deps.clock ?? systemClock;
  }

  async status(): Promise<PinStatus> {
    const generation = this.generation;
    const encrypts = await this.encrypts();
    const stored = await this.read();
    // A reset landed while the keyring answered: report what it left.
    if (generation !== this.generation) return this.status();
    if (stored === 'unreadable') return UNAVAILABLE;
    if (stored === null)
      return encrypts
        ? { kind: 'ready', set: false, nextAttemptAt: null }
        : NO_STORE;
    const { record } = stored;
    try {
      return {
        kind: 'ready',
        set: true,
        nextAttemptAt: nextAttemptAt(record, this.clock()),
      };
    } catch {
      return UNAVAILABLE;
    }
  }

  set(pin: unknown): Promise<'completed' | 'invalid' | 'unavailable'> {
    // Taken at request time: a set asked for before a reset never lands after it, even
    // when it waited in the queue until the reset had run.
    const generation = this.generation;
    return this.serial(async () => {
      if (!isValidPin(pin)) return 'invalid';
      if (!(await this.encrypts()) || generation !== this.generation)
        return 'unavailable';
      if ((await this.read()) === 'unreadable') return 'unavailable';
      let record: PinRecord;
      try {
        record = await createPinRecord(pin, this.deps.params);
      } catch {
        return 'unavailable';
      }
      return (await this.write(record, generation))
        ? 'completed'
        : 'unavailable';
    });
  }

  verify(pin: unknown): Promise<PinCheck | { readonly kind: 'unavailable' }> {
    const generation = this.generation;
    return this.serial(async () => {
      if (generation !== this.generation) return UNAVAILABLE;
      const stored = await this.read();
      if (stored === null || stored === 'unreadable') return UNAVAILABLE;
      const { record, stale } = stored;
      let result: Awaited<ReturnType<typeof checkPin>>;
      try {
        result = await checkPin(record, pin, this.clock());
      } catch {
        return UNAVAILABLE;
      }
      if (generation !== this.generation) return UNAVAILABLE;
      // An attempt the record cannot keep is not answered: a failure must be counted.
      if (result.record !== record) {
        if (!(await this.write(result.record, generation))) return UNAVAILABLE;
      } else if (stale) {
        // The old ciphertext still opens, so a failed re-encryption changes nothing.
        await this.write(record, generation);
      }
      return result.check;
    });
  }

  /** Remove the record, readable or not; the way past a damaged file (see the class doc). */
  clear(): 'completed' | 'unavailable' {
    this.generation += 1;
    try {
      this.io.remove(this.deps.file);
      return 'completed';
    } catch {
      return 'unavailable';
    }
  }

  private encrypts(): Promise<boolean> {
    return secureStorageUsable(this.deps.safeStorage).catch(() => false);
  }

  /** `stale`: encrypted under a key safeStorage asks to replace, such as the sync API's. */
  private async read(): Promise<
    | { readonly record: PinRecord; readonly stale: boolean }
    | null
    | 'unreadable'
  > {
    let stored: string | null;
    try {
      stored = this.io.read(this.deps.file);
    } catch {
      return 'unreadable';
    }
    if (stored === null) return null;
    try {
      const { result, shouldReEncrypt } =
        await this.deps.safeStorage.decryptStringAsync(
          Buffer.from(stored, 'base64'),
        );
      const record = decodePinRecord(result);
      return record ? { record, stale: shouldReEncrypt } : 'unreadable';
    } catch {
      return 'unreadable';
    }
  }

  /** Saves `record` unless a reset has run since `generation` was taken. */
  private async write(record: PinRecord, generation: number): Promise<boolean> {
    try {
      const cipher = await this.deps.safeStorage.encryptStringAsync(
        encodePinRecord(record),
      );
      if (generation !== this.generation) return false;
      this.io.write(this.deps.file, cipher.toString('base64'));
      return true;
    } catch {
      return false;
    }
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work, work);
    this.queue = next.catch(() => undefined);
    return next;
  }
}
