import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { HomeserverSessionDescriptor } from './session.mts';

/** The seeded account on the opt-in MAS stack (TRINITY_E2E_MAS=1). */
export type MasAccount = NonNullable<HomeserverSessionDescriptor['mas']>;

const exec = promisify(execFile);

/**
 * A fresh account on the MAS stack, for a journey that consumes it. Seeded the way start.mjs
 * seeds the shared one: through MAS's CLI in its container (`container_name` in
 * e2e/support/homeserver/mas/docker-compose.yml).
 */
export async function registerMasUser(
  account: MasAccount,
  user: string,
): Promise<MasAccount> {
  const pass = `${user}-pass`;
  await exec('docker', [
    'exec',
    'trinity-e2e-mas',
    'mas-cli',
    'manage',
    'register-user',
    '--yes',
    '--ignore-password-complexity',
    '--password',
    pass,
    user,
  ]);
  await masSettled();
  return { ...account, user, pass };
}

/** {@link registerMasUser}, for somebody MAS lets ask for admin rights. */
export async function registerMasAdmin(
  account: MasAccount,
  user: string,
): Promise<MasAccount> {
  const admin = await registerMasUser(account, user);
  await exec('docker', [
    'exec',
    'trinity-e2e-mas',
    'mas-cli',
    'manage',
    'promote-admin',
    user,
  ]);
  return admin;
}

/**
 * An access token for a new device of `user`, one that doesn't expire, from MAS's CLI. With
 * `synapse-admin`, for somebody from {@link registerMasAdmin}, Synapse's admin interface takes it.
 */
export async function issueMasToken(
  user: string,
  rights?: 'synapse-admin',
): Promise<string> {
  const { stdout, stderr } = await exec('docker', [
    'exec',
    'trinity-e2e-mas',
    'mas-cli',
    'manage',
    'issue-compatibility-token',
    ...(rights ? ['--yes-i-want-to-grant-synapse-admin-privileges'] : []),
    user,
  ]);
  const token = /mct_[A-Za-z0-9_]+/.exec(`${stdout}\n${stderr}`)?.[0];
  if (!token) throw new Error('MAS issued no compatibility token');
  return token;
}

/**
 * Resolve once MAS has no provisioning or device sync left to run, so that Synapse has the
 * devices MAS wants it to have. Locking, unlocking and ending a session queue them, and so does
 * register-user: the sync deletes every homeserver device MAS has no session for, so one that
 * lands while `mas-cli manage issue-compatibility-token` is between creating its device
 * and committing its session deletes that device, and the token is "not active".
 */
export async function masSettled(): Promise<void> {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const { stdout } = await exec('docker', [
      'exec',
      'trinity-e2e-mas-db',
      'psql',
      '-U',
      'mas',
      '-d',
      'mas',
      '-tAc',
      // MAS 1.26's job queue (crates/storage-pg/migrations/*queue_job*.sql). Re-check the
      // queue names and statuses on a MAS upgrade: a renamed one would make this count 0.
      "SELECT count(*) FROM queue_jobs WHERE queue_name IN ('provision-user', 'sync-devices') AND status IN ('available', 'scheduled', 'running')",
    ]);
    if (stdout.trim() === '0') return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error('MAS did not finish telling Synapse in 30 s');
}
