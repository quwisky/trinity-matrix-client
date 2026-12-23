import { MatrixEvent, type IEvent, type RoomState } from 'matrix-js-sdk';
import { describe, expect, it } from 'vitest';
import { roomBridges } from './room-bridges';

const ROOM = '!room:hs';
const BOT = '@ircbot:hs';
const KEY = 'org.example.irc://libera/#trinity';

function stateOf(
  events: readonly Partial<IEvent>[],
  memberships: Readonly<Record<string, string>> = { [BOT]: 'join' },
): RoomState {
  const matrixEvents = events.map(
    (raw) => new MatrixEvent({ room_id: ROOM, sender: '@admin:hs', ...raw }),
  );
  return {
    getStateEvents: (type: string) =>
      matrixEvents.filter((event) => event.getType() === type),
    getMember: (userId: string) =>
      memberships[userId] ? { membership: memberships[userId] } : null,
  } as unknown as RoomState;
}

const bridge = (
  type: 'm.bridge' | 'uk.half-shot.bridge',
  content: Record<string, unknown>,
  stateKey = KEY,
): Partial<IEvent> => ({ type, state_key: stateKey, content });

const IRC = {
  bridgebot: BOT,
  creator: '@alice:hs',
  protocol: { id: 'irc', displayname: 'IRC' },
  network: { id: 'libera', displayname: 'Libera Chat' },
  channel: {
    id: '#trinity',
    displayname: 'Trinity',
    external_url: 'https://web.libera.chat/#trinity',
  },
};

describe('roomBridges', () => {
  it('reads an m.bridge event', () => {
    expect(roomBridges(stateOf([bridge('m.bridge', IRC)]))).toEqual([
      {
        stateKey: KEY,
        protocol: 'IRC',
        network: 'Libera Chat',
        channel: 'Trinity',
        channelUrl: 'https://web.libera.chat/#trinity',
        bot: BOT,
        botJoined: true,
        creator: '@alice:hs',
        sender: '@admin:hs',
      },
    ]);
  });

  it('reads a legacy uk.half-shot.bridge event', () => {
    const [legacy] = roomBridges(stateOf([bridge('uk.half-shot.bridge', IRC)]));
    expect(legacy).toMatchObject({ protocol: 'IRC', channel: 'Trinity' });
  });

  it('prefers m.bridge when both event types describe one state key', () => {
    const bridges = roomBridges(
      stateOf([
        bridge('uk.half-shot.bridge', {
          ...IRC,
          protocol: { id: 'irc', displayname: 'Legacy IRC' },
        }),
        bridge('m.bridge', IRC),
        bridge('uk.half-shot.bridge', IRC, 'other-key'),
      ]),
    );
    expect(
      bridges.map(({ stateKey, protocol }) => [stateKey, protocol]),
    ).toEqual([
      [KEY, 'IRC'],
      ['other-key', 'IRC'],
    ]);
  });

  it('leaves out a bridge whose event content was emptied', () => {
    expect(roomBridges(stateOf([bridge('m.bridge', {})]))).toEqual([]);
  });

  it('falls back to the protocol and channel IDs when they have no display name', () => {
    const [named] = roomBridges(
      stateOf([
        bridge('m.bridge', {
          protocol: { id: 'irc' },
          channel: { id: '#trinity' },
        }),
      ]),
    );
    expect(named).toMatchObject({ protocol: 'irc', channel: '#trinity' });
  });

  it('reads malformed content as unknown fields, never an exception', () => {
    expect(
      roomBridges(
        stateOf([
          bridge('m.bridge', {
            bridgebot: 7,
            creator: ['@alice:hs'],
            protocol: 'irc',
            network: null,
            channel: { id: {}, displayname: '  ', external_url: 12 },
          }),
        ]),
      ),
    ).toEqual([
      {
        stateKey: KEY,
        protocol: null,
        network: null,
        channel: null,
        channelUrl: null,
        bot: null,
        botJoined: false,
        creator: null,
        sender: '@admin:hs',
      },
    ]);
    expect(roomBridges(undefined)).toEqual([]);
  });

  it('caps the length of a name', () => {
    const [long] = roomBridges(
      stateOf([
        bridge('m.bridge', { protocol: { displayname: 'x'.repeat(500) } }),
      ]),
    );
    expect(long.protocol).toHaveLength(100);
  });

  it.each(['javascript:alert(1)', 'data:text/html,hi', 'matrix:r/x', '/path'])(
    'drops the external URL %s, which is not http or https',
    (externalUrl) => {
      const [unlinked] = roomBridges(
        stateOf([
          bridge('m.bridge', {
            ...IRC,
            channel: { ...IRC.channel, external_url: externalUrl },
          }),
        ]),
      );
      expect(unlinked.channelUrl).toBeNull();
    },
  );

  it.each([undefined, 'leave', 'invite'])(
    'reports a bot whose membership is %s as not in the room',
    (membership) => {
      const memberships: Record<string, string> = membership
        ? { [BOT]: membership }
        : {};
      const [orphan] = roomBridges(
        stateOf([bridge('m.bridge', IRC)], memberships),
      );
      expect(orphan).toMatchObject({ bot: BOT, botJoined: false });
    },
  );
});
