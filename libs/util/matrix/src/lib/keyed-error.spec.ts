import {
  KeyedError,
  accountUnavailableError,
  errorText,
  notSignedInError,
} from './keyed-error';

const translate = (key: string, params?: Readonly<Record<string, unknown>>) =>
  `[${key}${params ? ` ${JSON.stringify(params)}` : ''}]`;

describe('errorText', () => {
  it('translates the key an error carries, with its parameters', () => {
    const error = new KeyedError('Invalid user id: bob', 'rooms.x', {
      userId: 'bob',
    });

    expect(error.message).toBe('Invalid user id: bob');
    expect(errorText(error, translate)).toBe('[rooms.x {"userId":"bob"}]');
  });

  it('translates a key on any error class', () => {
    const error = Object.assign(new TypeError('English'), {
      messageKey: 'trust.x',
    });

    expect(errorText(error, translate)).toBe('[trust.x]');
  });

  it("keeps an unkeyed error's own message, and stringifies a non-error", () => {
    expect(errorText(new Error('M_UNKNOWN: server words'), translate)).toBe(
      'M_UNKNOWN: server words',
    );
    expect(errorText('plain', translate)).toBe('plain');
  });

  it('keys the two session failures every service raises', () => {
    expect(errorText(notSignedInError(), translate)).toBe(
      '[requestFailure.notSignedIn]',
    );
    expect(notSignedInError().message).toBe('Not signed in.');
    expect(errorText(accountUnavailableError(), translate)).toBe(
      '[requestFailure.accountUnavailable]',
    );
  });
});
