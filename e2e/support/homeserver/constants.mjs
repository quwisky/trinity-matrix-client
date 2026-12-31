// Addresses and credentials of the disposable e2e homeserver stack, shared by the driver
// (start.mjs), the adapters and the specs (re-exported from start.mjs).

/** The stack's ports at TRINITY_E2E_PORT_OFFSET=0, which Docker, MAS and mobile always use. */
const BASE_PORTS = {
  homeserver: 8008,
  secondary: 8009,
  tls: 8448,
  identity: 8452,
  sydent: 8090,
  dex: 5556,
  mailpit: 8025,
  smtp: 1025,
  linkPreview: 8080,
  masHomeserver: 8450,
  masIssuer: 8451,
};
/**
 * TRINITY_E2E_PORT_OFFSET, added to every port of the native stack so stacks from several
 * checkouts can run at once. Unset or empty is 0. Multiples of 100 below 7000 only: no two
 * of them differ by a gap between base ports (7000 is 8025 − 1025), and the stack stays
 * below the ephemeral range.
 */
export function resolvePortOffset(env = process.env) {
  const value = env.TRINITY_E2E_PORT_OFFSET ?? '';
  if (value === '') return 0;
  const offset = Number(value);
  if (!/^\d+$/.test(value) || offset % 100 !== 0 || offset >= 7000) {
    throw new Error(
      `Invalid TRINITY_E2E_PORT_OFFSET "${value}"; expected a multiple of 100 from 0 to 6900`,
    );
  }
  return offset;
}

export const PORT_OFFSET = resolvePortOffset();
export const PORTS = Object.fromEntries(
  Object.entries(BASE_PORTS).map(([name, port]) => [name, port + PORT_OFFSET]),
);

/** Shift every `:<base port>` in a committed config to its offset port. */
export function offsetPorts(text, offset = PORT_OFFSET) {
  if (offset === 0) return text;
  const base = new Set(Object.values(BASE_PORTS));
  return text.replace(/:(\d{4})\b/g, (match, port) =>
    base.has(Number(port)) ? `:${Number(port) + offset}` : match,
  );
}

export const HOMESERVER_HTTP = `http://localhost:${PORTS.homeserver}`;
export const SECONDARY_HTTP = `http://localhost:${PORTS.secondary}`;
export const HS_TLS = `https://localhost:${PORTS.tls}`;
/** The second server for the app, which only talks to `https:` ones. Caddy's port is fixed. */
export const SECONDARY_TLS = 'https://localhost:9448';
export const SERVER_NAME = 'localhost';
export const REGISTRATION_SHARED_SECRET = 'trinity-e2e-shared-secret';

// Test credentials the verify-sas runner logs in with on both contexts.
export const TEST_USER = process.env.TRINITY_USER ?? 'verify-e2e';
export const TEST_PASS = process.env.TRINITY_PASS ?? 'verify-e2e-pass-123';

// The Dex-backed SSO account. It has no Matrix password by construction — the
// homeserver creates it on the first SSO round-trip — which is exactly what the specs
// need it for.
// These must match e2e/support/homeserver/dex.yaml.
export const DEX_ISSUER = `http://localhost:${PORTS.dex}/dex`;

// Mailpit's HTTP API, where the specs read the mail the homeserver sends. Synapse reaches
// its SMTP listener on PORTS.smtp (see synapse/adapter.mjs).
export const MAILPIT_HTTP = `http://127.0.0.1:${PORTS.mailpit}`;
// Sydent, the identity server of the Synapse stack, behind Caddy's TLS. The browser and
// Synapse both use this URL; Sydent itself listens on 127.0.0.1:PORTS.sydent (see sydent/).
export const IDENTITY_SERVER_URL = `https://localhost:${PORTS.identity}`;
export const SSO_EMAIL = 'sso-e2e@trinity.test';
export const SSO_PASS = 'sso-e2e-pass-123';
/**
 * Localpart the homeserver derives from the Dex identity: Synapse via
 * `localpart_template`, Tuwunel via `userid_claims = ["email"]`.
 */
export const SSO_USER = 'sso-e2e';

// A second Dex identity, reserved for the recovery-reset spec. It is the only SSO spec
// that leaves permanent state on its account (a cross-signing master key and a key-backup
// version, neither removable), and its assertions are all "this did not change" — which
// only means anything on an account no other worker is touching. Dex's static user list
// is fixed at container start, so this is the finest isolation available: see dex.yaml.
export const SSO_RESET_EMAIL = 'sso-reset-e2e@trinity.test';
export const SSO_RESET_USER = 'sso-reset-e2e';

// A third Dex identity, which the account-deletion journey deletes on the homeserver. A
// deleted Matrix ID is never released, so no other spec may use it.
export const SSO_DELETE_EMAIL = 'sso-delete-e2e@trinity.test';
export const SSO_DELETE_USER = 'sso-delete-e2e';

// The opt-in MAS stack (TRINITY_E2E_MAS=1, see mas/). Must match mas/mas.yaml and the
// Caddyfile. The account is seeded through MAS's CLI; Synapse never sees a password.
export const MAS_HS_TLS = `https://localhost:${PORTS.masHomeserver}`;
export const MAS_SERVER_NAME = `localhost:${PORTS.masHomeserver}`;
export const MAS_ISSUER = `https://localhost:${PORTS.masIssuer}/`;
export const MAS_SHARED_SECRET = 'trinity-e2e-mas-shared-secret';
// A client MAS lets use its admin interface without a person, for the journeys' own questions.
export const MAS_ADMIN_CLIENT_ID = '01J00000000000000000000E2E';
export const MAS_ADMIN_CLIENT_SECRET = 'trinity-e2e-admin-secret';
export const MAS_USER = 'mas-e2e';
export const MAS_PASS = 'mas-e2e-pass-123';

// The opt-in call stack (TRINITY_E2E_CALLS=1, see calls/). Fixed like the rest of the Docker
// stack. LiveKit's signalling goes through Caddy's TLS (the URL clients get from
// lk-jwt-service); lk-jwt-service's own listener is published only for readiness.
export const LIVEKIT_TLS = 'wss://localhost:7443';
export const LK_JWT_HTTP = 'http://127.0.0.1:6080';
