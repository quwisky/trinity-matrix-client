import { GitHubProvider } from 'electron-updater/out/providers/GitHubProvider';
import { describe, expect, it } from 'vitest';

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

/** The metadata file the provider asked for, and the release it took it from. */
async function selected(
  currentVersion: string,
  allowPrerelease: boolean,
  channel: string,
): Promise<{ tag: string; file: string }> {
  let file = '';
  const request = async ({ path }: { path: string }): Promise<string> => {
    if (path.endsWith('/releases.atom')) return feed;
    if (path.endsWith('/releases/latest')) {
      return JSON.stringify({ tag_name: LATEST_STABLE });
    }
    file = path.slice(path.lastIndexOf('/') + 1);
    const tag = path.split('/').at(-2) ?? '';
    return `version: ${tag.slice(1)}\nfiles: []\npath: x\nsha512: x\n`;
  };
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
