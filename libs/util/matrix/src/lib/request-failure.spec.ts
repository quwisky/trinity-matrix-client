import { TimeoutError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { ConnectionError, HTTPError, MatrixError } from './transient-errors';
import {
  describeMatrixRequestFailure,
  isAccountSuspended,
  matrixRequestErrorHandling,
  matrixRequestFailureDiagnostic,
  matrixRequestFailureText,
  reportMatrixRequestFailure,
} from './request-failure';

/** Stands in for the feature's translator: the key, then its parameters. */
const translate = (key: string, params?: object): string =>
  params ? `${key} ${JSON.stringify(params)}` : key;

describe('describeMatrixRequestFailure', () => {
  it.each([
    {
      error: new ConnectionError('fetch failed'),
      kind: 'network',
      messageKey: 'requestFailure.network',
    },
    {
      error: new TimeoutError(),
      kind: 'timeout',
      messageKey: 'requestFailure.timeout',
    },
    {
      error: new DOMException('The operation was aborted.', 'AbortError'),
      kind: 'timeout',
      messageKey: 'requestFailure.timeout',
    },
    {
      error: new MatrixError({ errcode: 'M_UNKNOWN_TOKEN' }, 401),
      kind: 'authentication',
      messageKey: 'requestFailure.sessionExpired',
    },
    {
      error: new MatrixError({ errcode: 'M_FORBIDDEN' }, 403),
      kind: 'permission',
      messageKey: 'requestFailure.permission',
    },
    {
      error: new MatrixError(
        { errcode: 'M_USER_LOCKED', soft_logout: true },
        401,
      ),
      kind: 'permission',
      messageKey: 'requestFailure.accountLocked',
    },
    {
      error: new MatrixError({ errcode: 'M_USER_SUSPENDED' }, 403),
      kind: 'permission',
      messageKey: 'requestFailure.accountSuspended',
    },
    {
      error: new HTTPError('unavailable', 503),
      kind: 'server',
      messageKey: 'requestFailure.server',
    },
  ])(
    'maps $kind failures to an actionable message',
    ({ error, kind, messageKey }) => {
      expect(describeMatrixRequestFailure(error)).toMatchObject({
        kind,
        messageKey,
      });
    },
  );

  it('includes a safe server-provided retry delay for rate limits', () => {
    const failure = describeMatrixRequestFailure(
      new MatrixError(
        { errcode: 'M_LIMIT_EXCEEDED', retry_after_ms: 2_100 },
        429,
      ),
    );

    expect(failure).toMatchObject({
      kind: 'rate-limit',
      messageKey: 'requestFailure.rateLimitedSeconds',
      messageParams: { seconds: 3 },
      diagnostic: { httpStatus: 429, errcode: 'M_LIMIT_EXCEEDED' },
    });
  });

  it('does not mistake a generic HTTP 401 UIA challenge for session expiry', () => {
    const error = new HTTPError('interactive authentication required', 401);

    expect(describeMatrixRequestFailure(error)).toMatchObject({
      kind: 'http',
      messageKey: null,
    });
    expect(
      matrixRequestFailureText(
        error,
        translate,
        'Complete authentication and try again.',
      ),
    ).toBe('Complete authentication and try again.');
  });

  it('preserves plain domain error messages', () => {
    const error = new Error('Recovery key is invalid.');

    expect(describeMatrixRequestFailure(error)).toMatchObject({
      kind: 'unexpected',
      messageKey: null,
    });
    expect(matrixRequestFailureText(error, translate)).toBe(
      'Recovery key is invalid.',
    );
    expect(matrixRequestFailureText('not an error', translate)).toBe(
      'requestFailure.unexpected',
    );
  });

  it('does not expose unmatched SDK wrapper details at a request boundary', () => {
    const error = new Error(
      'MatrixError: secret response (https://hs.example/path?access_token=secret)',
    );
    Object.defineProperty(error, 'name', { value: 'TokenRefreshError' });

    const result = describeMatrixRequestFailure(error);

    expect(result).toMatchObject({
      kind: 'network',
      messageKey: 'requestFailure.sessionRefresh',
      diagnostic: { kind: 'network' },
    });
    expect(
      matrixRequestFailureText(
        error,
        translate,
        'Could not invite this user. Try again.',
      ),
    ).toBe('requestFailure.sessionRefresh');
    expect(JSON.stringify(result)).not.toContain('secret');
    expect(JSON.stringify(result)).not.toContain('hs.example');
  });

  it('classifies a failed terminal token refresh as session expiry', () => {
    const error = new Error('secret response at https://hs.example/private');
    Object.defineProperty(error, 'name', {
      value: 'TokenRefreshLogoutError',
    });

    expect(describeMatrixRequestFailure(error)).toEqual({
      kind: 'authentication',
      messageKey: 'requestFailure.sessionExpired',
      diagnostic: { kind: 'authentication' },
    });
  });

  it('uses the safe operation fallback for other unmatched request errors', () => {
    const error = new Error('secret response at https://hs.example/private');

    expect(
      matrixRequestFailureText(
        error,
        translate,
        'Could not join the room. Try again.',
      ),
    ).toBe('Could not join the room. Try again.');
    expect(describeMatrixRequestFailure(error).diagnostic).toEqual({
      kind: 'unexpected',
      errorName: 'Error',
    });
  });
});

describe('isAccountSuspended', () => {
  it('recognises only the suspension errcode', () => {
    expect(
      isAccountSuspended(new MatrixError({ errcode: 'M_USER_SUSPENDED' }, 403)),
    ).toBe(true);
    expect(
      isAccountSuspended(new MatrixError({ errcode: 'M_FORBIDDEN' }, 403)),
    ).toBe(false);
    expect(isAccountSuspended(null)).toBe(false);
  });
});

describe('matrixRequestFailureDiagnostic', () => {
  it('returns only allowlisted diagnostic fields', () => {
    const error = new MatrixError(
      {
        errcode: 'M_UNKNOWN',
        error: 'secret response text',
        access_token: 'secret token',
      },
      503,
      'https://hs.example/path?access_token=secret',
    );

    const diagnostic = matrixRequestFailureDiagnostic(
      'background Matrix request',
      error,
    );

    expect(diagnostic).toEqual({
      operation: 'background Matrix request',
      kind: 'server',
      httpStatus: 503,
      errcode: 'M_UNKNOWN',
    });
    expect(JSON.stringify(diagnostic)).not.toContain('secret');
    expect(JSON.stringify(diagnostic)).not.toContain('access_token');
  });

  it('omits malformed diagnostic values and unrealistic retry delays', () => {
    const malformed = new MatrixError(
      {
        errcode: { secret: 'response text' } as unknown as string,
        error: 'secret response text',
      },
      503,
    );
    const rateLimited = new MatrixError(
      {
        errcode: 'M_LIMIT_EXCEEDED',
        retry_after_ms: Number.MAX_SAFE_INTEGER,
      },
      429,
    );

    expect(matrixRequestFailureDiagnostic('load directory', malformed)).toEqual(
      {
        operation: 'load directory',
        kind: 'server',
        httpStatus: 503,
      },
    );
    expect(describeMatrixRequestFailure(rateLimited)).toMatchObject({
      kind: 'rate-limit',
      messageKey: 'requestFailure.rateLimited',
      diagnostic: {
        kind: 'rate-limit',
        httpStatus: 429,
        errcode: 'M_LIMIT_EXCEEDED',
      },
    });
  });

  it('reports the operation and sanitized metadata instead of the raw error', () => {
    const logger = vi.fn();
    const error = new MatrixError(
      { errcode: 'M_UNKNOWN', error: 'secret response text' },
      503,
      'https://hs.example/path?access_token=secret',
    );

    reportMatrixRequestFailure('load room directory', error, logger);

    expect(logger).toHaveBeenCalledWith('[trinity] Matrix request failed', {
      operation: 'load room directory',
      kind: 'server',
      httpStatus: 503,
      errcode: 'M_UNKNOWN',
    });
    expect(JSON.stringify(logger.mock.calls)).not.toContain('secret');
  });

  it('builds formatter and reporter hooks for a named request', () => {
    const logger = vi.fn();
    const handling = matrixRequestErrorHandling(
      'invite user to room',
      translate,
      'Could not invite this user. Try again.',
      logger,
    );
    const error = new MatrixError({ errcode: 'M_FORBIDDEN' }, 403);

    expect(handling.formatError(error)).toBe('requestFailure.permission');
    handling.reportError(error);

    expect(logger).toHaveBeenCalledWith('[trinity] Matrix request failed', {
      operation: 'invite user to room',
      kind: 'permission',
      httpStatus: 403,
      errcode: 'M_FORBIDDEN',
    });
  });
});
