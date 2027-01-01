import { missingAssets, shouldBeLatest } from './release-publish.mjs';

const complete = [
  'Trinity-Chat-0.2.0-arm64.dmg',
  'Trinity-Chat-0.2.0-arm64-mac.zip',
  'Trinity-Chat-Setup-0.2.0.exe',
  'Trinity-Chat-0.2.0.AppImage',
  'trinity-chat_0.2.0_amd64.deb',
  'Trinity-Chat-Web-0.2.0.zip',
  'latest-mac.yml',
  'latest-linux.yml',
];

describe('release publishing', () => {
  it('requires every platform asset', () => {
    expect(missingAssets(complete, 'v0.2.0')).toEqual([]);
    for (const name of complete) {
      expect(
        missingAssets(
          complete.filter((n) => n !== name),
          'v0.2.0',
        ),
      ).toHaveLength(1);
    }
    expect(missingAssets([], 'v0.2.0')).toHaveLength(complete.length);
  });

  it('keeps a release with the old file names a draft', () => {
    const old = [
      'Trinity-0.2.0-arm64.dmg',
      'Trinity-0.2.0-arm64-mac.zip',
      'Trinity.Setup.0.2.0.exe',
      'Trinity-0.2.0.AppImage',
      'trinity-desktop_0.2.0_amd64.deb',
      'Trinity-Web-0.2.0.zip',
      'latest-mac.yml',
      'latest-linux.yml',
    ];
    expect(missingAssets(old, 'v0.2.0')).toHaveLength(6);
  });

  it("requires the update metadata of the tag's own channel", () => {
    const next = complete.map((name) => name.replace(/^latest-/, 'next-'));
    expect(missingAssets(next, 'v0.2.0-next.1')).toEqual([]);
    // The other channel's files are never read by the app this release updates.
    expect(missingAssets(complete, 'v0.2.0-next.1')).toHaveLength(2);
    expect(missingAssets(next, 'v0.2.0')).toHaveLength(2);
  });

  it('marks only the highest stable release as latest', () => {
    expect(shouldBeLatest('v0.2.0', ['v0.1.0', 'v0.1.1'])).toBe(true);
    expect(shouldBeLatest('v0.1.2', ['v0.1.1', 'v0.2.0'])).toBe(false);
    expect(shouldBeLatest('v0.2.1', ['v0.2.0', 'v0.1.2'])).toBe(true);
    expect(shouldBeLatest('v0.2.1', ['v0.2.1'])).toBe(true);
    expect(shouldBeLatest('v0.3.0-next.1', ['v0.2.0'])).toBe(false);
  });
});
