import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { MatrixClient } from 'matrix-js-sdk';
import { MockProvider, ngMocks } from 'ng-mocks';
import { firstValueFrom } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IdentityService } from './identity.service';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { UnsupportedPhotoError } from '@trinity/data-access/media';

/**
 * The fakes here implement only the slice of MatrixClient the service touches, so the
 * widening cast lives at this one visible seam rather than implicitly at every stub site.
 */
const asClient = (fake: object): MatrixClient =>
  fake as unknown as MatrixClient;

function fakeClient(overrides: Record<string, unknown> = {}) {
  return {
    getUserId: vi.fn(() => '@me:hs'),
    getProfileInfo: vi
      .fn()
      .mockResolvedValue({ displayname: 'Alice', avatar_url: 'mxc://hs/a' }),
    setDisplayName: vi.fn().mockResolvedValue({}),
    setAvatarUrl: vi.fn().mockResolvedValue({}),
    uploadContent: vi.fn().mockResolvedValue({ content_uri: 'mxc://hs/new' }),
    doesServerSupportExtendedProfiles: vi.fn().mockResolvedValue(true),
    isVersionSupported: vi.fn().mockResolvedValue(true),
    getCapabilities: vi.fn().mockResolvedValue({}),
    getExtendedProfile: vi.fn().mockResolvedValue({}),
    setExtendedProfileProperty: vi.fn().mockResolvedValue(undefined),
    deleteExtendedProfileProperty: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

function setup(clientOverrides: Record<string, unknown> = {}) {
  const client = fakeClient(clientOverrides);
  const activeUserId = signal<string | null>('@me:hs');
  TestBed.configureTestingModule({
    providers: [
      IdentityService,
      MockProvider(MatrixClientService, {
        activeUserId: activeUserId.asReadonly(),
      }),
    ],
  });
  const matrix = TestBed.inject(MatrixClientService);
  // The service reads `matrix.instance` (a getter) for the SDK client; stub both
  // getters on the mock so it hands back our fake client.
  ngMocks.stubMember(matrix, 'instance', asClient(client));
  ngMocks.stubMember(matrix, 'isInitialized', true);
  ngMocks.stubMember(matrix, 'clientFor', () => asClient(client));
  return { svc: TestBed.inject(IdentityService), client, activeUserId };
}

describe('IdentityService', () => {
  beforeEach(() => TestBed.resetTestingModule());

  it('loads the profile and exposes the raw mxc avatar', async () => {
    const { svc, client } = setup();

    const profile = await firstValueFrom(svc.load());

    expect(client.getProfileInfo).toHaveBeenCalledWith('@me:hs');
    expect(profile).toMatchObject({
      userId: '@me:hs',
      displayName: 'Alice',
      avatarMxc: 'mxc://hs/a',
    });
    expect(svc.profile()).toEqual(profile); // mirrored into the signal
  });

  it('returns a raw-empty display name and no avatar when unset', async () => {
    const { svc } = setup({
      getProfileInfo: vi.fn().mockResolvedValue({}),
    });

    const profile = await firstValueFrom(svc.load());

    expect(profile.displayName).toBe(''); // raw; the UI renders `|| userId`
    expect(profile.avatarMxc).toBeNull();
  });

  it('treats a 404 (brand-new account) as an empty profile, not an error', async () => {
    const { svc } = setup({
      getProfileInfo: vi.fn().mockRejectedValue({ httpStatus: 404 }),
    });

    const profile = await firstValueFrom(svc.load());

    expect(profile).toMatchObject({
      userId: '@me:hs',
      displayName: '',
      avatarMxc: null,
    });
    expect(svc.profile()).toEqual(profile); // editor can still render + set one
  });

  it('maps a non-404 load failure to a typed safe failure', async () => {
    const { svc } = setup({
      getProfileInfo: vi.fn().mockRejectedValue({ httpStatus: 500 }),
    });

    await expect(firstValueFrom(svc.load())).rejects.toMatchObject({
      operation: 'load-own-profile',
      kind: 'server-failure',
      recovery: 'retry',
    });
  });

  it('sets the display name and patches the signal', async () => {
    const { svc, client } = setup();
    await firstValueFrom(svc.load());

    await firstValueFrom(svc.setDisplayName('  Bob  '));

    expect(client.setDisplayName).toHaveBeenCalledWith('Bob'); // trimmed
    expect(svc.profile()?.displayName).toBe('Bob');
  });

  it('clears the display name (sends empty, settles to raw-empty)', async () => {
    const { svc, client } = setup();
    await firstValueFrom(svc.load());

    await firstValueFrom(svc.setDisplayName('   '));

    expect(client.setDisplayName).toHaveBeenCalledWith('');
    expect(svc.profile()?.displayName).toBe(''); // raw; renders as the user id
  });

  it('uploads then sets a new avatar and patches the signal', async () => {
    const { svc, client } = setup();
    await firstValueFrom(svc.load());
    const file = new File([new Uint8Array([1])], 'me.png', {
      type: 'image/png',
    });

    await firstValueFrom(svc.setAvatar(file));

    expect(client.uploadContent).toHaveBeenCalledTimes(1);
    expect(client.setAvatarUrl).toHaveBeenCalledWith('mxc://hs/new');
    expect(svc.profile()?.avatarMxc).toBe('mxc://hs/new');
  });

  it('removes the avatar by sending an empty address', async () => {
    const { svc, client } = setup();
    await firstValueFrom(svc.load());

    await firstValueFrom(svc.removeAvatar());

    expect(client.setAvatarUrl).toHaveBeenCalledWith('');
    expect(svc.profile()?.avatarMxc).toBeNull();
  });

  it('reads an empty avatar address as no avatar', async () => {
    const { svc } = setup({
      getProfileInfo: vi
        .fn()
        .mockResolvedValue({ displayname: 'Bob', avatar_url: '' }),
    });

    expect((await firstValueFrom(svc.load())).avatarMxc).toBeNull();
    expect((await firstValueFrom(svc.lookup('@bob:hs'))).avatarMxc).toBeNull();
  });

  it('keeps the old avatar when the picked file cannot be a photo, and says why', async () => {
    const { svc, client } = setup();
    const file = new File(['<svg/>'], 'logo.svg', { type: 'image/svg+xml' });

    await expect(firstValueFrom(svc.setAvatar(file))).rejects.toBeInstanceOf(
      UnsupportedPhotoError,
    );
    expect(client.setAvatarUrl).not.toHaveBeenCalled();
  });

  it('fetches another user’s profile without touching the own-profile signal', async () => {
    const { svc, client } = setup({
      getProfileInfo: vi
        .fn()
        .mockResolvedValue({ displayname: 'Bob', avatar_url: 'mxc://hs/b' }),
    });

    const profile = await firstValueFrom(svc.lookup('@bob:hs'));

    expect(client.getProfileInfo).toHaveBeenCalledWith('@bob:hs');
    expect(profile).toEqual({
      userId: '@bob:hs',
      displayName: 'Bob',
      avatarMxc: 'mxc://hs/b',
    });
    expect(svc.profile()).toBeNull(); // the signed-in profile is left untouched
  });

  it('resolves an empty profile for a user the homeserver has none for', async () => {
    const { svc } = setup({
      getProfileInfo: vi
        .fn()
        .mockRejectedValue({ httpStatus: 404, errcode: 'M_NOT_FOUND' }),
    });

    expect(await firstValueFrom(svc.lookup('@ghost:hs'))).toEqual({
      userId: '@ghost:hs',
      displayName: '@ghost:hs',
      avatarMxc: null,
    });
  });

  it('does not publish a stale own profile after the active Account changes', async () => {
    let resolveProfile!: (value: { displayname: string }) => void;
    const pending = new Promise<{ displayname: string }>((resolve) => {
      resolveProfile = resolve;
    });
    const { svc, activeUserId } = setup({
      getProfileInfo: vi.fn(() => pending),
    });

    const load = firstValueFrom(svc.load());
    activeUserId.set('@other:hs');
    resolveProfile({ displayname: 'Old Account' });
    await load;

    expect(svc.profile()).toBeNull();
  });

  it('hides an already-loaded profile immediately when the active Account changes', async () => {
    const { svc, activeUserId } = setup();
    await firstValueFrom(svc.load());
    expect(svc.profile()?.userId).toBe('@me:hs');

    activeUserId.set('@other:hs');

    expect(svc.profile()).toBeNull();
  });

  describe('time zone', () => {
    const lookupWith = (profile: Record<string, unknown>) => {
      const { svc } = setup({
        getExtendedProfile: vi.fn().mockResolvedValue(profile),
      });
      return firstValueFrom(svc.lookupTimeZone('@bob:hs'));
    };

    it('reads the stable field', async () => {
      expect(await lookupWith({ 'm.tz': 'Europe/Budapest' })).toBe(
        'Europe/Budapest',
      );
    });

    it('reads the unstable field when the stable one is absent', async () => {
      expect(
        await lookupWith({ 'us.cloke.msc4175.tz': 'America/New_York' }),
      ).toBe('America/New_York');
    });

    it('prefers the stable field over the unstable one', async () => {
      expect(
        await lookupWith({
          'm.tz': 'Europe/Budapest',
          'us.cloke.msc4175.tz': 'America/New_York',
        }),
      ).toBe('Europe/Budapest');
    });

    it('accepts an alias the zone list leaves out', async () => {
      expect(await lookupWith({ 'm.tz': 'UTC' })).toBe('UTC');
    });

    it.each([
      ['a non-string', 42],
      ['an object', { zone: 'Europe/Budapest' }],
      ['an unknown zone', 'Mars/Olympus_Mons'],
      ['a huge string', 'Europe/'.padEnd(100_000, 'a')],
      ['control characters', 'Europe/Budapest\u0000\n'],
      ['markup', '<b>UTC</b>'],
      ['a bare offset', '+01:00'],
    ])('treats %s as absent', async (_name, value) => {
      expect(await lookupWith({ 'm.tz': value })).toBeNull();
    });

    it('asks nothing of a server without profile fields', async () => {
      const { svc, client } = setup({
        doesServerSupportExtendedProfiles: vi.fn().mockResolvedValue(false),
      });

      expect(await firstValueFrom(svc.lookupTimeZone('@bob:hs'))).toBeNull();
      expect(await firstValueFrom(svc.supportsTimeZone())).toBe(false);
      expect(client.getExtendedProfile).not.toHaveBeenCalled();
    });

    it('resolves no time zone for a user without a profile', async () => {
      const { svc } = setup({
        getExtendedProfile: vi
          .fn()
          .mockRejectedValue({ httpStatus: 404, errcode: 'M_NOT_FOUND' }),
      });

      expect(await firstValueFrom(svc.lookupTimeZone('@ghost:hs'))).toBeNull();
    });

    it('maps a failed read to a typed safe failure', async () => {
      const { svc } = setup({
        getExtendedProfile: vi.fn().mockRejectedValue({ httpStatus: 500 }),
      });

      await expect(
        firstValueFrom(svc.lookupTimeZone('@bob:hs')),
      ).rejects.toMatchObject({ operation: 'lookup-time-zone' });
    });

    describe('own profile', () => {
      const lookupOwnWith = (profile: Record<string, unknown>) => {
        const { svc, client } = setup({
          getExtendedProfile: vi.fn().mockResolvedValue(profile),
        });
        return { client, own: firstValueFrom(svc.lookupOwnTimeZone()) };
      };

      it('reads the signed-in user and reports a shared zone', async () => {
        const { client, own } = lookupOwnWith({ 'm.tz': 'Europe/Budapest' });

        expect(await own).toEqual({
          timeZone: 'Europe/Budapest',
          hasUnreadableValue: false,
        });
        expect(client.getExtendedProfile).toHaveBeenCalledWith('@me:hs');
      });

      it('reports nothing shared when neither field exists', async () => {
        expect(await lookupOwnWith({ displayname: 'Alice' }).own).toEqual({
          timeZone: null,
          hasUnreadableValue: false,
        });
      });

      it.each([
        ['the stable field', { 'm.tz': 'Mars/Olympus_Mons' }],
        ['the unstable field', { 'us.cloke.msc4175.tz': 42 }],
        ['a null value', { 'm.tz': null }],
      ])(
        'reports an unreadable value in %s as still public',
        async (_name, profile) => {
          expect(await lookupOwnWith(profile).own).toEqual({
            timeZone: null,
            hasUnreadableValue: true,
          });
        },
      );
    });

    it('removes the unstable field after writing the stable one', async () => {
      const { svc, client } = setup();

      await firstValueFrom(svc.shareTimeZone('Europe/Budapest'));

      expect(client.deleteExtendedProfileProperty).toHaveBeenCalledTimes(1);
      expect(client.deleteExtendedProfileProperty).toHaveBeenCalledWith(
        'us.cloke.msc4175.tz',
      );
    });

    it('removes the stable field after writing the unstable one', async () => {
      const { svc, client } = setup({
        isVersionSupported: vi.fn().mockResolvedValue(false),
      });

      await firstValueFrom(svc.shareTimeZone('Europe/Budapest'));

      expect(client.deleteExtendedProfileProperty).toHaveBeenCalledWith('m.tz');
    });

    it('shares when the other field name was never set', async () => {
      const { svc } = setup({
        deleteExtendedProfileProperty: vi
          .fn()
          .mockRejectedValue({ httpStatus: 404, errcode: 'M_NOT_FOUND' }),
      });

      await expect(
        firstValueFrom(svc.shareTimeZone('Europe/Budapest')),
      ).resolves.toBeDefined();
    });

    it('leaves the other field alone when the write fails', async () => {
      const { svc, client } = setup({
        setExtendedProfileProperty: vi
          .fn()
          .mockRejectedValue({ httpStatus: 500 }),
      });

      await expect(
        firstValueFrom(svc.shareTimeZone('Europe/Budapest')),
      ).rejects.toMatchObject({ operation: 'set-time-zone' });
      expect(client.deleteExtendedProfileProperty).not.toHaveBeenCalled();
    });

    it('writes the stable field when the server speaks Matrix 1.16', async () => {
      const { svc, client } = setup();

      await firstValueFrom(svc.shareTimeZone('Europe/Budapest'));

      expect(client.isVersionSupported).toHaveBeenCalledWith('v1.16');
      expect(client.setExtendedProfileProperty).toHaveBeenCalledWith(
        'm.tz',
        'Europe/Budapest',
      );
    });

    it('writes the unstable field on an older server', async () => {
      const { svc, client } = setup({
        isVersionSupported: vi.fn().mockResolvedValue(false),
      });

      await firstValueFrom(svc.shareTimeZone('Europe/Budapest'));

      expect(client.setExtendedProfileProperty).toHaveBeenCalledWith(
        'us.cloke.msc4175.tz',
        'Europe/Budapest',
      );
    });

    it('refuses to share a value that is not a time zone', async () => {
      const { svc, client } = setup();

      await expect(
        firstValueFrom(svc.shareTimeZone('Mars/Olympus_Mons')),
      ).rejects.toMatchObject({ operation: 'set-time-zone' });
      expect(client.setExtendedProfileProperty).not.toHaveBeenCalled();
    });

    it('deletes both field names when sharing stops', async () => {
      const { svc, client } = setup();

      await firstValueFrom(svc.stopSharingTimeZone());

      expect(client.deleteExtendedProfileProperty).toHaveBeenCalledWith('m.tz');
      expect(client.deleteExtendedProfileProperty).toHaveBeenCalledWith(
        'us.cloke.msc4175.tz',
      );
    });

    it('treats a field that was never set as already deleted', async () => {
      const { svc } = setup({
        deleteExtendedProfileProperty: vi
          .fn()
          .mockRejectedValue({ httpStatus: 404, errcode: 'M_NOT_FOUND' }),
      });

      await expect(firstValueFrom(svc.stopSharingTimeZone())).resolves.toEqual({
        timeZone: null,
        hasUnreadableValue: false,
      });
    });

    it('reports a delete the server refused', async () => {
      const { svc } = setup({
        deleteExtendedProfileProperty: vi
          .fn()
          .mockRejectedValue({ httpStatus: 500 }),
      });

      await expect(
        firstValueFrom(svc.stopSharingTimeZone()),
      ).rejects.toMatchObject({ operation: 'set-time-zone' });
    });

    describe('server rules for changing profile fields', () => {
      const withCapabilities = (
        capabilities: unknown,
        overrides: Record<string, unknown> = {},
      ) =>
        setup({
          getCapabilities: vi.fn().mockResolvedValue(capabilities),
          ...overrides,
        });
      const canChange = (
        capabilities: unknown,
        overrides: Record<string, unknown> = {},
      ) =>
        firstValueFrom(
          withCapabilities(capabilities, overrides).svc.canChangeTimeZone(),
        );

      it.each([
        ['no capability', {}],
        ['an enabled capability', { 'm.profile_fields': { enabled: true } }],
        [
          'the field on the allowed list',
          { 'm.profile_fields': { enabled: true, allowed: ['m.tz'] } },
        ],
        [
          'another field on the disallowed list',
          { 'm.profile_fields': { enabled: true, disallowed: ['org.x'] } },
        ],
        ['a malformed capability', { 'm.profile_fields': 'yes' }],
      ])('lets the time zone be changed with %s', async (_, capabilities) => {
        expect(await canChange(capabilities)).toBe(true);
      });

      it.each([
        ['a disabled capability', { 'm.profile_fields': { enabled: false } }],
        [
          'the field missing from the allowed list',
          { 'm.profile_fields': { enabled: true, allowed: ['displayname'] } },
        ],
        [
          'the field on the disallowed list',
          { 'm.profile_fields': { enabled: true, disallowed: ['m.tz'] } },
        ],
        [
          'a disabled capability under the pre-1.16 name',
          { 'uk.tcpip.msc4133.profile_fields': { enabled: false } },
        ],
      ])('forbids changing the time zone with %s', async (_, capabilities) => {
        expect(await canChange(capabilities)).toBe(false);
      });

      it('ignores the disallowed list when an allowed list is present', async () => {
        const capabilities = {
          'm.profile_fields': {
            enabled: true,
            allowed: ['m.tz'],
            disallowed: ['m.tz'],
          },
        };

        expect(await canChange(capabilities)).toBe(true);
      });

      it('checks the name an older server would be written under', async () => {
        const capabilities = {
          'm.profile_fields': { enabled: true, allowed: ['m.tz'] },
        };
        const isVersionSupported = vi.fn().mockResolvedValue(false);

        expect(await canChange(capabilities, { isVersionSupported })).toBe(
          false,
        );
      });

      it('assumes changes are allowed when the rules cannot be read', async () => {
        const { svc } = setup({
          getCapabilities: vi.fn().mockRejectedValue(new Error('offline')),
        });

        expect(await firstValueFrom(svc.canChangeTimeZone())).toBe(true);
      });

      it.each([
        [
          'lists under the pre-1.16 name',
          {
            'uk.tcpip.msc4133.profile_fields': {
              enabled: true,
              allowed: ['displayname'],
            },
          },
          false,
        ],
        [
          'a valid pre-1.16 capability beside a malformed stable one',
          {
            'm.profile_fields': 'yes',
            'uk.tcpip.msc4133.profile_fields': { enabled: false },
          },
          false,
        ],
        [
          'an empty allowed list',
          { 'm.profile_fields': { enabled: true, allowed: [] } },
          false,
        ],
        [
          'an allowed list that is not a list',
          { 'm.profile_fields': { enabled: true, allowed: 'displayname' } },
          true,
        ],
        [
          'a disallowed list that is not a list',
          { 'm.profile_fields': { enabled: true, disallowed: 'm.tz' } },
          true,
        ],
        ['no capabilities at all', undefined, true],
      ])('reads %s', async (_, capabilities, expected) => {
        expect(await canChange(capabilities)).toBe(expected);
      });

      it('leaves alone a field name the server forbids changing', async () => {
        const { svc, client } = withCapabilities({
          'm.profile_fields': { enabled: true, allowed: ['m.tz'] },
        });

        await firstValueFrom(svc.shareTimeZone('Europe/Budapest'));
        await firstValueFrom(svc.stopSharingTimeZone());

        expect(client.deleteExtendedProfileProperty.mock.calls).toEqual([
          ['m.tz'],
        ]);
      });

      it('deletes nothing when the server forbids every field', async () => {
        const { svc, client } = withCapabilities(
          { 'm.profile_fields': { enabled: false } },
          {
            getExtendedProfile: vi
              .fn()
              .mockResolvedValue({ 'm.tz': 'Asia/Tokyo' }),
          },
        );

        expect(await firstValueFrom(svc.stopSharingTimeZone())).toEqual({
          timeZone: 'Asia/Tokyo',
          hasUnreadableValue: false,
        });
        expect(client.deleteExtendedProfileProperty).not.toHaveBeenCalled();
      });

      it('reports the zone a forbidden field name still shares after sharing stops', async () => {
        const { svc } = withCapabilities(
          { 'm.profile_fields': { enabled: true, allowed: ['m.tz'] } },
          {
            getExtendedProfile: vi
              .fn()
              .mockResolvedValue({ 'us.cloke.msc4175.tz': 'Asia/Tokyo' }),
          },
        );

        expect(await firstValueFrom(svc.stopSharingTimeZone())).toEqual({
          timeZone: 'Asia/Tokyo',
          hasUnreadableValue: false,
        });
      });

      it('reports the stale zone a forbidden stable name still shares after a save', async () => {
        const { svc, client } = withCapabilities(
          { 'm.profile_fields': { enabled: true, disallowed: ['m.tz'] } },
          {
            isVersionSupported: vi.fn().mockResolvedValue(false),
            getExtendedProfile: vi.fn().mockResolvedValue({
              'm.tz': 'Asia/Tokyo',
              'us.cloke.msc4175.tz': 'Europe/Budapest',
            }),
          },
        );

        expect(
          await firstValueFrom(svc.shareTimeZone('Europe/Budapest')),
        ).toEqual({ timeZone: 'Asia/Tokyo', hasUnreadableValue: false });
        expect(client.deleteExtendedProfileProperty).not.toHaveBeenCalled();
      });

      it('reports another zone a forbidden unstable name still shares after a save', async () => {
        const { svc } = withCapabilities(
          {
            'm.profile_fields': {
              enabled: true,
              disallowed: ['us.cloke.msc4175.tz'],
            },
          },
          {
            getExtendedProfile: vi.fn().mockResolvedValue({
              'm.tz': 'Europe/Budapest',
              'us.cloke.msc4175.tz': 'Asia/Tokyo',
            }),
          },
        );

        expect(
          await firstValueFrom(svc.shareTimeZone('Europe/Budapest')),
        ).toEqual({ timeZone: 'Asia/Tokyo', hasUnreadableValue: false });
      });

      it('accepts the same zone left under a forbidden name', async () => {
        const { svc } = withCapabilities(
          { 'm.profile_fields': { enabled: true, allowed: ['m.tz'] } },
          {
            getExtendedProfile: vi.fn().mockResolvedValue({
              'm.tz': 'Europe/Budapest',
              'us.cloke.msc4175.tz': 'Europe/Budapest',
            }),
          },
        );

        expect(
          await firstValueFrom(svc.shareTimeZone('Europe/Budapest')),
        ).toEqual({ timeZone: 'Europe/Budapest', hasUnreadableValue: false });
      });

      it('trusts the write when every name was changeable and the re-read fails', async () => {
        const { svc } = setup({
          getExtendedProfile: vi.fn().mockRejectedValue({ httpStatus: 500 }),
        });

        expect(
          await firstValueFrom(svc.shareTimeZone('Europe/Budapest')),
        ).toEqual({ timeZone: 'Europe/Budapest', hasUnreadableValue: false });
        expect(await firstValueFrom(svc.stopSharingTimeZone())).toEqual({
          timeZone: null,
          hasUnreadableValue: false,
        });
      });

      it('fails when a name was forbidden and the re-read fails', async () => {
        const { svc } = withCapabilities(
          { 'm.profile_fields': { enabled: true, allowed: ['m.tz'] } },
          {
            getExtendedProfile: vi.fn().mockRejectedValue({ httpStatus: 500 }),
          },
        );

        await expect(
          firstValueFrom(svc.shareTimeZone('Europe/Budapest')),
        ).rejects.toMatchObject({ operation: 'set-time-zone' });
        await expect(
          firstValueFrom(svc.stopSharingTimeZone()),
        ).rejects.toMatchObject({ operation: 'set-time-zone' });
      });

      it('resolves with the zone the profile shows after a save', async () => {
        const { svc } = setup({
          getExtendedProfile: vi
            .fn()
            .mockResolvedValue({ 'm.tz': 'Europe/Budapest' }),
        });

        expect(
          await firstValueFrom(svc.shareTimeZone('Europe/Budapest')),
        ).toEqual({ timeZone: 'Europe/Budapest', hasUnreadableValue: false });
      });
    });
  });
});
