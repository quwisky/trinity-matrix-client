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

const listedBridges = (state: RoomState) => roomBridges(state).listed;

const withChannelUrl = (externalUrl: string): RoomState =>
  stateOf([
    bridge('m.bridge', {
      ...IRC,
      channel: { ...IRC.channel, external_url: externalUrl },
    }),
  ]);

describe('roomBridges', () => {
  it('reads an m.bridge event', () => {
    expect(roomBridges(stateOf([bridge('m.bridge', IRC)])).listed).toEqual([
      {
        stateKey: KEY,
        protocol: 'IRC',
        network: 'Libera Chat',
        channel: 'Trinity',
        channelUrl: 'https://web.libera.chat/#trinity',
        channelHost: 'web.libera.chat',
        bot: BOT,
        botJoined: true,
        creator: '@alice:hs',
        sender: '@admin:hs',
      },
    ]);
  });

  it('reads a legacy uk.half-shot.bridge event', () => {
    const [legacy] = listedBridges(
      stateOf([bridge('uk.half-shot.bridge', IRC)]),
    );
    expect(legacy).toMatchObject({ protocol: 'IRC', channel: 'Trinity' });
  });

  it('prefers m.bridge when both event types describe one state key', () => {
    const bridges = listedBridges(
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
    expect(listedBridges(stateOf([bridge('m.bridge', {})]))).toEqual([]);
  });

  it('falls back to the protocol and channel IDs when they have no display name', () => {
    const [named] = listedBridges(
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
      listedBridges(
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
        channelHost: null,
        bot: null,
        botJoined: false,
        creator: null,
        sender: '@admin:hs',
      },
    ]);
    expect(roomBridges(undefined)).toEqual({ listed: [], unlistedCount: 0 });
  });

  it('caps the length of a name', () => {
    const [long] = listedBridges(
      stateOf([
        bridge('m.bridge', { protocol: { displayname: 'x'.repeat(500) } }),
      ]),
    );
    expect(long.protocol).toHaveLength(100);
  });

  it.each(['javascript:alert(1)', 'data:text/html,hi', 'matrix:r/x', '/path'])(
    'drops the external URL %s, which is not http or https',
    (externalUrl) => {
      const [unlinked] = listedBridges(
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
      const [orphan] = listedBridges(
        stateOf([bridge('m.bridge', IRC)], memberships),
      );
      expect(orphan).toMatchObject({ bot: BOT, botJoined: false });
    },
  );

  it('lists a bridge whose m.bridge was emptied while its legacy event still has content', () => {
    // An emptied event describes no bridge; hiding a live legacy one would hide who relays the room.
    const [legacy] = listedBridges(
      stateOf([bridge('m.bridge', {}), bridge('uk.half-shot.bridge', IRC)]),
    );
    expect(legacy).toMatchObject({ stateKey: KEY, protocol: 'IRC' });
  });

  it('drops an external URL longer than 2048 characters', () => {
    const [long] = listedBridges(
      withChannelUrl(`https://example.org/${'a'.repeat(2048)}`),
    );
    expect(long).toMatchObject({ channelUrl: null, channelHost: null });
  });

  it.each([
    'https://accounts.example.com@evil.tld/login',
    'https://user:secret@evil.tld/',
  ])('drops the external URL %s, which carries credentials', (externalUrl) => {
    const [disguised] = listedBridges(withChannelUrl(externalUrl));
    expect(disguised).toMatchObject({ channelUrl: null, channelHost: null });
  });

  it('names the host an external URL really leads to, in punycode', () => {
    const [lookalike] = listedBridges(
      withChannelUrl('https://exаmple.org:8443/room'),
    );
    expect(lookalike.channelHost).toBe('xn--exmple-4nf.org:8443');
  });

  it('removes bidi overrides and zero-width characters from a name', () => {
    const [clean] = listedBridges(
      stateOf([
        bridge('m.bridge', {
          protocol: { displayname: 'IRC\u202Egro.live' },
          network: { displayname: 'Li\u200Bbera\u200D \u0007Chat' },
        }),
      ]),
    );
    expect(clean).toMatchObject({
      protocol: 'IRCgro.live',
      network: 'Libera Chat',
    });
  });

  it('caps a name by code point, never splitting a surrogate pair', () => {
    const [emoji] = listedBridges(
      stateOf([
        bridge('m.bridge', { protocol: { displayname: '😀'.repeat(150) } }),
      ]),
    );
    expect(emoji.protocol).toBe('😀'.repeat(100));
  });

  it.each([
    '@admin:hs ✔ verified by server',
    'admin',
    '@ad\u202Emin',
    '@ad\u202Emin:hs',
  ])('drops %j, which is not a user ID, as bot and creator', (fake) => {
    const [forged] = listedBridges(
      stateOf([bridge('m.bridge', { ...IRC, bridgebot: fake, creator: fake })]),
    );
    expect(forged).toMatchObject({
      bot: null,
      botJoined: false,
      creator: null,
    });
  });

  it('lists at most 50 bridges and counts the rest once per state key', () => {
    const events = Array.from({ length: 53 }, (_, index) =>
      bridge('m.bridge', IRC, `key-${index}`),
    );
    const bridges = roomBridges(
      stateOf([
        ...events,
        bridge('uk.half-shot.bridge', IRC, 'key-0'),
        bridge('uk.half-shot.bridge', IRC, 'key-52'),
        bridge('uk.half-shot.bridge', IRC, 'legacy-only'),
        bridge('uk.half-shot.bridge', {}, 'removed'),
      ]),
    );
    expect(bridges.listed).toHaveLength(50);
    expect(bridges.unlistedCount).toBe(4);
  });
});
