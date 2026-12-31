import { inject } from '@angular/core';
import {
  ServerAdminAccessService,
  ServerAdminError,
} from '@trinity/data-access/server-admin';
import { describeMatrixRequestFailure } from '@trinity/util/matrix';
import { serverAdminTranslator } from '../shared/server-admin-translator';

const REFUSED_PASSWORD = new Set(['M_WEAK_PASSWORD', 'M_PASSWORD_TOO_SHORT']);

/**
 * Why the server refused a password, in the user's language; null when that is not why. Call it
 * in an injection context.
 */
export function passwordRefusal(): (
  error: unknown,
  accountId: string,
) => string | null {
  const access = inject(ServerAdminAccessService);
  const translate = serverAdminTranslator();
  return (error, accountId) => {
    const text = translate();
    const { errcode } = describeMatrixRequestFailure(error).diagnostic;
    const isWeak =
      error instanceof ServerAdminError
        ? error.failure === 'weak-password'
        : errcode !== undefined && REFUSED_PASSWORD.has(errcode);
    if (isWeak) {
      return text('serverAdmin.user.passwordRefused');
    }
    // The admin rights were checked again after the refusal, so they aren't what is missing.
    return errcode === 'M_FORBIDDEN' &&
      access.access().get(accountId) === 'admin'
      ? text('serverAdmin.user.passwordsOff')
      : null;
  };
}
