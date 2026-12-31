/** The app's name in the files no catalogue covers: web page, manifest and both phones. */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { oldNames } from './i18n-contract.mjs';

const root = resolve(import.meta.dirname, '..');
const read = (path) => readFileSync(join(root, path), 'utf8');

const nativeTextFiles = execFileSync(
  'git',
  [
    'ls-files',
    'android/**/res/values*/strings.xml',
    'libs/native/**/res/values*/strings.xml',
    'ios/**/*.strings',
    'ios/**/Info.plist',
  ],
  { cwd: root, encoding: 'utf8' },
)
  .split('\n')
  .filter(Boolean);

/** The values of Android string resources, plists and `.strings` files, without keys or comments. */
const shownTexts = (source) =>
  [...source.matchAll(/<string\b[^>]*>([^<]*)<\/string>|" = "([^"]*)";/gu)].map(
    (match) => match[1] ?? match[2],
  );

describe('app name', () => {
  it('renames the installed web app without changing its identity', () => {
    expect(
      JSON.parse(read('apps/trinity/src/manifest.webmanifest')),
    ).toMatchObject({
      name: 'Trinity Chat',
      short_name: 'Trinity Chat',
      id: '/',
      start_url: '/',
      scope: '/',
    });
    const page = read('apps/trinity/src/index.html');
    expect(page).toContain('<title>Trinity Chat</title>');
    expect(page).toContain('>TRINITY CHAT</span>');
  });

  it('names the phone apps', () => {
    expect(read('capacitor.config.ts')).toContain("appName: 'Trinity Chat'");
    expect(read('android/app/src/main/res/values/strings.xml')).toContain(
      '<string name="app_name">Trinity Chat</string>',
    );
    expect(read('ios/App/App/Info.plist')).toMatch(
      /<key>CFBundleDisplayName<\/key>\s*<string>Trinity Chat<\/string>/u,
    );
  });

  it.each(nativeTextFiles)('says the new name in every text of %s', (file) => {
    const texts = shownTexts(read(file));
    expect(texts).not.toEqual([]);
    expect(oldNames(texts.map((text) => [text, text]))).toEqual([]);
  });
});
