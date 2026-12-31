import type {
  AdminUser,
  ServerAdminOffer,
} from '@trinity/data-access/server-admin';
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
  | 'deactivate'
  | 'reactivate'
  | 'removeContent';

/**
 * Words a question, with a warning for the account of another admin or of a bridge. It gives the
 * user ID too, because people choose their names and may choose someone else's. `offer` is needed
 * for locking and reactivating, which depend on who keeps the accounts. Without `canLock` the
 * page offers no lock, so none is advised.
 */
export function accountQuestion(
  text: MatrixRequestFailureTranslate,
  question: QuestionName,
  user: AdminUser,
  {
    offer,
    canLock = true,
    ...params
  }: {
    readonly device?: string;
    readonly offer?: ServerAdminOffer;
    readonly canLock?: boolean;
  } = {},
): AccountQuestion {
  const words = {
    ...params,
    name: user.displayName ?? user.userId,
    userId: user.userId,
  };
  const paragraphs =
    question === 'reactivate' && offer?.passwords === false
      ? [
          text('serverAdmin.user.signsInElsewhere'),
          text('serverAdmin.warning.notBackInRooms'),
        ]
      : [text(`serverAdmin.question.${question}.message`, words)];
  if (question === 'lock' && offer?.by === 'sign-in-service') {
    paragraphs.push(text('serverAdmin.warning.lockDelay'));
  }
  // The dialogs to deactivate and to remove content ask for the ID themselves.
  const asksForId = question === 'deactivate' || question === 'removeContent';
  if (user.displayName !== null && !asksForId) {
    paragraphs.unshift(text('serverAdmin.question.userId', words));
  }
  if (question === 'removeContent' && !user.deactivated) {
    if (user.suspended === true) {
      paragraphs.push(
        text(
          canLock
            ? 'serverAdmin.warning.suspendedRemoval'
            : 'serverAdmin.warning.suspendedRemovalNoLock',
        ),
      );
    } else if (!user.locked) {
      paragraphs.push(
        text(
          canLock
            ? 'serverAdmin.warning.canStillPost'
            : 'serverAdmin.warning.canStillPostNoLock',
        ),
      );
    }
  }
  if (question === 'reactivate') {
    if (user.locked) paragraphs.push(text('serverAdmin.warning.staysLocked'));
    if (user.suspended === true) {
      paragraphs.push(text('serverAdmin.warning.staysSuspended'));
    }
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
