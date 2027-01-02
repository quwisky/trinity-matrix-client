import {
  MatrixError,
  Method,
  type MatrixClient,
  type MatrixEvent,
} from 'matrix-js-sdk';

/** The SDK types account data by known event types, and most of ours are not among them. */
interface AccountDataClient {
  getAccountData(type: string): MatrixEvent | undefined;
  setAccountDataRaw(type: string, content: object): Promise<unknown>;
}

function accountData(client: MatrixClient): AccountDataClient {
  return client as unknown as AccountDataClient;
}

/** The content sync delivered last, or undefined. */
export function syncedAccountData(client: MatrixClient, type: string): unknown {
  return accountData(client).getAccountData(type)?.getContent();
}

/** The server's copy, which another device may have changed since the last sync; or undefined. */
export async function serverAccountData(
  client: MatrixClient,
  type: string,
): Promise<unknown> {
  const userId = client.getUserId();
  if (!userId) throw new Error(`Account data ${type}: not signed in`);
  try {
    return await client.http.authedRequest<unknown>(
      Method.Get,
      `/user/${encodeURIComponent(userId)}/account_data/${encodeURIComponent(type)}`,
    );
  } catch (error) {
    if (error instanceof MatrixError && error.errcode === 'M_NOT_FOUND') {
      return undefined;
    }
    throw error;
  }
}

/** Raw, because the SDK's `setAccountData` compares first and fails on maps without a prototype. */
export async function writeAccountData(
  client: MatrixClient,
  type: string,
  content: object,
): Promise<void> {
  await accountData(client).setAccountDataRaw(type, content);
}

/**
 * Writes what `change` makes of the server's copy, and answers with the content to show: that
 * one, or another device's that sync delivered meanwhile. If that was written before ours, sync
 * soon delivers ours; if after, it delivers nothing more, and ours would stay on screen.
 *
 * Account data has no compare-and-set: reading just before the write only narrows the window in
 * which another device's write is overwritten.
 */
export async function updateAccountData(
  client: MatrixClient,
  type: string,
  change: (stored: unknown) => object,
): Promise<unknown> {
  const stored = await serverAccountData(client, type);
  const before = accountData(client).getAccountData(type);
  const next = change(stored);
  await writeAccountData(client, type, next);
  const after = accountData(client).getAccountData(type);
  // Sync may also have been behind and have delivered only what was read above.
  const isAnotherDevices =
    after !== undefined &&
    after !== before &&
    JSON.stringify(after.getContent()) !== JSON.stringify(stored);
  return isAnotherDevices ? after.getContent() : next;
}
