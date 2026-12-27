import { AuthType, MatrixError, type RegisterResponse } from 'matrix-js-sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  RegistrationSessionError,
  authenticatedRegistrationResponse,
  chooseRegistrationFlow,
  readRegistrationPolicies,
  readRegistrationUiaChallenge,
  registrationError,
  registrationLocalpart,
  registrationProbeLocalpart,
} from './registration-uia';

function challenge(data: Record<string, unknown>, status = 401): MatrixError {
  return new MatrixError({ errcode: 'M_UNAUTHORIZED', ...data }, status);
}

afterEach(() => vi.useRealTimers());

describe('registration username', () => {
  it('sends only the localpart of whatever form the person typed', () => {
    expect(registrationLocalpart('alice')).toBe('alice');
    expect(registrationLocalpart('  @alice:example.org ')).toBe('alice');
    expect(registrationLocalpart('alice:example.org')).toBe('alice');
    expect(registrationLocalpart('@alice')).toBe('alice');
  });

  it('probes availability with a fresh lowercase alphanumeric name', () => {
    const first = registrationProbeLocalpart();

    expect(first).toMatch(/^trinity[0-9a-f]{12}$/);
    expect(registrationProbeLocalpart()).not.toBe(first);
  });
});

describe('registrationError', () => {
  it('keeps the homeserver’s own words, or says that it refused', () => {
    expect(
      registrationError(
        new MatrixError({ errcode: 'M_USER_IN_USE', error: 'Taken' }, 400),
      ),
    ).toEqual({ kind: 'rejected', serverMessage: 'Taken' });
    expect(
      registrationError(new MatrixError({ errcode: 'M_UNKNOWN' }, 500)),
    ).toEqual({ kind: 'rejected' });
  });

  it('reports any other error as a plain failure, without its raw message', () => {
    expect(registrationError(new Error('offline'))).toEqual({ kind: 'failed' });
    expect(registrationError('boom')).toEqual({ kind: 'failed' });
  });
});

describe('readRegistrationUiaChallenge', () => {
  const flows = [{ stages: [AuthType.Terms, AuthType.Dummy] }];

  it('reads the session, flows and stage parameters of a 401', () => {
    const params = { [AuthType.Terms]: { policies: {} } };
    const error = challenge({ session: 's1', flows, params, completed: [] });

    expect(readRegistrationUiaChallenge(error)).toMatchObject({
      session: 's1',
      flows,
      params,
      completed: [],
    });
  });

  it('copies the flows, so the challenge cannot change under the caller', () => {
    const error = challenge({ session: 's1', flows });

    const read = readRegistrationUiaChallenge(error);
    (error.data['flows'] as { stages: string[] }[])[0].stages.push(
      'm.login.injected',
    );

    expect(read?.flows).toEqual([{ stages: [AuthType.Terms, AuthType.Dummy] }]);
  });

  it('is not a challenge unless the homeserver answered 401', () => {
    expect(
      readRegistrationUiaChallenge(challenge({ session: 's1', flows }, 403)),
    ).toBeNull();
    expect(readRegistrationUiaChallenge(new Error('offline'))).toBeNull();
    expect(readRegistrationUiaChallenge(undefined)).toBeNull();
  });

  it.each([
    ['no session', { flows }],
    ['an empty session', { session: '', flows }],
    ['a session that is not text', { session: 7, flows }],
    ['no flows', { session: 's1' }],
    ['an empty flow list', { session: 's1', flows: [] }],
    ['a flow that is not an object', { session: 's1', flows: [null] }],
    ['a flow without stages', { session: 's1', flows: [{}] }],
    ['a flow with no stage', { session: 's1', flows: [{ stages: [] }] }],
    [
      'a stage that is not text',
      { session: 's1', flows: [{ stages: [AuthType.Dummy, 5] }] },
    ],
  ])('refuses a 401 with %s', (_name, data) => {
    expect(() => readRegistrationUiaChallenge(challenge(data))).toThrow(
      'The homeserver returned an invalid registration UIA challenge.',
    );
  });
});

describe('chooseRegistrationFlow', () => {
  it('prefers a flow of in-app stages over a shorter one that needs a hosted page', () => {
    const inApp = {
      stages: [
        AuthType.Terms,
        AuthType.Email,
        AuthType.RegistrationToken,
        AuthType.Dummy,
      ],
    };

    expect(
      chooseRegistrationFlow([{ stages: [AuthType.Recaptcha] }, inApp]),
    ).toBe(inApp);
  });

  it('takes the shortest of the flows it can finish in-app', () => {
    const short = { stages: [AuthType.Dummy] };

    expect(
      chooseRegistrationFlow([
        { stages: [AuthType.Terms, AuthType.Email] },
        short,
        { stages: [AuthType.UnstableRegistrationToken, AuthType.Dummy] },
      ]),
    ).toBe(short);
  });

  it('takes the flow with the fewest hosted stages when none is fully in-app', () => {
    const oneHosted = {
      stages: [AuthType.Recaptcha, AuthType.Terms, AuthType.Email],
    };

    expect(
      chooseRegistrationFlow([
        { stages: [AuthType.Recaptcha, 'org.example.custom'] },
        oneHosted,
      ]),
    ).toBe(oneHosted);
  });

  it('leaves the homeserver’s list as it was', () => {
    const flows = [
      { stages: [AuthType.Recaptcha] },
      { stages: [AuthType.Dummy] },
    ];

    chooseRegistrationFlow(flows);

    expect(flows[0].stages).toEqual([AuthType.Recaptcha]);
  });
});

describe('readRegistrationPolicies', () => {
  const policy = (extra: Record<string, unknown> = {}) => ({
    version: '1.2',
    en: { name: 'Terms', url: 'https://example.org/terms' },
    ...extra,
  });

  it('reads each policy’s English name and link', () => {
    expect(
      readRegistrationPolicies({
        policies: {
          terms: policy({ fr: { name: 'CGU', url: 'https://example.org/fr' } }),
          privacy: {
            version: '3',
            en: { name: 'Privacy', url: 'http://example.org/privacy' },
          },
        },
      }),
    ).toEqual([
      {
        id: 'terms',
        name: 'Terms',
        url: 'https://example.org/terms',
        version: '1.2',
      },
      {
        id: 'privacy',
        name: 'Privacy',
        url: 'http://example.org/privacy',
        version: '3',
      },
    ]);
  });

  it('uses another language when there is no usable English entry', () => {
    expect(
      readRegistrationPolicies({
        policies: {
          terms: {
            version: '1',
            en: { name: 'Terms', url: 'javascript:alert(1)' },
            de: { name: 'AGB', url: 'https://example.org/agb' },
          },
        },
      }),
    ).toMatchObject([{ name: 'AGB', url: 'https://example.org/agb' }]);
  });

  it('has no policies to show when the stage sent none', () => {
    expect(readRegistrationPolicies(undefined)).toEqual([]);
    expect(readRegistrationPolicies({})).toEqual([]);
    expect(readRegistrationPolicies({ policies: {} })).toEqual([]);
    expect(readRegistrationPolicies({ policies: [policy()] })).toEqual([]);
    expect(readRegistrationPolicies({ policies: 'terms' })).toEqual([]);
  });

  it.each([
    [
      'a link that is not http(s)',
      policy({ en: { name: 'T', url: 'javascript:alert(1)' } }),
    ],
    ['a link that is not a URL', policy({ en: { name: 'T', url: 'terms' } })],
    ['no name', policy({ en: { name: '', url: 'https://example.org' } })],
    ['no version', { en: { name: 'T', url: 'https://example.org' } }],
    ['an empty version', policy({ version: '' })],
    ['a policy that is not an object', 'terms'],
    ['a policy that is a list', [policy()]],
  ])('shows none of the policies when one has %s', (_name, broken) => {
    expect(
      readRegistrationPolicies({ policies: { good: policy(), broken } }),
    ).toEqual([]);
  });

  it('shows none of the policies when one has no id', () => {
    expect(readRegistrationPolicies({ policies: { '': policy() } })).toEqual(
      [],
    );
  });
});

describe('authenticatedRegistrationResponse', () => {
  const expected = { localpart: 'Alice', serverName: 'example.org' };
  const response = (extra: Record<string, unknown> = {}) =>
    ({
      user_id: '@alice:example.org',
      access_token: 'token',
      device_id: 'DEVICE',
      ...extra,
    }) as RegisterResponse;

  it('returns the session of the account that was asked for', () => {
    expect(authenticatedRegistrationResponse(response(), expected)).toEqual({
      user_id: '@alice:example.org',
      access_token: 'token',
      device_id: 'DEVICE',
    });
  });

  it('compares names the same way whatever the language of the device', () => {
    // In Turkish, "I" lowercases to a dotless "ı".
    vi.spyOn(String.prototype, 'toLocaleLowerCase').mockImplementation(
      function (this: string) {
        return String(this).replaceAll('I', 'ı').toLowerCase();
      },
    );

    expect(() =>
      authenticatedRegistrationResponse(
        response({ user_id: '@irina:example.org' }),
        { ...expected, localpart: 'Irina' },
      ),
    ).not.toThrow();
    vi.restoreAllMocks();
  });

  it('keeps a refresh token and turns the token lifetime into an expiry time', () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);

    expect(
      authenticatedRegistrationResponse(
        response({ refresh_token: 'refresh', expires_in_ms: 60_000 }),
        expected,
      ),
    ).toMatchObject({
      refresh_token: 'refresh',
      accessTokenExpiresAt: 1_060_000,
    });
  });

  it.each([
    ['no user id', { user_id: undefined }],
    ['no access token', { access_token: '' }],
    ['no device id', { device_id: undefined }],
    ['a device id that could name another store', { device_id: 'DEV:ICE' }],
    ['an empty refresh token', { refresh_token: '' }],
    ['a negative token lifetime', { expires_in_ms: -1 }],
    ['a token lifetime that is not a number', { expires_in_ms: Number.NaN }],
  ])('refuses a response with %s, without offering a retry', (_name, extra) => {
    let thrown: unknown;
    try {
      authenticatedRegistrationResponse(response(extra), expected);
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(RegistrationSessionError);
    expect(thrown).toMatchObject({
      retryable: false,
      reason: 'no-login-session',
    });
  });

  it.each([
    ['another localpart', '@mallory:example.org'],
    ['no server name', '@alice:'],
    ['no sigil', 'alice:example.org'],
  ])('refuses an account with %s', (_name, user_id) => {
    expect(() =>
      authenticatedRegistrationResponse(response({ user_id }), expected),
    ).toThrow(
      'The homeserver returned an account identity that did not match this registration.',
    );
  });
});
