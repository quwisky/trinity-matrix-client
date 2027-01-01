import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { Configuration } from 'electron-builder';
import { describe, expect, it } from 'vitest';
import { builderConfigFor, mergeConfig } from '../electron-builder.config';
import { desktopEntryId } from './appimage-menu-entry';
import { CHANNEL_IDENTITY } from './release-channel';

const electronRoot = join(import.meta.dirname, '..');
const STABLE_VERSION = '0.5.0';
const NEXT_VERSION = '0.5.0-next.3';

/** electron-builder's own config loader (js-yaml for YAML, jiti for TypeScript). */
async function loadWithBuilder(file: string): Promise<unknown> {
  const fromBuilder = createRequire(
    createRequire(import.meta.url).resolve('electron-builder'),
  );
  const { getConfig } = fromBuilder('app-builder-lib/out/util/config/load') as {
    getConfig: (
      request: {
        readonly packageKey: string;
        readonly configFilename: string;
        readonly projectDir: string;
        readonly packageMetadata: null;
      },
      configPath: string,
    ) => Promise<{ readonly result: unknown }>;
  };
  const { result } = await getConfig(
    {
      packageKey: 'build',
      configFilename: 'electron-builder',
      projectDir: electronRoot,
      packageMetadata: null,
    },
    file,
  );
  return result;
}
const stable = (): Configuration => builderConfigFor(STABLE_VERSION).config;
const next = (): Configuration => builderConfigFor(NEXT_VERSION).config;

type Resource = { readonly from: string; readonly to: string };
const resources = (config: Configuration): Resource[] =>
  config.extraResources as Resource[];

/** electron-builder's expansion of the three macros the pinned file names use. */
const expand = (
  pattern: string | null | undefined,
  values: {
    readonly version: string;
    readonly arch: string;
    readonly ext: string;
  },
): string =>
  (pattern ?? '').replace(
    /\$\{(version|arch|ext)\}/g,
    (_match, key: 'version' | 'arch' | 'ext') => values[key],
  );

/** electron-builder's own schema check, reached through its app-builder-lib dependency. */
async function validate(config: Configuration): Promise<void> {
  const fromBuilder = createRequire(
    createRequire(import.meta.url).resolve('electron-builder'),
  );
  const { validateConfiguration } = fromBuilder(
    'app-builder-lib/out/util/config/config',
  ) as {
    validateConfiguration: (
      config: unknown,
      debug: { add: () => void; isEnabled: boolean },
    ) => Promise<void>;
  };
  await validateConfiguration(structuredClone(config), {
    add: () => undefined,
    isEnabled: false,
  });
}

describe('electron-builder config by release channel', () => {
  it('names the update metadata after the channel, so stable never reads a -next file', () => {
    const github = {
      provider: 'github',
      owner: 'quwisky',
      repo: 'trinity-matrix-client',
    };
    expect(stable().publish).toEqual({ ...github, channel: 'latest' });
    expect(next().publish).toEqual({ ...github, channel: 'next' });
  });

  it('packages a plain X.Y.Z version from electron-builder.yml exactly as written', async () => {
    expect(builderConfigFor(STABLE_VERSION)).toEqual({
      channel: 'stable',
      config: await loadWithBuilder('electron-builder.yml'),
    });
  });

  it("is what electron-builder loads from --config for electron/package.json's version", async () => {
    const { version } = JSON.parse(
      readFileSync(join(electronRoot, 'package.json'), 'utf8'),
    ) as { readonly version: string };
    expect(await loadWithBuilder('electron-builder.config.ts')).toEqual(
      builderConfigFor(version).config,
    );
  });

  it('turns an X.Y.Z-next.N version into Trinity Next', () => {
    const config = next();
    expect(builderConfigFor(NEXT_VERSION).channel).toBe('next');
    expect(config.appId).toBe('dev.trinityproject.trinity.next');
    expect(config.productName).toBe('Trinity Chat Next');
    expect(config.protocols).toEqual([
      {
        name: 'Trinity Next SSO Callback',
        schemes: ['dev.trinityproject.trinity.next'],
      },
    ]);
    expect(config.linux).toMatchObject({
      executableName: 'trinity-next',
      icon: 'build/next/icon.png',
    });
    expect(config.deb).toMatchObject({ packageName: 'trinity-next' });
    expect(config.mac?.icon).toBe('build/next/Trinity.icon');
    expect(config.win?.icon).toBe('build/next/icon.png');
  });

  it("names each app in macOS's camera and microphone prompts", () => {
    const prompts = (app: string) => ({
      NSCameraUsageDescription: `${app} uses the camera for video calls and to scan QR codes for device verification and linking new devices.`,
      NSMicrophoneUsageDescription: `${app} uses the microphone for calls and to record voice messages.`,
    });
    expect(stable().mac?.extendInfo).toEqual(prompts('Trinity Chat'));
    expect(next().mac?.extendInfo).toEqual(prompts('Trinity Chat Next'));
  });

  it('signs the macOS app and its helpers with the devices its prompts name', () => {
    for (const { mac } of [stable(), next()]) {
      expect(mac?.entitlementsInherit).toBe(mac?.entitlements);
      const plist = readFileSync(
        join(electronRoot, mac!.entitlements!),
        'utf8',
      );
      for (const device of ['camera', 'audio-input']) {
        expect(plist).toMatch(
          new RegExp(
            `<key>com\\.apple\\.security\\.device\\.${device}</key>\\s*<true/>`,
          ),
        );
      }
    }
  });

  it('keeps each internal name in the packaged package.json, where Electron reads it', () => {
    // Stable keeps electron/package.json's name; identity.spec.ts checks it.
    expect(next().extraMetadata).toEqual({
      productName: CHANNEL_IDENTITY.next.internalName,
    });
    expect(stable().extraMetadata).toBeUndefined();
  });

  it('keeps the names an installed Linux app is found by', () => {
    // The last released stable .deb installs /opt/Trinity/trinity-desktop as trinity-desktop.
    expect(stable().linux?.executableName).toBe('trinity-desktop');
    expect(stable().deb?.packageName).toBeUndefined();
    expect(next().linux?.executableName).toBe('trinity-next');
    expect(next().deb?.packageName).toBe('trinity-next');
  });

  it.each([STABLE_VERSION, NEXT_VERSION])(
    'names every release file after Trinity Chat for %s',
    (version) => {
      const { config } = builderConfigFor(version);
      expect(
        expand(config.dmg?.artifactName, {
          version,
          arch: 'arm64',
          ext: 'dmg',
        }),
      ).toBe(`Trinity-Chat-${version}-arm64.dmg`);
      expect(
        expand(config.mac?.artifactName, {
          version,
          arch: 'arm64',
          ext: 'zip',
        }),
      ).toBe(`Trinity-Chat-${version}-arm64-mac.zip`);
      expect(
        expand(config.nsis?.artifactName, { version, arch: 'x64', ext: 'exe' }),
      ).toBe(`Trinity-Chat-Setup-${version}.exe`);
      expect(
        expand(config.appImage?.artifactName, {
          version,
          arch: 'x86_64',
          ext: 'AppImage',
        }),
      ).toBe(`Trinity-Chat-${version}.AppImage`);
      expect(
        expand(config.deb?.artifactName, {
          version,
          arch: 'amd64',
          ext: 'deb',
        }),
      ).toBe(`trinity-chat_${version}_amd64.deb`);
    },
  );

  it('ships the same runtime resources, with the badged window and notification icon', () => {
    const swapped = resources(next()).map(({ from, to }) =>
      to === 'build/notificationIcon.png'
        ? { from: 'build/notificationIcon.png', to }
        : { from, to },
    );
    expect(swapped).toEqual(resources(stable()));
    expect(
      resources(next()).find(({ to }) => to === 'build/notificationIcon.png')
        ?.from,
    ).toBe('build/next/notificationIcon.png');
  });

  it('keeps the base configuration for everything Trinity Next does not override', () => {
    const config = next();
    const base = stable();
    expect(config.asar).toBe(base.asar);
    expect(config.afterPack).toBe(base.afterPack);
    expect(config.files).toEqual(base.files);
    expect(config.directories).toEqual(base.directories);
    expect(config.mac).toMatchObject({
      hardenedRuntime: true,
      entitlements: base.mac?.entitlements,
      target: base.mac?.target,
    });
    expect(config.nsis).toMatchObject({
      oneClick: false,
      perMachine: false,
      allowToChangeInstallationDirectory: true,
    });
  });

  it.each([STABLE_VERSION, NEXT_VERSION])(
    'agrees with the identity the main process uses for %s',
    (version) => {
      const { channel, config } = builderConfigFor(version);
      const identity = CHANNEL_IDENTITY[channel];
      expect(config.appId).toBe(identity.appId);
      expect(config.productName).toBe(identity.productName);
      const protocols = config.protocols as { readonly schemes: string[] }[];
      expect(protocols.flatMap((protocol) => protocol.schemes)).toEqual([
        identity.deepLinkScheme,
      ]);
    },
  );

  it.each([
    [STABLE_VERSION, 'trinity'],
    [NEXT_VERSION, 'trinity-next'],
  ])(
    'ties the window of %s to its menu entry by the class Electron gives it, %s',
    (version, windowClass) => {
      const { channel, config } = builderConfigFor(version);
      expect(config.linux?.desktop?.entry?.StartupWMClass).toBe(windowClass);
      expect(desktopEntryId(CHANNEL_IDENTITY[channel])).toBe(windowClass);
    },
  );

  it.each([STABLE_VERSION, NEXT_VERSION])(
    "keeps Chromium's sandbox on in the AppImage's menu entry for %s",
    (version) => {
      expect(builderConfigFor(version).config.appImage?.executableArgs).toEqual(
        [],
      );
    },
  );

  it.each([STABLE_VERSION, NEXT_VERSION])(
    'is a valid electron-builder configuration for %s',
    async (version) => {
      await validate(builderConfigFor(version).config);
    },
  );

  it.each(['0.5.0-beta.1', 'v0.5.0', '0.5.0-next'])(
    'refuses to package %s',
    (version) => {
      expect(() => builderConfigFor(version)).toThrow(
        /Unknown release channel/,
      );
    },
  );

  it('points at badged icons that are committed', () => {
    for (const file of [
      'build/next/icon.png',
      'build/next/notificationIcon.png',
      'build/next/Trinity.icon/icon.json',
    ]) {
      expect(existsSync(join(electronRoot, file)), file).toBe(true);
    }
  });
});

describe('mergeConfig', () => {
  it('merges objects key by key and replaces lists and values', () => {
    expect(
      mergeConfig(
        { a: { keep: 1, swap: 1 }, list: [1, 2], value: 'x' },
        { a: { swap: 2 }, list: [3], value: 'y' },
      ),
    ).toEqual({ a: { keep: 1, swap: 2 }, list: [3], value: 'y' });
  });

  it('leaves its inputs untouched', () => {
    const base = { a: { keep: 1 }, list: [1] };
    const overrides = { a: { add: 2 }, list: [2] };
    mergeConfig(base, overrides);
    expect(base).toEqual({ a: { keep: 1 }, list: [1] });
    expect(overrides).toEqual({ a: { add: 2 }, list: [2] });
  });
});

describe('packaging scripts', () => {
  const scripts = (
    JSON.parse(readFileSync(join(electronRoot, 'package.json'), 'utf8')) as {
      readonly scripts: Record<string, string>;
    }
  ).scripts;

  it('package every channel through electron-builder.config.ts', () => {
    const packaging = Object.entries(scripts).filter(([name]) =>
      name.startsWith('package'),
    );
    expect(packaging.map(([name]) => name).sort()).toEqual([
      'package',
      'package:all',
      'package:linux',
      'package:mac',
      'package:mac:signed',
      'package:win',
    ]);
    for (const [name, command] of packaging) {
      expect(command, name).toContain(
        'electron-builder --config electron-builder.config.ts',
      );
    }
  });

  it('signs whichever app the local macOS package produced', () => {
    expect(scripts['package:mac']).toContain('release/mac-arm64/*.app');
    expect(scripts['package:mac']).not.toContain('Trinity.app');
  });
});
