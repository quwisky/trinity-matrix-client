import type { AdminUser } from '@trinity/data-access/server-admin';
import type { MatrixRequestFailureTranslate } from '@trinity/util/matrix';

/** What a dialog asks before an action on someone's account. */
export interface AccountQuestion {
  readonly header: string;
  readonly message: string;
  readonly confirmText: string;
}

/** The questions in the `serverAdmin.question` texts. */
type QuestionName =
  | 'suspend'
  | 'liftSuspension'
  | 'lock'
  | 'unlock'
  | 'signOutDevice'
  | 'signOutDevices'
  | 'resetPassword'
  | 'deactivate';

/**
 * Words a question, with a warning for the account of another admin or of a bridge. It gives the
 * user ID too, because people choose their names and may choose someone else's.
 */
export function accountQuestion(
  text: MatrixRequestFailureTranslate,
  question: QuestionName,
  user: AdminUser,
  params: Readonly<Record<string, string>> = {},
): AccountQuestion {
  const words = {
    ...params,
    name: user.displayName ?? user.userId,
    userId: user.userId,
  };
  const paragraphs = [text(`serverAdmin.question.${question}.message`, words)];
  // The question to deactivate asks for the ID itself.
  if (user.displayName !== null && question !== 'deactivate') {
    paragraphs.unshift(text('serverAdmin.question.userId', words));
  }
  if (user.admin) paragraphs.push(text('serverAdmin.warning.admin'));
  if (user.bridgeId !== null) {
    paragraphs.push(text('serverAdmin.warning.bridge'));
  }
  return {
    header: text(`serverAdmin.question.${question}.title`, words),
    message: paragraphs.join('\n\n'),
    confirmText: text(`serverAdmin.question.${question}.confirm`),
  };
}
