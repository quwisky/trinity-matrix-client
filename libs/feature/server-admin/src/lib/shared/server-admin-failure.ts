import { ServerAdminError } from '@trinity/data-access/server-admin';
import { matrixRequestErrorHandling } from '@trinity/util/matrix';
import { serverAdminTranslator } from './server-admin-translator';

/** Whether the server has no such list or action. */
export function isUnsupported(error: unknown): boolean {
  return error instanceof ServerAdminError && error.failure === 'unsupported';
}

export function isNotFound(error: unknown): boolean {
  return error instanceof ServerAdminError && error.failure === 'not-found';
}

/**
 * Logs why something could not load and returns it in the user's language. `operation` goes to
 * the log, so it holds no ID. Call it in an injection context.
 */
export function loadFailureReporter(): (
  error: unknown,
  operation: string,
  fallbackKey: string,
) => string {
  const translate = serverAdminTranslator();
  return (error, operation, fallbackKey) => {
    const text = translate();
    const handling = matrixRequestErrorHandling(
      operation,
      text,
      text(fallbackKey),
    );
    handling.reportError(error);
    return handling.formatError(error);
  };
}
