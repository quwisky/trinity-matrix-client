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
    const headers = await this.masHeaders(account);
    const { id } = await this.masUser(account, headers);
    const made = await sendWithRetry('make a personal session at MAS', () =>
      this.request.post(`${account.issuer}api/admin/v1/personal-sessions`, {
        headers,
        data: {
          actor_user_id: id,
          human_name: deviceId,
          scope: `urn:matrix:client:api:* urn:matrix:client:device:${deviceId}`,
        },
      }),
    );
    const { data } = (await made.json()) as {
      data: { attributes: { access_token: string } };
    };
    return data.attributes.access_token;
  }

  private async atMas(account: MasAccount): Promise<HeldAccount> {
    const { attributes } = await this.masUser(
      account,
      await this.masHeaders(account),
    );
    return {
      locked: attributes.locked_at !== null,
      deactivated: attributes.deactivated_at !== null,
    };
  }

  private async masHeaders({ issuer }: MasAccount) {
    const secret = Buffer.from(
      `${MAS_ADMIN_CLIENT_ID}:${MAS_ADMIN_CLIENT_SECRET}`,
    ).toString('base64');
    // Asked for each time: it expires after a minute.
    const granted = await sendWithRetry('get a token for MAS', () =>
      this.request.post(`${issuer}oauth2/token`, {
        headers: { Authorization: `Basic ${secret}` },
        form: { grant_type: 'client_credentials', scope: 'urn:mas:admin' },
      }),
    );
    const { access_token } = (await granted.json()) as { access_token: string };
    return { Authorization: `Bearer ${access_token}` };
  }

  private async masUser(
    { issuer, user }: MasAccount,
    headers: { readonly Authorization: string },
  ) {
    const found = await sendWithRetry('read an account at MAS', () =>
      this.request.get(
        `${issuer}api/admin/v1/users/by-username/${encodeURIComponent(user)}`,
        { headers },
      ),
    );
    const { data } = (await found.json()) as {
      data: {
        id: string;
        attributes: { locked_at: string | null; deactivated_at: string | null };
      };
    };
    return data;
  }
}
