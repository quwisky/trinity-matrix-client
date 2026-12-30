import {
  ChangeNotSentError,
  ServerAdminError,
} from '@trinity/data-access/server-admin';
import {
  describeMatrixRequestFailure,
  matrixRequestErrorHandling,
} from '@trinity/util/matrix';
import { serverAdminTranslator } from './server-admin-translator';

/** Whether the server has no such list or action. */
export function isUnsupported(error: unknown): boolean {
  return error instanceof ServerAdminError && error.failure === 'unsupported';
}

export function isNotFound(error: unknown): boolean {
  return error instanceof ServerAdminError && error.failure === 'not-found';
}

/**
 * Whether the server itself said no. Any other failure, a proxy's error page included, leaves
 * open whether it did what it was asked.
 */
export function isRefusal(error: unknown): boolean {
  if (error instanceof ServerAdminError) return true;
  const { errcode, httpStatus = 0 } =
    describeMatrixRequestFailure(error).diagnostic;
  return errcode !== undefined && httpStatus >= 400 && httpStatus < 500;
}

/** Whether the server may have done what failed: it was sent, and not refused. */
export function isUncertain(error: unknown): boolean {
  return !(error instanceof ChangeNotSentError) && !isRefusal(error);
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
