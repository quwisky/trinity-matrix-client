import {
  expect,
  testResourceId,
  type APIRequestContext,
  type Page,
} from '../../fixtures.mts';
import { registerUser } from '../../support/account.mts';
import {
  homeserverSession,
  type HomeserverSession,
} from '../../support/app.mts';

/** Turn on Settings › Server › Server administration; the Server section must be open. */
export async function turnOnServerAdmin(page: Page): Promise<void> {
  const toggle = page.getByTestId('server-admin-switch').getByRole('switch');
  await toggle.click();
  await expect(toggle).toBeChecked();
}

/** Register a throwaway account that is an admin on the running homeserver. */
export async function registerServerAdmin(
  request: APIRequestContext,
  suffix: string,
): Promise<HomeserverSession> {
  const user = `server-admin-${suffix}-${testResourceId('run')}`;
  const pass = `${user}-pass`;
  await registerUser(request, user, pass, true);
  return { ...homeserverSession(), user, pass };
}
