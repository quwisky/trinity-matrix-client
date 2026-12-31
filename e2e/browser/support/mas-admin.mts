import type { APIRequestContext } from '../../fixtures.mts';
import {
  MAS_ADMIN_CLIENT_ID,
  MAS_ADMIN_CLIENT_SECRET,
} from '../../support/homeserver/constants.mjs';
import { issueMasToken, type MasAccount } from '../../support/mas-account.mts';
import { sendWithRetry } from './cs-api.mts';
import { registerMasAdmin } from './mas.mts';
import { serverAccount } from './server-admin.mts';

/** What a server holds about an account. */
interface HeldAccount {
  readonly locked: boolean;
  readonly deactivated: boolean;
}

/** MAS and its Synapse, asked directly instead of through the app. */
export class MasServers {
  private constructor(
    private readonly request: APIRequestContext,
    /** Of a Synapse admin; it doesn't expire. */
    readonly synapseToken: string,
  ) {}

  static async create(
    request: APIRequestContext,
    mas: MasAccount,
    name: string,
  ): Promise<MasServers> {
    const { user } = await registerMasAdmin(mas, name);
    return new MasServers(request, await issueMasToken(user, 'synapse-admin'));
  }

  /** Asks each once: by the time the app says that a change was made, both must show it. */
  async held(
    account: MasAccount,
  ): Promise<{ readonly mas: HeldAccount; readonly synapse: HeldAccount }> {
    const { locked, deactivated } = await this.atSynapse(account);
    return {
      mas: await this.atMas(account),
      synapse: { locked, deactivated },
    };
  }

  atSynapse({ hs, user, serverName }: MasAccount) {
    const headers = { Authorization: `Bearer ${this.synapseToken}` };
    return serverAccount(
      this.request,
      { headers },
      `@${user}:${serverName}`,
      hs,
    );
  }

  /** A token that acts as `account` on a device of its own, as MAS's admins make for bots. */
  async personalToken(account: MasAccount, deviceId: string): Promise<string> {
    const { id } = await this.masUser(account);
    const { data } = await askMas<{
      data: Resource<{ access_token: string }>;
    }>(this.request, account.issuer, 'POST', 'personal-sessions', {
      actor_user_id: id,
      human_name: deviceId,
      scope: `urn:matrix:client:api:* urn:matrix:client:device:${deviceId}`,
    });
    return data.attributes.access_token;
  }

  private async atMas(account: MasAccount): Promise<HeldAccount> {
    const { attributes } = await this.masUser(account);
    return {
      locked: attributes.locked_at !== null,
      deactivated: attributes.deactivated_at !== null,
    };
  }

  private async masUser({ issuer, user }: MasAccount) {
    const { data } = await askMas<{
      data: Resource<{
        locked_at: string | null;
        deactivated_at: string | null;
      }>;
    }>(
      this.request,
      issuer,
      'GET',
      `users/by-username/${encodeURIComponent(user)}`,
    );
    return data;
  }
}

interface Resource<Attributes> {
  readonly id: string;
  readonly attributes: Attributes;
}

/** A sign-up code as MAS holds it. */
interface HeldCode {
  readonly token: string;
  readonly valid: boolean;
  readonly usage_limit: number | null;
  readonly times_used: number;
  readonly created_at: string;
  readonly expires_at: string | null;
  readonly revoked_at: string | null;
}

/** `code` from MAS's own list. */
export async function codeAtMas(
  request: APIRequestContext,
  { issuer }: MasAccount,
  code: string,
): Promise<Resource<HeldCode>> {
  const { data } = await askMas<{ data: Resource<HeldCode>[] }>(
    request,
    issuer,
    'GET',
    `${CODES}?page[last]=100`,
  );
  const held = data.find(({ attributes }) => attributes.token === code);
  if (!held) throw new Error("MAS doesn't list the code");
  return held;
}

/** Without the app, as another admin would. */
export async function revokeAtMas(
  request: APIRequestContext,
  mas: MasAccount,
  code: string,
): Promise<void> {
  const { id } = await codeAtMas(request, mas, code);
  await askMas(request, mas.issuer, 'POST', `${CODES}/${id}/revoke`);
}

const CODES = 'user-registration-tokens';

/** One request to MAS's admin interface, as the stack's own client. */
async function askMas<T>(
  request: APIRequestContext,
  issuer: string,
  method: 'GET' | 'POST',
  path: string,
  data?: object,
): Promise<T> {
  const secret = Buffer.from(
    `${MAS_ADMIN_CLIENT_ID}:${MAS_ADMIN_CLIENT_SECRET}`,
  ).toString('base64');
  // Asked for each time: it expires after a minute.
  const granted = await sendWithRetry('get a token for MAS', () =>
    request.post(`${issuer}oauth2/token`, {
      headers: { Authorization: `Basic ${secret}` },
      form: { grant_type: 'client_credentials', scope: 'urn:mas:admin' },
    }),
  );
  const { access_token } = (await granted.json()) as { access_token: string };
  const answer = await sendWithRetry('ask MAS', () =>
    request.fetch(`${issuer}api/admin/v1/${path}`, {
      method,
      headers: { Authorization: `Bearer ${access_token}` },
      data,
    }),
  );
  return (await answer.json()) as T;
}
