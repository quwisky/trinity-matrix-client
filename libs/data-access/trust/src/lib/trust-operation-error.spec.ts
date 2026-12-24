import {
  UiaAttemptsExceededError,
  UiaCancelledError,
  UiaUnsupportedError,
} from '@trinity/util/matrix';
import { describe, expect, it } from 'vitest';
import {
  TrustOperationError,
  trustOperationFailure,
} from './trust-operation-error';

describe('trustOperationFailure', () => {
  it('says the account is suspended when the homeserver refuses for that', () => {
    const failure = trustOperationFailure('delete-device', {
      errcode: 'M_USER_SUSPENDED',
      httpStatus: 403,
    });

    expect(failure).toMatchObject({
      kind: 'permission-denied',
      recovery: 'none',
      messageKey: 'requestFailure.accountSuspended',
    });
    expect(failure).not.toHaveProperty('cause');
  });

  it.each([
    [new UiaCancelledError(), 'cancelled', 'none'],
    [new UiaUnsupportedError(), 'provider-action-required', 'open-provider'],
    [new UiaAttemptsExceededError(), 'permission-denied', 'retry'],
  ] as const)(
    'normalizes an expected UIA refusal without retaining its cause',
    (cause, kind, recovery) => {
      const failure = trustOperationFailure('setup', cause);

      expect(failure).toMatchObject({
        operation: 'setup',
        kind,
        recovery,
      });
      expect(failure).not.toHaveProperty('cause');
    },
  );

  it('replaces arbitrary SDK details with secret-safe metadata', () => {
    const sensitive = 'secret=EsT-should-never-survive';

    const failure = trustOperationFailure(
      'recover',
      new Error(`homeserver response ${sensitive}`),
    );

    expect(failure).toBeInstanceOf(TrustOperationError);
    expect(failure).toMatchObject({
      operation: 'recover',
      kind: 'server-failure',
      recovery: 'retry',
    });
    expect(JSON.stringify(failure)).not.toContain(sensitive);
    expect(failure.message).not.toContain(sensitive);
  });

  it('marks an irreversible tail failure as a partial update', () => {
    const failure = trustOperationFailure(
      'reset-recovery',
      new Error('internal detail'),
      true,
    );

    expect(failure).toMatchObject({
      operation: 'reset-recovery',
      kind: 'partial-update',
      recovery: 'review-security-settings',
      partial: true,
    });
  });

  it('names the message a screen shows, and keeps the one a command already chose', () => {
    expect(
      trustOperationFailure('setup', new UiaCancelledError()),
    ).toMatchObject({ messageKey: 'trust.cancelled' });
    expect(trustOperationFailure('setup', new Error('detail'))).toMatchObject({
      messageKey: 'trust.serverFailure',
    });
    const chosen = new TrustOperationError(
      'recover',
      'invalid-secret',
      'reenter-secret',
      'That recovery key is incorrect.',
      'trust.recoveryKeyIncorrect',
    );
    expect(trustOperationFailure('recover', chosen).messageKey).toBe(
      'trust.recoveryKeyIncorrect',
    );
    expect(trustOperationFailure('recover', chosen, true).messageKey).toBe(
      'trust.partial',
    );
  });

  it('reports the public command operation instead of an internal helper operation', () => {
    const internal = new TrustOperationError(
      'start-verification',
      'stale-state',
      'retry',
      'The request changed.',
    );

    const failure = trustOperationFailure('accept-verification', internal);

    expect(failure).toMatchObject({
      operation: 'accept-verification',
      kind: 'stale-state',
      recovery: 'retry',
    });
  });
});
