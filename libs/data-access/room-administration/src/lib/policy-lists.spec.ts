import { describe, expect, it } from 'vitest';
import {
  PolicyListWriteError,
  policyListAddress,
  referenceForRoom,
  roomIdOfReference,
  watchedReferences,
  withRoomWatched,
} from './policy-lists';

describe('policyListAddress', () => {
  it('reads a room ID, an alias and a room ID without a server', () => {
    expect(policyListAddress(' !list:example.org ')).toEqual({
      roomIdOrAlias: '!list:example.org',
      via: [],
    });
    expect(policyListAddress('#bans:example.org')?.roomIdOrAlias).toBe(
      '#bans:example.org',
    );
    expect(policyListAddress('!opaqueV12id')?.roomIdOrAlias).toBe(
      '!opaqueV12id',
    );
  });

  it('reads a matrix.to link as the bots write it, with its servers', () => {
    expect(
      policyListAddress('https://matrix.to/#/!list:example.org?via=a.example'),
    ).toEqual({ roomIdOrAlias: '!list:example.org', via: ['a.example'] });
  });

  it('refuses a user ID, a user link and free text', () => {
    expect(policyListAddress('@someone:example.org')).toBeNull();
    expect(policyListAddress('https://matrix.to/#/@a:b.c')).toBeNull();
    expect(policyListAddress('the spam list')).toBeNull();
    expect(policyListAddress('')).toBeNull();
  });
});

describe('watched references', () => {
  it('reads the references and drops entries that are not text', () => {
    expect(watchedReferences({ references: ['a', 5, null, 'b'] })).toEqual([
      'a',
      'b',
    ]);
    expect(watchedReferences({ references: 'a' })).toEqual([]);
    expect(watchedReferences(undefined)).toEqual([]);
  });

  it('names a room by ID only', () => {
    expect(roomIdOfReference('https://matrix.to/#/!l:b.c?via=b.c')).toBe(
      '!l:b.c',
    );
    expect(roomIdOfReference('https://matrix.to/#/%21l%3Ab.c')).toBe('!l:b.c');
    expect(roomIdOfReference('https://matrix.to/#/#bans:b.c')).toBeNull();
    expect(roomIdOfReference('nonsense')).toBeNull();
  });

  it('writes a reference with the unencoded room ID', () => {
    expect(referenceForRoom('!l:b.c', ['x.example', 'y.example'])).toBe(
      'https://matrix.to/#/!l:b.c?via=x.example&via=y.example',
    );
    expect(referenceForRoom('!l:b.c', [])).toBe(
      'https://matrix.to/#/!l:b.c?via=b.c',
    );
    expect(referenceForRoom('!l:b.c', ['x.example:8448', 'a&via=b'])).toBe(
      'https://matrix.to/#/!l:b.c?via=x.example%3A8448&via=a%26via%3Db',
    );
    expect(referenceForRoom('!opaqueV12id', [])).toBe(
      'https://matrix.to/#/!opaqueV12id',
    );
  });
});

describe('withRoomWatched', () => {
  const other = 'https://matrix.to/#/!other:b.c?via=b.c';

  it('adds a room after the entries already there', () => {
    expect(
      withRoomWatched({ references: [other] }, '!l:b.c', { via: [] }),
    ).toEqual({ references: [other, 'https://matrix.to/#/!l:b.c?via=b.c'] });
  });

  it('starts the list when the account has none', () => {
    expect(
      withRoomWatched(undefined, '!l:b.c', { via: ['x.example'] }),
    ).toEqual({ references: ['https://matrix.to/#/!l:b.c?via=x.example'] });
  });

  it('leaves a room that is already watched as it was written', () => {
    const content = { references: ['https://matrix.to/#/!l:b.c?via=old'] };
    expect(withRoomWatched(content, '!l:b.c', { via: ['new'] })).toEqual(
      content,
    );
  });

  it('removes every reference to the room and nothing else', () => {
    expect(
      withRoomWatched(
        {
          references: [
            'https://matrix.to/#/!l:b.c',
            other,
            'https://matrix.to/#/%21l%3Ab.c?via=b.c',
          ],
        },
        '!l:b.c',
        null,
      ),
    ).toEqual({ references: [other] });
  });

  it('refuses to write over references that are not a list', () => {
    for (const watched of [{ via: [] }, null]) {
      expect(() =>
        withRoomWatched({ references: { '!l:b.c': true } }, '!l:b.c', watched),
      ).toThrow(PolicyListWriteError);
    }
  });

  it('keeps keys and entries it does not understand', () => {
    const content = {
      'org.example.note': { kept: true },
      references: ['https://matrix.to/#/#alias:b.c', { odd: 1 }, other],
    };
    expect(withRoomWatched(content, '!other:b.c', null)).toEqual({
      'org.example.note': { kept: true },
      references: ['https://matrix.to/#/#alias:b.c', { odd: 1 }],
    });
    expect(withRoomWatched(content, '!l:b.c', { via: [] })).toEqual({
      'org.example.note': { kept: true },
      references: [
        'https://matrix.to/#/#alias:b.c',
        { odd: 1 },
        other,
        'https://matrix.to/#/!l:b.c?via=b.c',
      ],
    });
  });
});
