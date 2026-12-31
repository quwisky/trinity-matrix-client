/** Why an admin request could not do its work, when the caller can act on the reason. */
export type ServerAdminFailure =
  | 'unsupported'
  | 'not-found'
  | 'not-signed-in'
  /** The server refused the separate admin access, so it did nothing. */
  | 'not-accepted'
  | 'own-account'
  /** The name is in use. */
  | 'conflict'
  | 'weak-password'
  /** The sign-in service refused for another reason, so it did nothing. */
  | 'refused';

/** A typed admin failure; the message is never the server's own text. */
export class ServerAdminError extends Error {
  constructor(
    readonly failure: ServerAdminFailure,
    /** Only of a `refused` one, for a caller that must tell what was refused. */
    readonly httpStatus?: number,
  ) {
    super(`The server admin request failed: ${failure}.`);
    this.name = 'ServerAdminError';
  }
}

/** The change was accepted, but the homeserver didn't show it in time. */
export class ChangeNotConfirmedError extends Error {
  constructor() {
    super('The server admin change was not confirmed.');
    this.name = 'ChangeNotConfirmedError';
  }
}

/** A change that was never sent, because a request it needed first failed with `cause`. */
export class ChangeNotSentError extends Error {
  constructor(cause: unknown) {
    super('The server admin change was not sent.', { cause });
    this.name = 'ChangeNotSentError';
  }
}
