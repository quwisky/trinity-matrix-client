import {
  ConnectionError,
  HTTPError,
  isMatrixRequestAbortError,
  MatrixError,
} from './transient-errors';

/**
 * The error codes of a locked and of a suspended account. matrix-js-sdk names neither.
 * A locked account gets `401` with `soft_logout: true` from every endpoint but logout, and
 * keeps its session. A suspended one gets `403` on the actions it may not take.
 */
export const M_USER_LOCKED = 'M_USER_LOCKED';
export const M_USER_SUSPENDED = 'M_USER_SUSPENDED';

/** Whether the homeserver refused the request because the account is suspended. */
export function isAccountSuspended(error: unknown): boolean {
  return (error as { errcode?: unknown } | null)?.errcode === M_USER_SUSPENDED;
}

/** Stable failure groups used for user messages and privacy-safe diagnostics. */
export type MatrixRequestFailureKind =
  | 'network'
  | 'timeout'
  | 'authentication'
  | 'permission'
  | 'rate-limit'
  | 'server'
  | 'http'
  | 'unexpected';

/** Allowlisted metadata that is safe to write to a diagnostic log. */
export interface MatrixRequestFailureMetadata {
  kind: MatrixRequestFailureKind;
  httpStatus?: number;
  errcode?: string;
  retryAfterMs?: number;
  errorName?: string;
}

/** A `common` key for a failure every screen words the same way. */
export type MatrixRequestFailureKey =
  `requestFailure.${'timeout' | 'sessionExpired' | 'sessionRefresh' | 'network' | 'permission' | 'rateLimited' | 'rateLimitedSeconds' | 'server' | 'accountLocked' | 'accountSuspended'}`;

/** A request failure paired with privacy-safe diagnostic metadata. */
export interface MatrixRequestFailure {
  kind: MatrixRequestFailureKind;
  /** Null when only the caller can word it: an `http` or `unexpected` failure. */
  messageKey: MatrixRequestFailureKey | null;
  messageParams?: { readonly seconds: number };
  diagnostic: MatrixRequestFailureMetadata;
}

/** Translates a `common` key, or a key of the feature that passes its translator in. */
export type MatrixRequestFailureTranslate = (
  key: string,
  params?: Readonly<Record<string, unknown>>,
) => string;

/** Diagnostic context plus allowlisted failure metadata. */
export interface MatrixRequestFailureDiagnostic extends MatrixRequestFailureMetadata {
  operation: string;
}

/** Sink used by {@link reportMatrixRequestFailure}; injectable for tests. */
export type MatrixRequestFailureLogger = (
  message: string,
  diagnostic: MatrixRequestFailureDiagnostic,
) => void;

/** Structural error hooks accepted by request-state helpers such as `runWithBusy`. */
export interface MatrixRequestErrorHandling {
  formatError: (error: unknown) => string;
  reportError: (error: unknown) => void;
}

const TOKEN_ERRORS = new Set(['M_UNKNOWN_TOKEN', 'M_MISSING_TOKEN']);
const MAX_RETRY_AFTER_MS = 24 * 60 * 60 * 1000;
const MATRIX_ERRCODE = /^[A-Z][A-Z0-9_.-]{0,127}$/;
const ERROR_NAME = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;

function hasErrorName(error: unknown, name: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    error.name === name
  );
}

function safeHttpStatus(value: unknown): number | undefined {
  return Number.isInteger(value) && Number(value) >= 100 && Number(value) <= 599
    ? Number(value)
    : undefined;
}

function safeErrcode(value: unknown): string | undefined {
  return typeof value === 'string' && MATRIX_ERRCODE.test(value)
    ? value
    : undefined;
}

function retryAfterMs(error: HTTPError): number | undefined {
  if (!error.isRateLimitError()) return undefined;
  try {
    const delay = error.getRetryAfterMs();
    return delay !== null &&
      Number.isFinite(delay) &&
      delay >= 0 &&
      delay <= MAX_RETRY_AFTER_MS
      ? delay
      : undefined;
  } catch {
    return undefined;
  }
}

function isTimeout(error: unknown): boolean {
  if (isMatrixRequestAbortError(error)) return true;
  if (!(error instanceof Error)) return false;
  return (
    error.name === 'TimeoutError' ||
    (error instanceof ConnectionError &&
      /timed?\s*out|timeout/i.test(error.message))
  );
}

function failure(
  kind: MatrixRequestFailureKind,
  messageKey: MatrixRequestFailureKey | null,
  error: unknown,
  extra: Partial<MatrixRequestFailureMetadata> = {},
  messageParams?: { readonly seconds: number },
): MatrixRequestFailure {
  const diagnostic: MatrixRequestFailureMetadata = { kind, ...extra };
  if (kind === 'unexpected' && error instanceof Error) {
    diagnostic.errorName = ERROR_NAME.test(error.name) ? error.name : 'Error';
  }
  return {
    kind,
    messageKey,
    ...(messageParams ? { messageParams } : {}),
    diagnostic,
  };
}

/**
 * Group Matrix SDK and browser request errors and name the shared message for each.
 * Raw HTTP/Matrix messages are deliberately not returned because they can contain
 * request URLs, server response bodies, or other sensitive details.
 */
export function describeMatrixRequestFailure(
  error: unknown,
): MatrixRequestFailure {
  if (isTimeout(error)) {
    return failure('timeout', 'requestFailure.timeout', error);
  }

  if (hasErrorName(error, 'TokenRefreshLogoutError')) {
    return failure('authentication', 'requestFailure.sessionExpired', error);
  }

  if (hasErrorName(error, 'TokenRefreshError')) {
    return failure('network', 'requestFailure.sessionRefresh', error);
  }

  if (error instanceof ConnectionError) {
    return failure('network', 'requestFailure.network', error);
  }

  if (error instanceof HTTPError) {
    const httpStatus = safeHttpStatus(error.httpStatus);
    const errcode =
      error instanceof MatrixError ? safeErrcode(error.errcode) : undefined;
    const metadata = {
      ...(httpStatus !== undefined ? { httpStatus } : {}),
      ...(errcode ? { errcode } : {}),
    };

    // Matrix also uses HTTP 401 for interactive-auth challenges. Only token-specific
    // errcodes mean the current login has expired.
    if (errcode && TOKEN_ERRORS.has(errcode)) {
      return failure(
        'authentication',
        'requestFailure.sessionExpired',
        error,
        metadata,
      );
    }
    // Not `authentication`: a locked account's session is still valid.
    if (errcode === M_USER_LOCKED) {
      return failure(
        'permission',
        'requestFailure.accountLocked',
        error,
        metadata,
      );
    }
    if (errcode === M_USER_SUSPENDED) {
      return failure(
        'permission',
        'requestFailure.accountSuspended',
        error,
        metadata,
      );
    }
    if (httpStatus === 403 || errcode === 'M_FORBIDDEN') {
      return failure(
        'permission',
        'requestFailure.permission',
        error,
        metadata,
      );
    }
    if (error.isRateLimitError()) {
      const delay = retryAfterMs(error);
      const seconds = delay === undefined ? undefined : Math.ceil(delay / 1000);
      return failure(
        'rate-limit',
        seconds === undefined
          ? 'requestFailure.rateLimited'
          : 'requestFailure.rateLimitedSeconds',
        error,
        {
          ...metadata,
          ...(delay !== undefined ? { retryAfterMs: delay } : {}),
        },
        seconds === undefined ? undefined : { seconds },
      );
    }
    if ((httpStatus ?? 0) >= 500) {
      return failure('server', 'requestFailure.server', error, metadata);
    }
    return failure('http', null, error, metadata);
  }
  return failure('unexpected', null, error);
}

/**
 * A failure in the user's language. `fallback` words an `http` or `unexpected` failure.
 * An operation-specific fallback deliberately replaces unmatched errors: SDK wrapper
 * messages can retain a response body or request URL. Without one, a plain domain error
 * keeps its own message so non-network validation remains specific.
 */
export function matrixRequestFailureText(
  error: unknown,
  translate: MatrixRequestFailureTranslate,
  fallback?: string,
): string {
  const { kind, messageKey, messageParams } =
    describeMatrixRequestFailure(error);
  if (messageKey) return translate(messageKey, messageParams);
  if (fallback !== undefined) return fallback;
  return kind === 'unexpected' && error instanceof Error && error.message.trim()
    ? error.message
    : translate('requestFailure.unexpected');
}

/** Build an exact, allowlisted log payload without retaining the raw error object. */
export function matrixRequestFailureDiagnostic(
  operation: string,
  error: unknown,
): MatrixRequestFailureDiagnostic {
  return {
    operation,
    ...describeMatrixRequestFailure(error).diagnostic,
  };
}

/** Log a failed operation without passing the raw error across the logging boundary. */
export function reportMatrixRequestFailure(
  operation: string,
  error: unknown,
  logger: MatrixRequestFailureLogger = console.warn,
): void {
  logger(
    '[trinity] Matrix request failed',
    matrixRequestFailureDiagnostic(operation, error),
  );
}

/** Build consistent UI and logging hooks for one named Matrix operation. */
export function matrixRequestErrorHandling(
  operation: string,
  translate: MatrixRequestFailureTranslate,
  fallbackMessage?: string,
  logger: MatrixRequestFailureLogger = console.warn,
): MatrixRequestErrorHandling {
  return {
    formatError: (error) =>
      matrixRequestFailureText(error, translate, fallbackMessage),
    reportError: (error) =>
      reportMatrixRequestFailure(operation, error, logger),
  };
}
