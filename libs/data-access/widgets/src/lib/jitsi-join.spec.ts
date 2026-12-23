import { describe, expect, it } from 'vitest';
import { resolveJitsiJoin } from './jitsi-join';
import type { RoomWidget } from './widget.model';

const CONFERENCE_ID = 'JitsiAbcdefghijklmnopqrstuvwx';

function jitsiWidget(
  data: Record<string, unknown>,
  overrides: Partial<RoomWidget> = {},
): RoomWidget {
  return {
    id: 'jitsi-widget',
    name: 'Jitsi',
    type: 'jitsi',
    rawUrl: 'https://app.example.org/jitsi.html?confId=FromTheUrl',
    data,
    creatorUserId: '@admin:example.org',
    waitForIframeLoad: true,
    sourceEventId: '$widget',
    ...overrides,
  };
}

function resolveWith(data: Record<string, unknown>) {
  return resolveJitsiJoin(
    jitsiWidget({ conferenceId: CONFERENCE_ID, ...data }),
  );
}

describe('resolveJitsiJoin', () => {
  it('builds the conference address from the widget domain and conference id', () => {
    expect(resolveWith({ domain: 'meet.example.org' })).toEqual({
      kind: 'open',
      url: `https://meet.example.org/${CONFERENCE_ID}`,
      host: 'meet.example.org',
      audioOnly: false,
    });
  });

  it.each(['jitsi', 'm.jitsi', ' M.Jitsi '])('reads a %j widget', (type) => {
    const join = resolveJitsiJoin(
      jitsiWidget(
        { domain: 'meet.example.org', conferenceId: CONFERENCE_ID },
        { type },
      ),
    );

    expect(join?.kind).toBe('open');
  });

  it('joins an audio-only conference with the camera off', () => {
    expect(
      resolveWith({ domain: 'meet.example.org', isAudioOnly: true }),
    ).toEqual({
      kind: 'open',
      url: `https://meet.example.org/${CONFERENCE_ID}#config.startWithVideoMuted=true`,
      host: 'meet.example.org',
      audioOnly: true,
    });
  });

  it('treats a non-boolean audio-only flag as a video conference', () => {
    const join = resolveWith({
      domain: 'meet.example.org',
      isAudioOnly: 'yes',
    });

    expect(join).toMatchObject({ kind: 'open', audioOnly: false });
  });

  it('keeps a port and lowercases the host', () => {
    expect(resolveWith({ domain: 'Meet.Example.org:8443' })).toMatchObject({
      url: `https://meet.example.org:8443/${CONFERENCE_ID}`,
      host: 'meet.example.org:8443',
    });
  });

  it('accepts a punycode label below the top-level domain', () => {
    expect(resolveWith({ domain: 'xn--mnchen-3ya.example' })).toMatchObject({
      url: `https://xn--mnchen-3ya.example/${CONFERENCE_ID}`,
      host: 'xn--mnchen-3ya.example',
    });
  });

  it.each([
    ['a scheme', 'https://meet.example.org'],
    ['a javascript scheme', 'javascript:alert(1)'],
    ['a path', 'meet.example.org/evil'],
    ['a query', 'meet.example.org?x=1'],
    ['a fragment', 'meet.example.org#x'],
    ['credentials', 'user@meet.example.org'],
    ['a password', 'user:pass@meet.example.org'],
    ['a space', 'meet.example .org'],
    ['a trailing newline', 'meet.example.org\n'],
    ['a control character', 'meet.exa\u0000mple.org'],
    ['a unicode look-alike', 'mеet.example.org'],
    ['a full-width dot', 'meet。example.org'],
    ['a backslash', 'meet.example.org\\evil.example'],
    ['an out-of-range port', 'meet.example.org:99999'],
    ['a non-numeric port', 'meet.example.org:https'],
    ['a host the URL parser rewrites', '0x7f.1'],
    ['an empty label', 'meet..example.org'],
    ['the default port, which the parsed host drops', 'meet.example.org:443'],
    ['this device', 'localhost'],
    ['this device and a port', 'localhost:8443'],
    ['a single-label intranet name', 'router'],
    ['a loopback address', '127.0.0.1'],
    ['a private network address', '192.168.1.1'],
    ['a link-local address', '169.254.169.254'],
    ['an IPv6 address', '[::1]'],
    ['a numeric last label', 'meet.example.123'],
    ['an empty string', ''],
    ['a number', 42],
    ['null', null],
    ['an object', { host: 'meet.example.org' }],
  ])('rejects a domain with %s', (_label, domain) => {
    expect(resolveWith({ domain })).toBeNull();
  });

  it.each([
    ['a slash', 'room/other'],
    ['a parent segment', '..'],
    ['an encoded slash', 'room%2Fother'],
    ['a query', 'room?jwt=abc'],
    ['a fragment', 'room#config.x=1'],
    ['a space', 'my room'],
    ['a control character', 'room\u0000'],
    ['unicode', 'szoba-é'],
    ['more than 128 characters', 'a'.repeat(129)],
    ['an empty string', ''],
    ['a number', 7],
    ['null', null],
  ])('rejects a conference id with %s', (_label, conferenceId) => {
    expect(
      resolveJitsiJoin(
        jitsiWidget({ domain: 'meet.example.org', conferenceId }),
      ),
    ).toBeNull();
  });

  it('accepts a conference id of exactly 128 characters', () => {
    const conferenceId = 'a'.repeat(128);

    const join = resolveJitsiJoin(
      jitsiWidget({ domain: 'meet.example.org', conferenceId }),
    );

    expect(join).toMatchObject({
      url: `https://meet.example.org/${conferenceId}`,
    });
  });

  it('reports a conference that needs a homeserver-issued sign-in instead of an address', () => {
    expect(
      resolveWith({ domain: 'meet.example.org', auth: 'openidtoken-jwt' }),
    ).toEqual({ kind: 'sign-in-required' });
  });

  it.each([['another-scheme'], [true], [null]])(
    'rejects an authentication mode it does not know: %j',
    (auth) => {
      expect(resolveWith({ domain: 'meet.example.org', auth })).toBeNull();
    },
  );

  it.each([
    ['neither a domain nor a conference id', {}],
    ['no domain', { conferenceId: CONFERENCE_ID }],
    ['no conference id', { domain: 'meet.example.org' }],
  ])('offers nothing for a widget with %s in its data', (_label, data) => {
    const join = resolveJitsiJoin(
      jitsiWidget(data, {
        rawUrl: `https://scalar.example.org/jitsi.html?confId=${CONFERENCE_ID}`,
      }),
    );

    expect(join).toBeNull();
  });

  it.each(['m.call', 'm.custom', 'm.etherpad'])(
    'ignores a %s widget',
    (type) => {
      const join = resolveJitsiJoin(
        jitsiWidget(
          { domain: 'meet.example.org', conferenceId: CONFERENCE_ID },
          { type },
        ),
      );

      expect(join).toBeNull();
    },
  );
});
