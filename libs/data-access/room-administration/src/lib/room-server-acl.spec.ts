import { describe, expect, it } from 'vitest';
import {
  SERVER_ACL_MAX_ENTRIES,
  SERVER_ACL_MAX_ENTRY_LENGTH,
  isServerDenied,
  serverAclFromContent,
  serverAclRefusal,
  serverNameOfUserId,
  visibleServerName,
  type RoomServerAcl,
} from './room-server-acl';

const acl = (change: Partial<RoomServerAcl> = {}): RoomServerAcl => ({
  allow: ['*'],
  deny: [],
  allowIpLiterals: true,
  ...change,
});

describe('serverAclFromContent', () => {
  it('allows every server when the room has no ACL event', () => {
    expect(serverAclFromContent(undefined)).toEqual({
      allow: ['*'],
      deny: [],
      allowIpLiterals: true,
      truncated: false,
    });
  });

  it('reads the lists and the IP-literal flag of an event', () => {
    expect(
      serverAclFromContent({
        allow: ['*'],
        deny: ['evil.example', '*.evil.example'],
        allow_ip_literals: false,
      }),
    ).toEqual({
      allow: ['*'],
      deny: ['evil.example', '*.evil.example'],
      allowIpLiterals: false,
      truncated: false,
    });
  });

  it('gives an event without lists the spec defaults, which deny every server', () => {
    const current = serverAclFromContent({});

    expect(current).toMatchObject({
      allow: [],
      deny: [],
      allowIpLiterals: true,
    });
    expect(isServerDenied(current, 'hs.example')).toBe(true);
  });

  it.each([null, 'nonsense', 7, []])(
    'reads malformed content %j as an event without fields',
    (content) => {
      expect(serverAclFromContent(content)).toMatchObject({
        allow: [],
        deny: [],
        allowIpLiterals: true,
      });
    },
  );

  it('drops malformed lists and entries and keeps IP literals unless the flag is exactly false', () => {
    expect(
      serverAclFromContent({
        allow: 'everyone',
        deny: ['evil.example', 7, null, { server: 'x' }],
        allow_ip_literals: 'false',
      }),
    ).toMatchObject({
      allow: [],
      deny: ['evil.example'],
      allowIpLiterals: true,
    });
  });

  it('reads a repeated entry once, and does not count repeats towards the cap', () => {
    const deny = Array.from(
      { length: SERVER_ACL_MAX_ENTRIES + 1 },
      () => 'evil.example',
    );

    expect(serverAclFromContent({ allow: ['*', '*'], deny })).toEqual({
      allow: ['*'],
      deny: ['evil.example'],
      allowIpLiterals: true,
      truncated: false,
    });
  });

  it('cuts an over-long list short and says so', () => {
    const deny = Array.from(
      { length: SERVER_ACL_MAX_ENTRIES + 1 },
      (_, index) => `s${index}.example`,
    );

    const current = serverAclFromContent({ allow: ['*'], deny });

    expect(current.deny).toHaveLength(SERVER_ACL_MAX_ENTRIES);
    expect(current.truncated).toBe(true);
  });
});

describe('isServerDenied', () => {
  it('denies a server that matches a deny entry even when allow matches too', () => {
    const rules = acl({ deny: ['*.evil.example'] });

    expect(isServerDenied(rules, 'chat.evil.example')).toBe(true);
    expect(isServerDenied(rules, 'good.example')).toBe(false);
  });

  it('denies a server that no allow entry matches', () => {
    const rules = acl({ allow: ['good.example'] });

    expect(isServerDenied(rules, 'good.example')).toBe(false);
    expect(isServerDenied(rules, 'other.example')).toBe(true);
    expect(isServerDenied(acl({ allow: [] }), 'good.example')).toBe(true);
  });

  it('compares without the port', () => {
    expect(
      isServerDenied(acl({ deny: ['evil.example'] }), 'evil.example:8448'),
    ).toBe(true);
    expect(
      isServerDenied(acl({ allow: ['good.example'] }), 'good.example:8448'),
    ).toBe(false);
  });

  it('denies IP literals only while they are not allowed', () => {
    const noLiterals = acl({ allowIpLiterals: false });

    expect(isServerDenied(noLiterals, '10.0.0.1')).toBe(true);
    expect(isServerDenied(noLiterals, '10.0.0.1:8448')).toBe(true);
    expect(isServerDenied(noLiterals, '[2001:db8::1]:8448')).toBe(true);
    expect(isServerDenied(noLiterals, 'hs.example')).toBe(false);
    expect(isServerDenied(acl(), '10.0.0.1')).toBe(false);
    expect(isServerDenied(acl(), '[2001:db8::1]:8448')).toBe(false);
  });

  it('errs towards denied where homeservers disagree about case', () => {
    expect(
      isServerDenied(acl({ deny: ['EVIL.example'] }), 'evil.example'),
    ).toBe(true);
    expect(
      isServerDenied(acl({ allow: ['GOOD.example'] }), 'good.example'),
    ).toBe(true);
  });
});

describe('serverAclRefusal', () => {
  it('accepts an ACL that leaves the own server in', () => {
    expect(
      serverAclRefusal(acl({ deny: ['evil.example'] }), 'hs.example'),
    ).toBeNull();
  });

  it('refuses when a deny entry matches the own server', () => {
    expect(
      serverAclRefusal(acl({ deny: ['*.example'] }), 'hs.example'),
    ).toEqual({
      reason: 'own-server-denied',
      server: 'hs.example',
    });
  });

  it('refuses when no allow entry matches the own server', () => {
    expect(
      serverAclRefusal(acl({ allow: ['other.example'] }), 'hs.example'),
    ).toEqual({ reason: 'own-server-denied', server: 'hs.example' });
  });

  it('refuses turning IP literals off from a server named by an IP address', () => {
    expect(
      serverAclRefusal(acl({ allowIpLiterals: false }), '127.0.0.1:8448'),
    ).toEqual({ reason: 'own-server-denied', server: '127.0.0.1:8448' });
  });

  it.each([
    ['an empty entry', ''],
    ['a space', 'evil example'],
    ['a tab', 'evil\t.example'],
    ['a line break', 'evil.example\n'],
    ['a control character', 'evil\u0000.example'],
    ['a port', 'evil.example:8448'],
    ['an over-long entry', 'a'.repeat(SERVER_ACL_MAX_ENTRY_LENGTH + 1)],
  ])('refuses %s without changing it', (_name, entry) => {
    expect(serverAclRefusal(acl({ deny: [entry] }), 'hs.example')).toEqual({
      reason: 'invalid-entry',
      entry,
    });
    expect(
      serverAclRefusal(acl({ allow: ['*', entry] }), 'hs.example'),
    ).toEqual({ reason: 'invalid-entry', entry });
  });

  it('accepts globs and a bracketed IPv6 literal as entries', () => {
    expect(
      serverAclRefusal(
        acl({ deny: ['*.evil.example', 'evil?.example', '[2001:db8::1]'] }),
        'hs.example',
      ),
    ).toBeNull();
  });

  it.each([
    ['a zero-width space', 'evil\u200B.example'],
    ['a right-to-left override', 'evil\u202Eelpmaxe.'],
  ])('refuses %s, which would hide what the entry matches', (_name, entry) => {
    expect(serverAclRefusal(acl({ deny: [entry] }), 'hs.example')).toEqual({
      reason: 'invalid-entry',
      entry,
    });
  });

  it('refuses an empty allow list instead of writing * for it', () => {
    expect(
      serverAclRefusal(
        acl({ allow: [], deny: ['evil.example'] }),
        'hs.example',
      ),
    ).toEqual({ reason: 'empty-allow' });
  });

  it('refuses when the own server is not known, after the other checks', () => {
    expect(serverAclRefusal(acl(), null)).toEqual({
      reason: 'own-server-unknown',
    });
    expect(serverAclRefusal(acl({ deny: ['a b'] }), null)).toEqual({
      reason: 'invalid-entry',
      entry: 'a b',
    });
  });

  it.each([
    ['a deny entry in another case', acl({ deny: ['HS.Example'] })],
    ['a deny entry of *', acl({ deny: ['*'] })],
    ['a deny entry with ?', acl({ deny: ['hs.exampl?'] })],
  ])('refuses %s that matches the own server', (_name, rules) => {
    expect(serverAclRefusal(rules, 'hs.example')?.reason).toBe(
      'own-server-denied',
    );
  });

  it('refuses a list with too many entries', () => {
    const deny = Array.from(
      { length: SERVER_ACL_MAX_ENTRIES + 1 },
      (_, index) => `s${index}.test`,
    );

    expect(serverAclRefusal(acl({ deny }), 'hs.example')).toEqual({
      reason: 'too-many-entries',
    });
  });
});

describe('serverNameOfUserId', () => {
  it('is everything after the first colon, port included', () => {
    expect(serverNameOfUserId('@a:hs.example')).toBe('hs.example');
    expect(serverNameOfUserId('@a:hs.example:8448')).toBe('hs.example:8448');
    expect(serverNameOfUserId('nonsense')).toBeNull();
    expect(serverNameOfUserId('@a:')).toBeNull();
  });
});

describe('visibleServerName', () => {
  it('leaves an ordinary server name or glob as it is', () => {
    expect(visibleServerName('*.evil.example')).toBe('*.evil.example');
    expect(visibleServerName('[2001:db8::1]')).toBe('[2001:db8::1]');
  });

  it('spells out whitespace, zero-width and bidi characters', () => {
    expect(visibleServerName('evil\u200B.example')).toBe(
      'evil\\u{200B}.example',
    );
    expect(visibleServerName('a b')).toBe('a\\u{20}b');
    expect(visibleServerName('\u202Eelpmaxe')).toBe('\\u{202E}elpmaxe');
  });
});
