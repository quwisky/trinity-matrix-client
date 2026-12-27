import { EventStatus, MatrixEventEvent, type MatrixEvent } from 'matrix-js-sdk';
import { isWaitingToSend } from '@trinity/util/matrix';
import type {
  DraftStoreService,
  PendingMessage,
} from '@trinity/platform-native';

type HoldStore = Pick<
  DraftStoreService,
  'holdWaiting' | 'markWaiting' | 'releaseWaiting'
>;

/** The echo is on the server (`null` once its remote echo arrived) or gone for good. */
const SETTLED: ReadonlySet<EventStatus | null> = new Set([
  EventStatus.SENT,
  null,
  EventStatus.CANCELLED,
]);

/**
 * Keep `held` in the saved drafts under the echo's txn id until the echo is on the server or
 * cancelled. A failed echo stays held, so a reload, which drops the echo, can show it again, and
 * send it again unless the server refused it.
 */
export function holdUntilSettled(
  drafts: HoldStore,
  draftKey: string,
  echo: MatrixEvent,
  held: string | PendingMessage,
): void {
  const txnId = echo.getTxnId();
  if (!txnId) return;
  drafts.holdWaiting(draftKey, txnId, held);
  onceSettled(
    echo,
    () => drafts.releaseWaiting(draftKey, txnId),
    () => {
      // Marked while on its way too: a page that goes away may not get to see that send fail.
      drafts.markWaiting(
        draftKey,
        txnId,
        echo.status !== EventStatus.NOT_SENT || isWaitingToSend(echo),
      );
    },
  );
}

/** Call `settled` once the echo is on the server or cancelled, and `pending` at each status before. */
export function onceSettled(
  echo: MatrixEvent,
  settled: () => void,
  pending?: () => void,
): void {
  const onStatus = (): void => {
    if (!SETTLED.has(echo.status)) {
      pending?.();
      return;
    }
    echo.off(MatrixEventEvent.Status, onStatus);
    settled();
  };
  echo.on(MatrixEventEvent.Status, onStatus);
  onStatus();
}

/**
 * When `echo` failed only because it was offline, keep `held` in the saved drafts until the echo
 * is sent or cancelled, and say so. A resend the server refuses keeps it too: the row is then a
 * manual failure. `accountKept` is false once the account is gone from this device: the echo still
 * counts as waiting, but nothing is stored.
 */
export function keepWhileWaiting(
  drafts: HoldStore,
  draftKey: string,
  echo: MatrixEvent | undefined,
  held: string | PendingMessage,
  accountKept: boolean,
): boolean {
  if (!echo?.getTxnId() || !isWaitingToSend(echo)) return false;
  if (accountKept) holdUntilSettled(drafts, draftKey, echo, held);
  return true;
}
