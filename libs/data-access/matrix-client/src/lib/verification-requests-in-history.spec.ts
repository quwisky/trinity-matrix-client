import {
  EventType,
  MatrixEvent,
  MsgType,
  Room,
  RoomEvent,
  createClient,
  type IContent,
} from 'matrix-js-sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { passOnRequestsInHistory } from './verification-requests-in-history';

const ROOM = '!dm:hs';
const ALICE = '@alice:hs';
const BOB = '@bob:hs';
const MINUTE = 60_000;

function event(
  id: string,
  sender: string,
  type: string,
  content: IContent,
  ageMs = MINUTE,
): MatrixEvent {
  return new MatrixEvent({
    event_id: id,
    room_id: ROOM,
    type,
    sender,
    origin_server_ts: Date.now() - ageMs,
    content,
  });
}

const request = (
  id: string,
  { from = ALICE, to = BOB, ageMs = MINUTE } = {},
): MatrixEvent =>
  event(
    id,
    from,
    EventType.RoomMessage,
    { msgtype: MsgType.KeyVerificationRequest, to, body: 'fallback' },
    ageMs,
  );

const answer = (id: string, sender: string, type: EventType): MatrixEvent =>
  event(id, sender, type, {
    'm.relates_to': { rel_type: 'm.reference', event_id: '$request' },
  });

const text = (id: string): MatrixEvent =>
  event(id, ALICE, EventType.RoomMessage, { msgtype: 'm.text', body: 'hi' });

/** Bob's client in a room he just joined; `page` adds older history, given newest first. */
function setup() {
  const client = createClient({
    baseUrl: 'https://hs',
    userId: BOB,
    fetchFn: () => Promise.reject(new Error('no network in unit tests')),
  });
  const onLiveEventFromSync = vi.fn(
    async (_event: MatrixEvent): Promise<void> => undefined,
  );
  vi.spyOn(client, 'getCrypto').mockReturnValue({
    onLiveEventFromSync,
  } as never);
  const room = new Room(ROOM, client, BOB);
  room.on(RoomEvent.Timeline, (...args) =>
    client.emit(RoomEvent.Timeline, ...args),
  );
  const stop = passOnRequestsInHistory(client);
  return {
    room,
    stop,
    onLiveEventFromSync,
    page: (...events: MatrixEvent[]) =>
      room.addEventsToTimeline(events, true, false, room.getLiveTimeline()),
    passedOn: () =>
      onLiveEventFromSync.mock.calls.map(([passed]) => passed.getId()),
  };
}

afterEach(() => vi.restoreAllMocks());

describe('passOnRequestsInHistory', () => {
  it('passes on a request sent before the person joined', () => {
    const { page, passedOn } = setup();

    page(text('$later'), request('$request'), text('$earlier'));

    expect(passedOn()).toEqual(['$request']);
  });

  it('leaves a request that arrives by sync to the SDK', async () => {
    const { room, passedOn } = setup();

    await room.addLiveEvents([request('$request')], { addToState: false });

    expect(passedOn()).toEqual([]);
  });

  it('leaves out a request older than ten minutes', () => {
    const { page, passedOn } = setup();

    page(request('$request', { ageMs: 11 * MINUTE }));

    expect(passedOn()).toEqual([]);
  });

  it('leaves out a request to someone else and one of the account’s own', () => {
    const { page, passedOn } = setup();

    page(
      request('$other', { to: '@carol:hs' }),
      request('$own', { from: BOB, to: ALICE }),
    );

    expect(passedOn()).toEqual([]);
  });

  it.each([
    ['withdrawn by who asked', ALICE, EventType.KeyVerificationCancel],
    ['answered on another device', BOB, EventType.KeyVerificationReady],
    ['answered in an encrypted event', BOB, EventType.RoomMessageEncrypted],
  ])('leaves out a request already %s', (_what, sender, type) => {
    const { page, passedOn } = setup();

    page(answer('$answer', sender, type), request('$request'));

    expect(passedOn()).toEqual([]);
  });

  it('does not let another member end a request', () => {
    const { page, passedOn } = setup();

    page(
      answer('$forged', '@carol:hs', EventType.KeyVerificationCancel),
      request('$request'),
    );

    expect(passedOn()).toEqual(['$request']);
  });

  // The crypto machine cancels both when one person has two requests open.
  it('passes on only the latest request of a person', () => {
    const { page, passedOn } = setup();

    page(request('$second'), request('$first'));

    expect(passedOn()).toEqual(['$second']);
  });

  it('leaves out a request the person has since answered with one of their own', () => {
    const { page, passedOn } = setup();

    page(request('$own', { from: BOB, to: ALICE }), request('$request'));

    expect(passedOn()).toEqual([]);
  });

  it('passes on a request when the person’s own newer one went to someone else', () => {
    const { page, passedOn } = setup();

    page(request('$own', { from: BOB, to: '@carol:hs' }), request('$request'));

    expect(passedOn()).toEqual(['$request']);
  });

  it('survives a request the crypto cannot take, and stops when asked', async () => {
    const { page, stop, onLiveEventFromSync } = setup();
    onLiveEventFromSync.mockRejectedValueOnce(new Error('offline'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    page(request('$request'));
    await vi.waitFor(() => expect(warn).toHaveBeenCalledOnce());

    stop();
    page(request('$older', { from: '@dave:hs' }));
    expect(onLiveEventFromSync).toHaveBeenCalledOnce();
  });
});
