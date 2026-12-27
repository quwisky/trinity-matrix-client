import {
  isRecentSend,
  isTemporarySendError,
  isWaitingToSend,
  keptAfter,
  liveRoomState,
  resendAtEnd,
  stripReplyFallbackText,
} from '@trinity/util/matrix';
import {
  Direction,
  EventStatus,
  EventType,
  KnownMembership,
  MsgType,
  RelationType,
  RoomEvent,
  SyncState,
  type EventTimeline,
  type EventTimelineSet,
  type IContent,
  type IRoomEvent,
  type IStateEvent,
  type MatrixClient,
  type MatrixEvent,
  type Room,
} from 'matrix-js-sdk';

/** Local-echo states of a message still on its way to the homeserver. */
const ON_ITS_WAY: ReadonlySet<EventStatus> = new Set([
  EventStatus.QUEUED,
  EventStatus.ENCRYPTING,
  EventStatus.SENDING,
]);

/** Local-echo states of a message the homeserver does not have: on its way, or failed. */
const NOT_ON_SERVER: ReadonlySet<EventStatus> = new Set([
  ...ON_ITS_WAY,
  EventStatus.NOT_SENT,
]);

/** A text message a live client has not got onto the homeserver. */
export interface PendingTextMessage {
  readonly accountId: string;
  readonly roomId: string;
  /** The thread it replies in, or null for the room's main timeline. */
  readonly threadRootId: string | null;
  /** What to put back in the composer: the plain body, the composer's own markdown source. */
  readonly text: string;
  /** Names the echo's waiting-to-send record in the draft store, which this text supersedes. */
  readonly txnId?: string;
}

/** matrix-js-sdk keeps its sync loop on the protected `MatrixClient.syncApi`. */
interface SyncLoopOwner {
  readonly syncApi?: PausableSyncLoop;
}

/** The private `SyncApi` members a pause watches the stopped loop's exit through. */
interface PausableSyncLoop {
  stop(): void;
  readonly running?: boolean;
  syncState?: SyncState | null;
  readonly connectionReturnedResolvers?: unknown;
  readonly savedSyncPromise?: Promise<void>;
  updateSyncState?(state: SyncState, data?: unknown): void;
  startKeepAlives?(): Promise<boolean>;
}

/** States a stopped loop reports on its way out; they describe no connection anyone has. */
const LATE_STATES: ReadonlySet<SyncState> = new Set([
  SyncState.Stopped,
  SyncState.Error,
  SyncState.Reconnecting,
  SyncState.Catchup,
]);

/**
 * How long a resume waits for the paused loop to report its exit. A loop that dies on a failed
 * store write never reports it, and it is already stopped, so after this the resume goes ahead.
 */
export const PAUSED_LOOP_EXIT_TIMEOUT_MS = 5_000;

/** Settles once each paused loop can no longer process or request anything. */
const exits = new WeakMap<PausableSyncLoop, Promise<void>>();

/** Whether a client's loop should run once its paused one has exited. */
const wanted = new WeakMap<MatrixClient, boolean>();

/** Resumes waiting for a paused loop's exit, so a second resume joins the first. */
const resuming = new WeakSet<MatrixClient>();

/**
 * The loop's exit, with its late state reports dropped: a resume must not hear "stopped" from a
 * loop already replaced. It exits through `updateSyncState(Stopped)`, after the response it was
 * processing and any saved-sync replay; a loop in, or entering, a keep-alive never syncs again.
 */
function watchExit(loop: PausableSyncLoop): Promise<void> {
  if (!loop.running || typeof loop.updateSyncState !== 'function') {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    const report = loop.updateSyncState!.bind(loop);
    loop.updateSyncState = (state, data) => {
      if (state === SyncState.Stopped) resolve();
      if (!LATE_STATES.has(state)) report(state, data);
    };
    loop.startKeepAlives = () => {
      resolve();
      return new Promise<boolean>(() => undefined);
    };
    if (loop.connectionReturnedResolvers) resolve();
  });
}

/**
 * matrix-js-sdk keeps every in-flight local echo of a room in the private `Room.txnToEvent`.
 * With the default `chronological` ordering a thread reply's echo is in no live timeline, so
 * this map is the only place that lists it.
 */
interface PendingEchoOwner {
  readonly txnToEvent?: ReadonlyMap<string, MatrixEvent>;
}

/**
 * Stop a client's sync loop and nothing else. `stopClient()` stops the loop the same way
 * (`this.syncApi?.stop()`), but it stops the crypto engine first, which a message still being
 * encrypted needs. There is no public sync-only stop. Should a later SDK rename the member,
 * this does nothing, and sync stops with `stopClient()` at most five seconds later. It also does
 * nothing while the client is still starting, before `startClient()` has created the member.
 */
export function pauseClientSync(client: MatrixClient): void {
  wanted.set(client, false);
  const loop = (client as unknown as SyncLoopOwner).syncApi;
  if (typeof loop?.stop !== 'function') return;
  if (!exits.has(loop)) exits.set(loop, watchExit(loop));
  loop.stop();
  // Connecting again from here on, as the paused loop's own stop report is dropped.
  if (loop.syncState) loop.syncState = SyncState.Catchup;
}

/** The protected and private matrix-js-sdk members {@link resumeClientSync} restarts a loop with. */
interface ResumableClient {
  readonly clientRunning: boolean;
  readonly clientOpts?: object;
  syncApi?: ResumableSyncLoop;
  buildSyncApiOptions(): object;
}

interface ResumableSyncLoop extends PausableSyncLoop {
  running: boolean;
  abortController?: AbortController;
  syncState: SyncState | null;
  syncStateData: unknown;
  readonly onOnline: () => void;
  getPushRules(): Promise<void>;
  prepareSyncFilterLazyLoading(): void;
  prepareSyncFilterUserProfiles(): Promise<void>;
  getFilter(): Promise<{
    readonly filterId?: string;
    readonly filter?: object;
  }>;
  doSync(options: {
    readonly filter?: string;
    readonly hasSyncedBefore?: boolean;
  }): Promise<void>;
}

/**
 * Restart a loop {@link pauseClientSync} stopped, from the sync token the client holds. The SDK
 * has no public resume, and its `sync()` would first replay the saved sync into the live rooms,
 * so this runs `sync()`'s steps without that replay on a new loop object, once the stopped one
 * has exited: it may still be processing a response or replaying the saved sync. Does nothing
 * while the loop runs, before the client has one, or once `stopClient()` ended it; a pause
 * before the old loop exits cancels it.
 */
export function resumeClientSync(client: MatrixClient): void {
  const owner = client as unknown as ResumableClient;
  const paused = owner.syncApi;
  const exited = paused && exits.get(paused);
  if (!owner.clientRunning || !paused || !exited) return;
  wanted.set(client, true);
  if (resuming.has(client)) return;
  resuming.add(client);
  // Timed from the resume: a phone frozen in the background lets the old loop finish on thaw.
  let timer: ReturnType<typeof setTimeout> | undefined;
  void Promise.race([
    exited,
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, PAUSED_LOOP_EXIT_TIMEOUT_MS);
    }),
  ])
    .then(() => {
      clearTimeout(timer);
      return paused.savedSyncPromise;
    })
    .then(() => {
      resuming.delete(client);
      return wanted.get(client) &&
        owner.clientRunning &&
        owner.syncApi === paused
        ? runResumedLoop(client, owner, paused)
        : undefined;
    })
    .catch((error: unknown) => {
      console.warn("Couldn't resume syncing.", error);
    });
}

async function runResumedLoop(
  client: MatrixClient,
  owner: ResumableClient,
  paused: ResumableSyncLoop,
): Promise<void> {
  const Loop = paused.constructor as new (
    ...args: unknown[]
  ) => ResumableSyncLoop;
  const loop = new Loop(client, owner.clientOpts, owner.buildSyncApiOptions());
  // Catching up: the first request returns at once, and a conversation waiting for its room
  // keeps waiting. A never-synced client stays null, which still means "never synced".
  loop.syncState = paused.syncState === null ? null : SyncState.Catchup;
  loop.running = true;
  loop.abortController = new AbortController();
  owner.syncApi = loop;
  globalThis.window?.addEventListener?.('online', loop.onOnline, false);
  try {
    // Rules a pause cut off before they loaded would leave notifications unevaluated.
    await loop.getPushRules();
    loop.prepareSyncFilterLazyLoading();
    await loop.prepareSyncFilterUserProfiles();
    const { filterId, filter } = await loop.getFilter();
    if (!filter) return;
    await loop.doSync({
      filter: filterId,
      // Only a client that never synced still owes its Prepared.
      hasSyncedBefore: client.store.getSyncToken() !== null,
    });
  } catch (error: unknown) {
    // A pause during a keep-alive rejects it; that loop was meant to end.
    if (loop.running) throw error;
  }
}

/**
 * Whether a client still has a message on its way (a local echo queued, encrypting or sending,
 * in a room or a thread) or a file uploading. Work the SDK has not been handed yet, such as a
 * file still being encrypted before its upload starts, is not visible here.
 */
export function clientHasOutgoingWork(client: MatrixClient): boolean {
  return (
    client.getCurrentUploads().length > 0 ||
    client
      .getRooms()
      .some((room) =>
        localEchoes(room).some(
          (event) => event.status !== null && ON_ITS_WAY.has(event.status),
        ),
      )
  );
}

/**
 * Every text message of `client` that the homeserver does not have, room by room, main
 * timeline first. With the SDK's default `chronological` ordering `room.getPendingEvents()`
 * throws, so the live timelines are scanned instead; an echo found in two is counted once.
 */
export function clientPendingTexts(
  client: MatrixClient,
  accountId: string,
): PendingTextMessage[] {
  const seen = new Set<string>();
  const messages: PendingTextMessage[] = [];
  for (const room of client.getRooms()) {
    for (const event of localEchoes(room)) {
      const id = event.getId();
      const text = unsentText(event);
      if (!id || text === null || seen.has(id)) continue;
      seen.add(id);
      messages.push({
        accountId,
        roomId: room.roomId,
        threadRootId: threadOf(event, id),
        text,
        txnId: event.getTxnId(),
      });
    }
  }
  return messages;
}

/** How many of `client`'s messages wait to go out by themselves, an echo in two lists counted once. */
export function waitingEchoCount(client: MatrixClient): number {
  const seen = new Set<MatrixEvent>();
  for (const room of client.getRooms()) {
    for (const event of localEchoes(room)) {
      if (isWaitingToSend(event)) seen.add(event);
    }
  }
  return seen.size;
}

/**
 * Send again every message of `client` that failed only for now. Within a room
 * they go one at a time in send order; rooms run side by side. Each is checked again just
 * before its turn, so a manual Retry or Cancel that got there first is never doubled, and
 * nothing more is sent once `live` turns false. Failing for now again, a room stops there
 * and the rest wait for the next pass, keeping their order; an echo the server refuses becomes a manual
 * failure and the next one goes, as does one {@link mayGoByItself} holds back. One kept over a
 * restart goes only when the homeserver shows that it has no copy; when that cannot be told, it
 * becomes a manual failure too. Resolves whether a room stopped.
 */
export async function resendWaitingEchoes(
  client: MatrixClient,
  live: () => boolean,
): Promise<boolean> {
  let stopped = false;
  await Promise.all(
    client.getRooms().map(async (room) => {
      const waiting = localEchoes(room).filter(isWaitingToSend);
      for (const [i, event] of waiting.entries()) {
        if (!live()) return;
        if (!isWaitingToSend(event)) continue;
        if (!mayGoByItself(event, room)) {
          failForGood(event, room);
          continue;
        }
        const after = keptAfter(event);
        if (after) {
          const arrived = await hasArrived(client, room, event, after).catch(
            (error: unknown) =>
              isTemporarySendError(error) ? ('ask-later' as const) : null,
          );
          // Meanwhile a Retry, a Delete or a sync may have settled it.
          if (!live()) return;
          if (!isWaitingToSend(event)) continue;
          if (arrived === 'ask-later') {
            stopped = true;
            return;
          }
          if (arrived) {
            client.cancelPendingEvent(event);
            continue;
          }
          if (arrived === null) {
            failForGood(event, room);
            continue;
          }
        }
        try {
          await resendAtEnd(
            client,
            event,
            room,
            waiting.slice(i + 1).filter(isWaitingToSend),
          );
        } catch (error: unknown) {
          if (isTemporarySendError(error)) {
            stopped = true;
            return;
          }
        }
      }
    }),
  );
  return stopped;
}

type HistoryPage = Awaited<ReturnType<MatrixClient['createMessagesRequest']>>;

/** Pages of {@link HISTORY_PAGE} events read back at most. */
const HISTORY_PAGES = 5;
const HISTORY_PAGE = 100;

/**
 * Whether a waiting message is still wanted without asking the person: not once it is a day old,
 * nor in a room they left, joined again since or that was replaced.
 */
function mayGoByItself(event: MatrixEvent, room: Room): boolean {
  if (!isRecentSend(event.getTs())) return false;
  if (room.getMyMembership() !== KnownMembership.Join) return false;
  const state = liveRoomState(room);
  if (!state || state.getStateEvents(EventType.RoomTombstone, '')) return false;
  // The history read before one kept over a restart is sent shows a later join; the cached room
  // state may be out of date.
  if (keptAfter(event)) return true;
  const own = room.getMember(room.myUserId)?.events.member;
  return (
    !own ||
    // On this device's clock, as the message's own time is.
    own.localTimestamp < event.getTs() ||
    own.getPrevContent()['membership'] === KnownMembership.Join
  );
}

/**
 * Whether the homeserver has `event`, kept over a restart: its history, back to `after`, the
 * newest event from before the message was written, holds the message's txn id or does not. Null
 * when that cannot be told: `after` was not reached, an own message names no transaction, or the
 * person was out of the room meanwhile. The txn id alone is not enough: a homeserver
 * de-duplicates it only for a while.
 */
async function hasArrived(
  client: MatrixClient,
  room: Room,
  event: MatrixEvent,
  after: string,
): Promise<boolean | null> {
  const txnId = event.getTxnId();
  let from: string | null = null;
  let unsure = false;
  // shortcut: reads the newest 500 events, upgrade if busy rooms leave messages to Retry.
  for (let page = 0; page < HISTORY_PAGES; page++) {
    const { chunk, end }: HistoryPage = await client.createMessagesRequest(
      room.roomId,
      from,
      HISTORY_PAGE,
      Direction.Backward,
    );
    for (const found of chunk) {
      if (found.event_id === after) return unsure ? null : false;
      if (found.sender === room.myUserId && SENT_TYPES.has(found.type)) {
        const foundTxnId = found.unsigned?.transaction_id;
        if (foundTxnId === txnId) return true;
        unsure ||= !foundTxnId;
      }
      unsure ||= isOwnAbsence(found, room.myUserId);
    }
    if (!end) return null;
    from = end;
  }
  return null;
}

/** What a sent text is in the room's history. */
const SENT_TYPES: ReadonlySet<string> = new Set([
  EventType.RoomMessage,
  EventType.RoomMessageEncrypted,
]);

/** Whether `found` shows `userId` out of the room: leaving it, removed, or joining it again. */
function isOwnAbsence(found: IRoomEvent, userId: string): boolean {
  if (found.type !== EventType.RoomMember) return false;
  const { state_key: member } = found as Partial<IStateEvent>;
  return (
    member === userId &&
    (found.content['membership'] !== KnownMembership.Join ||
      found.unsigned?.prev_content?.['membership'] !== KnownMembership.Join)
  );
}

/** Leave a waiting echo to a manual Retry. */
function failForGood(event: MatrixEvent, room: Room): void {
  event.error = null;
  event.setStatus(EventStatus.NOT_SENT);
  // The SDK announces only a change of status, and the count of waiting messages listens to it.
  room.emit(
    RoomEvent.LocalEchoUpdated,
    event,
    room,
    event.getId(),
    EventStatus.NOT_SENT,
  );
}

/**
 * Keep the messages the homeserver does not have in their room's timeline. A sync that leaves a
 * gap replaces the live timeline, and the SDK carries none of its local echoes over. A thread
 * reply's echo is in no timeline to begin with. Returns the call that stops this.
 */
export function keepEchoesOverResets(client: MatrixClient): () => void {
  const onReset = (
    room: Room | undefined,
    timelineSet: EventTimelineSet,
  ): void => {
    if (!room || timelineSet !== room.getUnfilteredTimelineSet()) return;
    // Trinity's own trim puts them back itself, in the same task as its reset.
    queueMicrotask(() => {
      for (const event of localEchoes(room)) {
        const id = event.getId();
        if (
          id &&
          event.status &&
          NOT_ON_SERVER.has(event.status) &&
          !timelineSet.findEventById(id) &&
          timelineSet.canContain(event)
        ) {
          timelineSet.addEventToTimeline(event, timelineSet.getLiveTimeline(), {
            toStartOfTimeline: false,
            fromCache: true,
            addToState: false,
          });
        }
      }
    });
  };
  client.on(RoomEvent.TimelineReset, onReset);
  return () => client.off(RoomEvent.TimelineReset, onReset);
}

/**
 * The events of a room that may be local echoes, each at most once, in send order where the SDK
 * knows it: the room's in-flight map first, then whatever its live timelines hold. The map is a
 * private member; should a later SDK rename it, the timelines alone still cover the main one.
 */
function localEchoes(room: Room): MatrixEvent[] {
  const events = new Set<MatrixEvent>();
  const inFlight = (room as unknown as PendingEchoOwner).txnToEvent;
  if (inFlight instanceof Map) {
    for (const event of inFlight.values()) events.add(event);
  }
  const timelines: EventTimeline[] = [
    room.getLiveTimeline(),
    ...room.getThreads().map((thread) => thread.liveTimeline),
  ];
  for (const timeline of timelines) {
    for (const event of timeline.getEvents()) events.add(event);
  }
  return [...events];
}

/**
 * What the composer needs to send an unsent `m.text` or `m.emote` again; null for anything
 * else. A rich reply loses the `> <sender> …` quote its body carries, which is not the user's
 * text, and a spoiler gets its `/spoiler` command back, since the plain body alone would send
 * it unhidden.
 */
export function unsentText(event: MatrixEvent): string | null {
  if (event.status === null || !NOT_ON_SERVER.has(event.status)) return null;
  if (event.getType() !== EventType.RoomMessage) return null;
  // An edit is a change to a message that exists, not new text to send.
  if (event.isRelation(RelationType.Replace)) return null;
  const content = event.getContent();
  const body: unknown = content['body'];
  const msgtype: unknown = content.msgtype;
  if (typeof body !== 'string') return null;
  const text = isRichReply(content) ? stripReplyFallbackText(body) : body;
  if (text.trim() === '') return null;
  if (msgtype === MsgType.Emote) return `/me ${text}`;
  if (msgtype !== MsgType.Text) return null;
  return isSpoiler(content) ? `/spoiler ${text}` : text;
}

/**
 * A reply whose body quotes the message it answers (`replyMessageContent`). A thread's own
 * fallback reply (`is_falling_back`) carries no quote, so its body is left alone.
 */
function isRichReply(content: IContent): boolean {
  const relation: unknown = content['m.relates_to'];
  if (typeof relation !== 'object' || relation === null) return false;
  const { 'm.in_reply_to': inReplyTo, is_falling_back: fallingBack } =
    relation as Record<string, unknown>;
  return (
    typeof inReplyTo === 'object' && inReplyTo !== null && fallingBack !== true
  );
}

/**
 * `/spoiler` sends its text as a formatted body that opens with `<span data-mx-spoiler`; a
 * message that only contains such a span somewhere is not one.
 */
function isSpoiler(content: IContent): boolean {
  const formatted: unknown = content['formatted_body'];
  return (
    typeof formatted === 'string' &&
    formatted.trimStart().startsWith('<span data-mx-spoiler')
  );
}

function threadOf(event: MatrixEvent, id: string): string | null {
  const root = event.threadRootId;
  return root && root !== id ? root : null;
}
