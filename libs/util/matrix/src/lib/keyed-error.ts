import type { MatrixRequestFailureTranslate } from './request-failure';

/**
 * An error a screen can word in the user's language. `message` stays English for logs;
 * `messageKey` names what is shown: a `common` key, or a key of the one feature that shows it.
 */
export class KeyedError extends Error {
  constructor(
    message: string,
    readonly messageKey: string,
    readonly messageParams?: Readonly<Record<string, unknown>>,
  ) {
    super(message);
  }
}

export function notSignedInError(): KeyedError {
  return new KeyedError('Not signed in.', 'requestFailure.notSignedIn');
}

export function accountUnavailableError(): KeyedError {
  return new KeyedError(
    'Account unavailable.',
    'requestFailure.accountUnavailable',
  );
}

/**
 * What a screen shows for `error`: its `messageKey` in the user's language when it carries
 * one, otherwise its own message, which is the server's or the SDK's and not ours to translate.
 * The caller must have the key's scope loaded: a feature's key thrown from a shared library is
 * only safe inside that feature's route.
 */
export function errorText(
  error: unknown,
  translate: MatrixRequestFailureTranslate,
): string {
  if (!(error instanceof Error)) return String(error);
  const { messageKey, messageParams } = error as Partial<KeyedError>;
  return typeof messageKey === 'string'
    ? translate(messageKey, messageParams)
    : error.message;
}
