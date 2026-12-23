import { TestBed } from '@angular/core/testing';
import { MockProvider } from 'ng-mocks';
import { firstValueFrom } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { RoomActionPermissionsService } from './room-action-permissions.service';
import { RoomAdministrationError } from './room-administration-error';
import { SERVER_ACL_MAX_ENTRIES, type RoomServerAcl } from './room-server-acl';
import { RoomServerAclService } from './room-server-acl.service';

const TARGET = {
  accountId: '@me:hs.example',
  roomId: '!r:hs.example',
} as const;

const change = (acl: Partial<RoomServerAcl> = {}): RoomServerAcl => ({
  allow: ['*'],
  deny: [],
  allowIpLiterals: true,
  ...acl,
});

function setup(
  opts: {
    content?: unknown;
    maySend?: boolean;
    me?: string;
    members?: readonly string[];
    signedOut?: boolean;
  } = {},
) {
  const sendStateEvent = vi.fn().mockResolvedValue({});
  const room = {
    getJoinedMembers: () => (opts.members ?? []).map((userId) => ({ userId })),
    getLiveTimeline: () => ({
      getState: () => ({
        getStateEvents: (type: string) =>
          type === 'm.room.server_acl' && opts.content !== undefined
            ? { getContent: () => opts.content }
            : null,
      }),
    }),
  };
  const client = {
    sendStateEvent,
    getRoom: () => room,
    getUserId: () => opts.me ?? '@me:hs.example',
  };
  const permission = {
    available: opts.maySend ?? true,
    reasonKey:
      opts.maySend === false ? ('roomPermission.serverAcl' as const) : null,
  };
  TestBed.configureTestingModule({
    providers: [
      RoomServerAclService,
      MockProvider(MatrixClientService, {
        clientFor: (() => (opts.signedOut ? null : client)) as never,
      }),
      MockProvider(RoomActionPermissionsService, {
        settingsFor: (() => ({ serverAcl: permission })) as never,
        assert: (availability: { available: boolean }) => {
          if (!availability.available) throw new Error('Not allowed.');
        },
      }),
    ],
  });
  return { svc: TestBed.inject(RoomServerAclService), sendStateEvent };
}

async function refusalOf(write: Promise<void>): Promise<unknown> {
  const error = await write.then(
    () => null,
    (cause: unknown) => cause,
  );
  expect(error).toBeInstanceOf(RoomAdministrationError);
  return (error as RoomAdministrationError).messageKey;
}

describe('RoomServerAclService', () => {
  it('reads a room without an ACL event as allowing every server', () => {
    expect(setup().svc.current(TARGET)).toEqual({
      allow: ['*'],
      deny: [],
      allowIpLiterals: true,
      truncated: false,
    });
  });

  it('reads the ACL event of the room', () => {
    const { svc } = setup({
      content: {
        allow: ['*'],
        deny: ['evil.example'],
        allow_ip_literals: false,
      },
    });

    expect(svc.current(TARGET)).toMatchObject({
      deny: ['evil.example'],
      allowIpLiterals: false,
    });
  });

  it('setServerAcl is cold and writes the three fields of m.room.server_acl', async () => {
    const { svc, sendStateEvent } = setup();

    const write = svc.setServerAcl(
      TARGET,
      change({ deny: ['evil.example'], allowIpLiterals: false }),
    );
    expect(sendStateEvent).not.toHaveBeenCalled();
    await firstValueFrom(write);

    expect(sendStateEvent.mock.calls).toEqual([
      [
        '!r:hs.example',
        'm.room.server_acl',
        { allow: ['*'], deny: ['evil.example'], allow_ip_literals: false },
        '',
      ],
    ]);
  });

  it('refuses an empty allow list, which would deny every server', async () => {
    const { svc, sendStateEvent } = setup();

    expect(
      await refusalOf(
        firstValueFrom(svc.setServerAcl(TARGET, change({ allow: [] }))),
      ),
    ).toBe('roomSettings.serverAcl.emptyAllow');
    expect(sendStateEvent).not.toHaveBeenCalled();
  });

  it.each([{ deny: ['old.example'] }, { allow: '*' }, { allow: [] }])(
    'does not open a room whose ACL %j denies every server',
    async (content) => {
      const { svc, sendStateEvent } = setup({ content });
      const current = svc.current(TARGET);

      const write = svc.setServerAcl(TARGET, {
        ...current,
        deny: [...current.deny, 'evil.example'],
      });

      expect(await refusalOf(firstValueFrom(write))).toBe(
        'roomSettings.serverAcl.emptyAllow',
      );
      expect(sendStateEvent).not.toHaveBeenCalled();
    },
  );

  it('refuses to write when the own server cannot be determined', async () => {
    const { svc, sendStateEvent } = setup({ me: 'nonsense' });
    const acl = change({ deny: ['evil.example'] });

    expect(await refusalOf(firstValueFrom(svc.setServerAcl(TARGET, acl)))).toBe(
      'roomSettings.serverAcl.ownServerUnknown',
    );
    expect(svc.refusal(TARGET, acl)).toEqual({ reason: 'own-server-unknown' });
    expect(sendStateEvent).not.toHaveBeenCalled();
  });

  it('still checks the entries when the own server cannot be determined', () => {
    const { svc } = setup({ me: 'nonsense' });

    expect(svc.refusal(TARGET, change({ deny: ['a b'] }))?.reason).toBe(
      'invalid-entry',
    );
  });

  it('keeps the keys of the current event that it does not know', async () => {
    const { svc, sendStateEvent } = setup({
      content: { allow: ['*'], deny: [], 'org.example.note': 'kept' },
    });

    await firstValueFrom(
      svc.setServerAcl(TARGET, change({ deny: ['evil.example'] })),
    );

    expect(sendStateEvent.mock.calls[0][2]).toEqual({
      allow: ['*'],
      deny: ['evil.example'],
      allow_ip_literals: true,
      'org.example.note': 'kept',
    });
  });

  it.each([
    [
      'a mixed-case deny entry',
      change({ deny: ['Hs.EXAMPLE'] }),
      '@me:hs.example',
    ],
    ['a deny entry of *', change({ deny: ['*'] }), '@me:hs.example'],
    ['a deny entry with ?', change({ deny: ['hs.exa?ple'] }), '@me:hs.example'],
    [
      'IP literals turned off for a bracketed IPv6 server',
      change({ allowIpLiterals: false }),
      '@me:[2001:db8::1]:8448',
    ],
    [
      'a deny entry for a bracketed IPv6 server',
      change({ deny: ['[2001:db8::1]'] }),
      '@me:[2001:db8::1]:8448',
    ],
  ])('refuses %s that shuts out the own server', async (_name, acl, me) => {
    const { svc, sendStateEvent } = setup({ me });

    expect(await refusalOf(firstValueFrom(svc.setServerAcl(TARGET, acl)))).toBe(
      'roomSettings.serverAcl.ownServerBlocked',
    );
    expect(sendStateEvent).not.toHaveBeenCalled();
  });

  it('refuses a role that may not send m.room.server_acl', async () => {
    const { svc, sendStateEvent } = setup({ maySend: false });

    await expect(
      firstValueFrom(
        svc.setServerAcl(TARGET, change({ deny: ['evil.example'] })),
      ),
    ).rejects.toThrow('Not allowed.');
    expect(sendStateEvent).not.toHaveBeenCalled();
  });

  it('refuses when the account is signed out', async () => {
    const { svc } = setup({ signedOut: true });

    await expect(
      firstValueFrom(svc.setServerAcl(TARGET, change())),
    ).rejects.toThrow('Not signed in.');
  });

  it.each([
    ['a deny entry matches it', change({ deny: ['hs.*'] }), '@me:hs.example'],
    [
      'no allow entry matches it',
      change({ allow: ['other.example'] }),
      '@me:hs.example',
    ],
    [
      'it is an IP literal and those are turned off',
      change({ allowIpLiterals: false }),
      '@me:10.0.0.1:8448',
    ],
  ])('refuses to block the own server when %s', async (_name, acl, me) => {
    const { svc, sendStateEvent } = setup({ me });

    expect(await refusalOf(firstValueFrom(svc.setServerAcl(TARGET, acl)))).toBe(
      'roomSettings.serverAcl.ownServerBlocked',
    );
    expect(svc.refusal(TARGET, acl)?.reason).toBe('own-server-denied');
    expect(sendStateEvent).not.toHaveBeenCalled();
  });

  it('refuses an invalid entry instead of repairing it', async () => {
    const { svc, sendStateEvent } = setup();
    const acl = change({ deny: [' evil.example'] });

    expect(await refusalOf(firstValueFrom(svc.setServerAcl(TARGET, acl)))).toBe(
      'roomSettings.serverAcl.invalidEntry',
    );
    expect(svc.refusal(TARGET, acl)).toEqual({
      reason: 'invalid-entry',
      entry: ' evil.example',
    });
    expect(sendStateEvent).not.toHaveBeenCalled();
  });

  it('refuses too many entries', async () => {
    const { svc, sendStateEvent } = setup();
    const deny = Array.from(
      { length: SERVER_ACL_MAX_ENTRIES + 1 },
      (_, index) => `s${index}.test`,
    );

    expect(
      await refusalOf(
        firstValueFrom(svc.setServerAcl(TARGET, change({ deny }))),
      ),
    ).toBe('roomSettings.serverAcl.tooManyEntries');
    expect(sendStateEvent).not.toHaveBeenCalled();
  });

  it('refuses to overwrite an ACL that is too long to have been read whole', async () => {
    const deny = Array.from(
      { length: SERVER_ACL_MAX_ENTRIES + 1 },
      (_, index) => `s${index}.test`,
    );
    const { svc, sendStateEvent } = setup({ content: { allow: ['*'], deny } });

    expect(
      await refusalOf(
        firstValueFrom(
          svc.setServerAcl(TARGET, change({ deny: ['evil.example'] })),
        ),
      ),
    ).toBe('roomSettings.serverAcl.tooManyEntries');
    expect(sendStateEvent).not.toHaveBeenCalled();
  });

  it('lists the servers with joined members that the change would newly block', () => {
    const { svc } = setup({
      content: { allow: ['*'], deny: ['old.example'] },
      members: [
        '@me:hs.example',
        '@a:evil.example',
        '@b:evil.example',
        '@c:chat.evil.example:8448',
        '@d:good.example',
        '@e:old.example',
      ],
    });

    expect(
      svc.memberServersNewlyDenied(
        TARGET,
        change({ deny: ['old.example', 'evil.example', '*.evil.example'] }),
      ),
    ).toEqual(['evil.example', 'chat.evil.example:8448']);
  });

  it('counts a member server as allowed today when an allow entry matches it in another case', () => {
    const { svc } = setup({
      content: { allow: ['hs.example', '*.Example.org'] },
      members: ['@me:hs.example', '@a:a.example.org'],
    });

    expect(
      svc.memberServersNewlyDenied(TARGET, change({ allow: ['hs.example'] })),
    ).toEqual(['a.example.org']);
  });

  it('lists no member servers when the change blocks none of them', () => {
    const { svc } = setup({ members: ['@me:hs.example', '@d:good.example'] });

    expect(
      svc.memberServersNewlyDenied(TARGET, change({ deny: ['evil.example'] })),
    ).toEqual([]);
  });
});
