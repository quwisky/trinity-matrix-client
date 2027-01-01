import { AppImageUpdater } from 'electron-updater';
import { MacUpdater } from 'electron-updater/out/MacUpdater';
import { GitHubProvider } from 'electron-updater/out/providers/GitHubProvider';
import { findFile } from 'electron-updater/out/providers/Provider';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

/**
 * electron-updater's own release selection, against a feed shaped like this repository's:
 * a bump of the library must not change which release each app reads.
 */
const FEED_TAGS = ['v1.3.0-next.2', 'v1.2.1', 'v1.3.0-next.1', 'v1.2.0'];
const LATEST_STABLE = 'v1.2.1';

const feed = `<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom">${FEED_TAGS.map(
  (tag) =>
    `<entry><link rel="alternate" type="text/html" href="https://github.com/quwisky/trinity-matrix-client/releases/tag/${tag}"/><title>${tag}</title><content>notes</content></entry>`,
).join('')}</feed>`;

/** GitHub's answers to the updater, with the update metadata a test gives. */
const requests =
  (metadata: (path: string) => string) =>
  async ({ path }: { path: string }): Promise<string> => {
    if (path.endsWith('/releases.atom')) return feed;
    if (path.endsWith('/releases/latest')) {
      return JSON.stringify({ tag_name: LATEST_STABLE });
    }
    return metadata(path);
  };

/** The metadata file the provider asked for, and the release it took it from. */
async function selected(
  currentVersion: string,
  allowPrerelease: boolean,
  channel: string,
): Promise<{ tag: string; file: string }> {
  let file = '';
  const request = requests((path) => {
    file = path.slice(path.lastIndexOf('/') + 1);
    const tag = path.split('/').at(-2) ?? '';
    return `version: ${tag.slice(1)}\nfiles: []\npath: x\nsha512: x\n`;
  });
  const provider = new GitHubProvider(
    {
      provider: 'github',
      owner: 'quwisky',
      repo: 'trinity-matrix-client',
      channel,
    },
    {
      allowPrerelease,
      channel: null,
      currentVersion,
      fullChangelog: false,
    } as never,
    {
      isUseMultipleRangeRequest: false,
      platform: 'darwin',
      executor: { request },
    } as never,
  );
  const { tag } = await provider.getLatestVersion();
  return { tag, file };
}

describe('electron-updater release selection', () => {
  it('gives stable Trinity the latest stable release, never a newer -next one', async () => {
    await expect(selected('1.2.0', false, 'latest')).resolves.toEqual({
      tag: 'v1.2.1',
      file: 'latest-mac.yml',
    });
  });

  it('gives Trinity Next the newest -next release, never a stable one', async () => {
    await expect(selected('1.3.0-next.1', true, 'next')).resolves.toEqual({
      tag: 'v1.3.0-next.2',
      file: 'next-mac.yml',
    });
    // Also when a stable release is the newest in the feed.
    await expect(selected('1.1.0-next.5', true, 'next')).resolves.toMatchObject(
      { tag: 'v1.3.0-next.2' },
    );
  });
});

describe('electron-updater in an install that still has the old file names', () => {
  const release = (...names: string[]) =>
    requests(
      () =>
        `version: 1.2.1\nfiles:\n${names
          .map((name) => `  - url: ${name}\n    sha512: x\n`)
          .join('')}`,
    );

  it('picks the zip for the macOS app', async () => {
    const provider = new GitHubProvider(
      { provider: 'github', owner: 'quwisky', repo: 'trinity-matrix-client' },
      { allowPrerelease: false, currentVersion: '1.2.0' } as never,
      {
        platform: 'darwin',
        executor: {
          request: release(
            'Trinity-Chat-1.2.1-arm64-mac.zip',
            'Trinity-Chat-1.2.1-arm64.dmg',
          ),
        },
      } as never,
    );
    class Updater extends MacUpdater {
      static readonly forArm64 = (
        files: ReturnType<typeof provider.resolveFiles>,
      ) => this.filterFilesForArch(files, true);
    }
    const files = provider.resolveFiles(await provider.getLatestVersion());
    // The same choice as MacUpdater.doDownloadUpdate, which needs a running Electron.
    expect(
      findFile(Updater.forArm64(files), 'zip', ['pkg', 'dmg'])?.url.href,
    ).toBe(
      'https://github.com/quwisky/trinity-matrix-client/releases/download/v1.2.1/Trinity-Chat-1.2.1-arm64-mac.zip',
    );
  });

  it.each([
    ['Trinity-1.2.0.AppImage', 'Trinity-Chat-1.2.1.AppImage'],
    ['Trinity.AppImage', 'Trinity.AppImage'],
  ])('replaces the AppImage %s by %s', async (installed, updated) => {
    const home = mkdtempSync(join(tmpdir(), 'trinity-updater-'));
    const appUpdateConfigPath = join(home, 'app-update.yml');
    const apps = join(home, 'apps');
    try {
      mkdirSync(apps);
      writeFileSync(join(apps, installed), '1.2.0');
      writeFileSync(
        appUpdateConfigPath,
        'provider: github\nowner: quwisky\nrepo: trinity-matrix-client\nupdaterCacheDirName: cache\n',
      );
      vi.stubEnv('APPIMAGE', join(apps, installed));
      const updater = new AppImageUpdater(null, {
        version: '1.2.0',
        isPackaged: true,
        appUpdateConfigPath,
        userDataPath: home,
        baseCachePath: home,
        whenReady: async () => undefined,
        onQuit: () => undefined,
      });
      updater.logger = null;
      updater.disableDifferentialDownload = true;
      Object.assign(updater, {
        httpExecutor: {
          request: release(
            'Trinity-Chat-1.2.1.AppImage',
            'trinity-chat_1.2.1_amd64.deb',
          ),
          // An install starts the new image, so the download has to be a program.
          download: async (url: URL, file: string) =>
            writeFileSync(file, `#!/bin/sh\n# ${url.pathname}\n`),
        },
      });
      await (
        await updater.checkForUpdates()
      )?.downloadPromise;
      expect(updater.install()).toBe(true);
      expect(readdirSync(apps)).toEqual([updated]);
      expect(readFileSync(join(apps, updated), 'utf8')).toContain(
        '/download/v1.2.1/Trinity-Chat-1.2.1.AppImage',
      );
    } finally {
      vi.unstubAllEnvs();
      rmSync(home, { recursive: true, force: true });
    }
  });
});
