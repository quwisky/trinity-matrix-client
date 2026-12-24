import { FuseV1Options } from '@electron/fuses';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const afterPack = createRequire(import.meta.url)('../afterPack.cjs') as ((
  ctx: unknown,
) => Promise<void>) & {
  fuseOptions: (electronPlatformName: string) => Record<string, unknown>;
  withChannelCache: (appUpdateYml: string, version: string) => string;
  nameChannelCache: (appInfo: { version: string }) => void;
};

function ctx(electronPlatformName: string) {
  return {
    electronPlatformName,
    appOutDir: '/out',
    packager: {
      appInfo: { productFilename: 'Trinity', version: '0.5.0' },
      getResourcesDir: (appOutDir: string) => `${appOutDir}/resources`,
      executableName: 'trinity',
    },
  };
}

// The fuse-flip itself needs a real packaged Electron binary (only exists during a
// `package` run), so these verify the module loads (@electron/fuses resolves), the
// per-platform binary path is derived correctly, a missing binary fails loudly rather
// than silently shipping an un-hardened build, and the option set handed to flipFuses
// is the hardened one.
describe('afterPack fuse hardening', () => {
  it('fails loudly when the packaged binary is missing', async () => {
    await expect(afterPack(ctx('linux'))).rejects.toThrow(/could not find/i);
  });

  it("gives Trinity Next's downloads their own folder", () => {
    const written =
      'provider: github\nchannel: next\nupdaterCacheDirName: trinity-desktop-updater\n';
    expect(afterPack.withChannelCache(written, '0.5.0-next.3')).toBe(
      'provider: github\nchannel: next\nupdaterCacheDirName: trinity-next-updater\n',
    );
    expect(afterPack.withChannelCache(written, '0.5.0')).toBe(written);
    // A changed electron-builder format must fail the build, not ship a shared folder.
    expect(() =>
      afterPack.withChannelCache('provider: github\n', '0.5.0-next.3'),
    ).toThrow(/updaterCacheDirName/);
  });

  it('names the folder for the targets that write app-update.yml later', () => {
    class AppInfo {
      constructor(readonly version: string) {}
      get updaterCacheDirName(): string {
        return 'trinity-desktop-updater';
      }
    }
    const next = new AppInfo('0.5.0-next.3');
    afterPack.nameChannelCache(next);
    expect(next.updaterCacheDirName).toBe('trinity-next-updater');

    const stable = new AppInfo('0.5.0');
    afterPack.nameChannelCache(stable);
    expect(stable.updaterCacheDirName).toBe('trinity-desktop-updater');

    expect(() =>
      afterPack.nameChannelCache({ version: '0.5.0-next.3' }),
    ).toThrow(/no longer names/);
  });

  it('targets the macOS app-bundle binary', async () => {
    await expect(afterPack(ctx('darwin'))).rejects.toThrow(
      /Trinity\.app\/Contents\/MacOS\/Trinity/,
    );
  });

  it('targets the linux executable by its executableName', async () => {
    await expect(afterPack(ctx('linux'))).rejects.toThrow(/\/out\/trinity/);
  });

  it('disables the code-injection fuses and pins the app to the asar', () => {
    const options = afterPack.fuseOptions('darwin');
    expect(options[FuseV1Options.RunAsNode]).toBe(false);
    expect(options[FuseV1Options.EnableNodeOptionsEnvironmentVariable]).toBe(
      false,
    );
    expect(options[FuseV1Options.EnableNodeCliInspectArguments]).toBe(false);
    expect(options[FuseV1Options.OnlyLoadAppFromAsar]).toBe(true);
  });

  it('encrypts cookies at rest and withholds file:// privileges on every platform', () => {
    for (const platform of ['darwin', 'win32', 'linux']) {
      const options = afterPack.fuseOptions(platform);
      expect(options[FuseV1Options.EnableCookieEncryption], platform).toBe(
        true,
      );
      expect(
        options[FuseV1Options.GrantFileProtocolExtraPrivileges],
        platform,
      ).toBe(false);
    }
  });

  it('validates the embedded asar header only where one is emitted', () => {
    for (const platform of ['darwin', 'win32']) {
      expect(
        afterPack.fuseOptions(platform)[
          FuseV1Options.EnableEmbeddedAsarIntegrityValidation
        ],
      ).toBe(true);
    }
    // Linux packages carry no integrity header, so asking for validation there
    // would only stop the app from starting.
    expect(
      afterPack.fuseOptions('linux')[
        FuseV1Options.EnableEmbeddedAsarIntegrityValidation
      ],
    ).toBeUndefined();
  });

  it('resets the ad-hoc darwin signature only on macOS', () => {
    expect(afterPack.fuseOptions('darwin').resetAdHocDarwinSignature).toBe(
      true,
    );
    expect(afterPack.fuseOptions('win32').resetAdHocDarwinSignature).toBe(
      false,
    );
  });
});
