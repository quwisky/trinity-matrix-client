import type { MatrixClient, MatrixEvent } from 'matrix-js-sdk';
import { isRoomEncrypted } from '@trinity/util/matrix';
import {
  CallErrorCode,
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
  /** A new outgoing call in `roomId`; attach an `error` listener before placing it. */
  create(roomId: string): MatrixCall;
  /** A failure ends the call after an `error` event; a throw hangs it up and rejects. */
  place(call: MatrixCall, video: boolean): Promise<void>;
  readonly incoming: Observable<MatrixCall>;
  stop(): void;
}

// Matches the SDK's own TURN_CHECK_INTERVAL in client.js.
const TURN_CHECK_INTERVAL_MS = 10 * 60 * 1000;

const CALL_EVENT_TYPE = /^(?:m|org\.matrix)\.call\./;

const runtimes = new WeakMap<MatrixClient, LegacyCallRuntime>();

// The SDK chains each media request on the last with `then`, so one failure fails every
// later request: its audio-only retry after a camera failure, and all calls until reload.
class RetryingMediaHandler extends MediaHandler {
  override getUserMediaStream(
    audio: boolean,
    video: boolean,
    reusable = true,
  ): Promise<MediaStream> {
    const previous = this['getMediaStreamPromise']?.catch(() => undefined);
    const request = Promise.resolve(previous).then(() =>
      this['getUserMediaStreamInternal'](audio, video, reusable),
    );
    this['getMediaStreamPromise'] = request;
    return request;
  }
}

/**
 * Without the events that arrived unencrypted in an encrypted room. A homeserver can put any
 * member's name on one, and a call it starts would open this device's microphone and camera.
 */
async function trustedCallEvents(
  client: MatrixClient,
  events: readonly MatrixEvent[],
): Promise<MatrixEvent[]> {
  const trusted = await Promise.all(
    events.map(async (event) => {
      if (event.isEncrypted()) return true;
      // The handler is given every timeline event and drops all but these itself.
      if (!CALL_EVENT_TYPE.test(event.getType())) return false;
      const room = client.getRoom(event.getRoomId());
      return !!room && !(await isRoomEncrypted(room, client.getCrypto()));
    }),
  );
  return events.filter((_event, index) => trusted[index]);
}

/** Re-attaches the call code Trinity's SDK patch strips from client.js. */
export function attachLegacyCalls(client: MatrixClient): LegacyCallRuntime {
  const existing = runtimes.get(client);
  if (existing) return existing;

  // Both members are protected; the patched client.js leaves them unset.
  const internals = client as unknown as {
    mediaHandler: MediaHandler;
    canSupportVoip: boolean;
  };
  internals.mediaHandler = new RetryingMediaHandler(client);
  internals.canSupportVoip = true;

  const handler = new CallEventHandler(client);
  client.callEventHandler = handler;
  const evaluate = handler['evaluateEventBuffer'].bind(handler);
  handler['evaluateEventBuffer'] = async (events: MatrixEvent[]) =>
    evaluate(await trustedCallEvents(client, events));
  // Only group calls send call events to a device, and those skip every check a room event gets.
  handler['onToDeviceEvent'] = () => undefined;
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
    create(roomId) {
      // The SDK detects both sides calling at once only when the call names its invitee.
      const invitee = client
        .getRoom(roomId)
        ?.getJoinedMembers()
        .find((member) => member.userId !== client.getUserId())?.userId;
      const call = createNewMatrixCall(client, roomId, { invitee });
      if (!call) throw new Error('This device cannot place calls');
      return call;
    },
    async place(call, video) {
      try {
        await (video ? call.placeVideoCall() : call.placeVoiceCall());
      } catch (error) {
        call.hangup(CallErrorCode.UserHangup, false);
        throw error;
      }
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
