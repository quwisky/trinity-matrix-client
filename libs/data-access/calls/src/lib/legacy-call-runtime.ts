import type { MatrixClient, MatrixEvent } from 'matrix-js-sdk';
import {
  CallErrorCode,
  CallEvent,
  CallState,
  createNewMatrixCall,
  type MatrixCall,
} from 'matrix-js-sdk/lib/webrtc/call.js';
import {
  CallEventHandler,
  CallEventHandlerEvent,
} from 'matrix-js-sdk/lib/webrtc/callEventHandler.js';
import { MediaHandler } from 'matrix-js-sdk/lib/webrtc/mediaHandler.js';
import { fromEvent, type Observable } from 'rxjs';

export interface LegacyCallRuntime {
  /** Hand the handler call events it missed before it started (invite first). */
  feed(events: readonly MatrixEvent[]): void;
  /** Rejects, with the SDK's error, when the call ended while it was being placed. */
  place(roomId: string, video: boolean): Promise<MatrixCall>;
  readonly incoming: Observable<MatrixCall>;
  stop(): void;
}

// Matches the SDK's own TURN_CHECK_INTERVAL in client.js.
const TURN_CHECK_INTERVAL_MS = 10 * 60 * 1000;

const runtimes = new WeakMap<MatrixClient, LegacyCallRuntime>();

/** Re-attaches the call code Trinity's SDK patch strips from client.js. */
export function attachLegacyCalls(client: MatrixClient): LegacyCallRuntime {
  const existing = runtimes.get(client);
  if (existing) return existing;

  // Both members are protected; the patched client.js leaves them unset.
  const internals = client as unknown as {
    mediaHandler: MediaHandler;
    canSupportVoip: boolean;
  };
  internals.mediaHandler = new MediaHandler(client);
  internals.canSupportVoip = true;

  const handler = new CallEventHandler(client);
  client.callEventHandler = handler;
  handler.start();

  void client.checkTurnServers();
  const turnTimer = setInterval(
    () => void client.checkTurnServers(),
    TURN_CHECK_INTERVAL_MS,
  );

  const runtime: LegacyCallRuntime = {
    // The handler's listeners are private; calling them replays a timeline event and a sync.
    feed(events) {
      for (const event of events) handler['onRoomTimeline'](event);
      handler['onSync']();
    },
    async place(roomId, video) {
      const call = createNewMatrixCall(client, roomId);
      if (!call) throw new Error('This device cannot place calls');
      // A failed placement ends the call and resolves; the error event says why.
      let failure: unknown = new Error('The call could not start');
      const onError = (error: unknown) => (failure = error);
      call.on(CallEvent.Error, onError);
      try {
        await (video ? call.placeVideoCall() : call.placeVoiceCall());
      } catch (error) {
        call.hangup(CallErrorCode.UserHangup, false);
        throw error;
      } finally {
        call.off(CallEvent.Error, onError);
      }
      if (call.state === CallState.Ended) throw failure;
      return call;
    },
    incoming: fromEvent(
      client,
      CallEventHandlerEvent.Incoming,
    ) as Observable<MatrixCall>,
    stop() {
      clearInterval(turnTimer);
      handler.stop();
      runtimes.delete(client);
    },
  };
  runtimes.set(client, runtime);
  return runtime;
}
