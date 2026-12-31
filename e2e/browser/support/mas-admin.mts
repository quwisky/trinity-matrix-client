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

  private async atMas({ issuer, user }: MasAccount): Promise<HeldAccount> {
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
    const found = await sendWithRetry('read an account at MAS', () =>
      this.request.get(
        `${issuer}api/admin/v1/users/by-username/${encodeURIComponent(user)}`,
        { headers: { Authorization: `Bearer ${access_token}` } },
      ),
    );
    const { data } = (await found.json()) as {
      data: {
        attributes: { locked_at: string | null; deactivated_at: string | null };
      };
    };
    return {
      locked: data.attributes.locked_at !== null,
      deactivated: data.attributes.deactivated_at !== null,
    };
  }
}
