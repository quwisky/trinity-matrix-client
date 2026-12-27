import { describe, expect, it, vi } from 'vitest';
import {
  ConnectionError,
  EventStatus,
  MatrixError,
  MatrixEvent,
} from 'matrix-js-sdk';
import { holdUntilSettled, keepWhileWaiting } from './waiting-draft';

function offlineEcho(): MatrixEvent {
  const echo = new MatrixEvent({
    type: 'm.room.message',
    content: { msgtype: 'm.text', body: 'hello' },
  });
  echo.setTxnId('txn-1');
  echo.error = new ConnectionError('offline') as never;
  echo.setStatus(EventStatus.NOT_SENT);
  return echo;
}

function drafts() {
  return {
    holdWaiting: vi.fn(),
    markWaiting: vi.fn(),
    releaseWaiting: vi.fn(),
  };
}

describe('holdUntilSettled', () => {
  it('marks a message on its way as waiting, until the server refuses it', () => {
    const store = drafts();
    const echo = offlineEcho();
    echo.error = null;
    echo.setStatus(EventStatus.SENDING);

    holdUntilSettled(store, 'key', echo, { body: 'hello' });
    expect(store.markWaiting).toHaveBeenLastCalledWith('key', 'txn-1', true);

    echo.error = new MatrixError({ errcode: 'M_FORBIDDEN' }, 403);
    echo.setStatus(EventStatus.NOT_SENT);
    expect(store.markWaiting).toHaveBeenLastCalledWith('key', 'txn-1', false);

    echo.setStatus(EventStatus.SENDING);
    expect(store.markWaiting).toHaveBeenLastCalledWith('key', 'txn-1', true);
  });
});

describe('keepWhileWaiting', () => {
  it('holds the text of an echo waiting to send under its transaction id', () => {
    const store = drafts();

    expect(keepWhileWaiting(store, 'key', offlineEcho(), 'hello', true)).toBe(
      true,
    );

    expect(store.holdWaiting).toHaveBeenCalledWith('key', 'txn-1', 'hello');
  });

  it('counts the echo as waiting but stores nothing for a removed account', () => {
    const store = drafts();

    expect(keepWhileWaiting(store, 'key', offlineEcho(), 'hello', false)).toBe(
      true,
    );

    expect(store.holdWaiting).not.toHaveBeenCalled();
  });

  it('holds nothing for an echo the server refused', () => {
    const store = drafts();
    const echo = offlineEcho();
    echo.error = new MatrixError({ errcode: 'M_FORBIDDEN' }, 403);
    echo.setStatus(EventStatus.NOT_SENT);

    expect(keepWhileWaiting(store, 'key', echo, 'hello', true)).toBe(false);
    expect(keepWhileWaiting(store, 'key', undefined, 'hello', true)).toBe(
      false,
    );

    expect(store.holdWaiting).not.toHaveBeenCalled();
  });

  it('releases the text once the echo is sent, not while it is being resent', () => {
    const store = drafts();
    const echo = offlineEcho();
    keepWhileWaiting(store, 'key', echo, 'hello', true);

    echo.setStatus(EventStatus.SENDING);
    expect(store.releaseWaiting).not.toHaveBeenCalled();
    echo.setStatus(EventStatus.SENT);
    echo.setStatus(null);

    expect(store.releaseWaiting).toHaveBeenCalledOnce();
    expect(store.releaseWaiting).toHaveBeenCalledWith('key', 'txn-1');
  });

  it('releases the text once the echo is cancelled', () => {
    const store = drafts();
    const echo = offlineEcho();
    keepWhileWaiting(store, 'key', echo, 'hello', true);

    echo.setStatus(EventStatus.CANCELLED);

    expect(store.releaseWaiting).toHaveBeenCalledWith('key', 'txn-1');
  });

  it('keeps the text when the resend fails offline again or is refused', () => {
    const store = drafts();
    const echo = offlineEcho();
    keepWhileWaiting(store, 'key', echo, 'hello', true);

    echo.setStatus(EventStatus.SENDING);
    echo.error = new ConnectionError('offline again') as never;
    echo.setStatus(EventStatus.NOT_SENT);

    echo.setStatus(EventStatus.SENDING);
    echo.error = new MatrixError({ errcode: 'M_TOO_LARGE' }, 413);
    echo.setStatus(EventStatus.NOT_SENT);

    echo.setStatus(EventStatus.SENDING);
    echo.error = new DOMException('timed out', 'AbortError') as never;
    echo.setStatus(EventStatus.NOT_SENT);

    expect(store.releaseWaiting).not.toHaveBeenCalled();
  });

  it("releases a refused echo's text once it is cancelled", () => {
    const store = drafts();
    const echo = offlineEcho();
    keepWhileWaiting(store, 'key', echo, 'hello', true);
    echo.error = new MatrixError({ errcode: 'M_FORBIDDEN' }, 403);
    echo.setStatus(EventStatus.NOT_SENT);
    expect(store.releaseWaiting).not.toHaveBeenCalled();

    echo.setStatus(EventStatus.CANCELLED);

    expect(store.releaseWaiting).toHaveBeenCalledOnce();
  });

  it("releases a refused echo's text once a manual retry sends it", () => {
    const store = drafts();
    const echo = offlineEcho();
    keepWhileWaiting(store, 'key', echo, 'hello', true);
    echo.error = new MatrixError({ errcode: 'M_FORBIDDEN' }, 403);
    echo.setStatus(EventStatus.NOT_SENT);
    expect(store.releaseWaiting).not.toHaveBeenCalled();

    echo.setStatus(EventStatus.SENDING);
    echo.setStatus(EventStatus.SENT);

    expect(store.releaseWaiting).toHaveBeenCalledOnce();
  });
});
