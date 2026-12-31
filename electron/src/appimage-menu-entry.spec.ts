import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { writeAppImageMenuEntry } from './appimage-menu-entry';
import { CHANNEL_IDENTITY } from './release-channel';

let home: string;
let env: NodeJS.ProcessEnv;
const mount = '/tmp/.mount_TrinityX';

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'trinity-menu-entry-'));
  env = {
    HOME: home,
    XDG_DATA_DIRS: path.join(home, 'system'),
    APPDIR: mount,
    APPIMAGE: '/home/me/Trinity-0.9.0.AppImage',
  };
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

const write = (channel: 'stable' | 'next' = 'stable') =>
  writeAppImageMenuEntry(CHANNEL_IDENTITY[channel], {
    env,
    execPath: `${mount}/trinity-desktop`,
  });
const file = (name = 'trinity.desktop') =>
  path.join(home, '.local/share/applications', name);
const lines = (name?: string) =>
  fs.readFileSync(file(name), 'utf8').split('\n');

describe('writeAppImageMenuEntry', () => {
  it('names the image as the handler of its scheme, hidden from the menu', () => {
    write();
    expect(lines()).toEqual(
      expect.arrayContaining([
        '[Desktop Entry]',
        'Name=Trinity Chat',
        'Exec="/home/me/Trinity-0.9.0.AppImage" %U',
        'TryExec=/home/me/Trinity-0.9.0.AppImage',
        `Icon=${mount}/resources/build/notificationIcon.png`,
        'StartupWMClass=trinity',
        'NoDisplay=true',
        'MimeType=x-scheme-handler/dev.trinityproject.trinity;',
      ]),
    );
  });

  it("writes the prerelease's entry beside it", () => {
    write('next');
    expect(lines('trinity-next.desktop')).toEqual(
      expect.arrayContaining([
        'Name=Trinity Chat Next',
        'StartupWMClass=trinity-next',
        'MimeType=x-scheme-handler/dev.trinityproject.trinity.next;',
      ]),
    );
  });

  it('follows an update that renamed the image', () => {
    write();
    env['APPIMAGE'] = '/home/me/Trinity-Chat-0.10.0.AppImage';
    write();
    expect(lines()).toContain(
      'Exec="/home/me/Trinity-Chat-0.10.0.AppImage" %U',
    );
  });

  it('escapes a path the entry format would read differently', () => {
    env['APPIMAGE'] = '/home/me/100% $new "apps"/T.AppImage';
    write();
    expect(lines()).toContain(
      String.raw`Exec="/home/me/100%% \\$new \\"apps\\"/T.AppImage" %U`,
    );
  });

  it('writes nothing for a path that would add lines to the entry', () => {
    env['APPIMAGE'] = '/home/me/a\nExec=evil/T.AppImage';
    write();
    expect(fs.existsSync(file())).toBe(false);
  });

  it('writes nothing outside an AppImage', () => {
    env['APPDIR'] = '/tmp/.mount_Other';
    write();
    expect(fs.existsSync(file())).toBe(false);
  });

  it('keeps an entry someone else wrote', () => {
    fs.mkdirSync(path.dirname(file()), { recursive: true });
    fs.writeFileSync(file(), '[Desktop Entry]\nName=Mine\n');
    write();
    expect(lines()).toContain('Name=Mine');
  });

  it('does not hide an installed package that has the same entry', () => {
    const installed = path.join(home, 'system/applications');
    fs.mkdirSync(installed, { recursive: true });
    fs.writeFileSync(path.join(installed, 'trinity-next.desktop'), '');
    write('next');
    expect(fs.existsSync(file('trinity-next.desktop'))).toBe(false);
  });

  it('uses the data folder the session names', () => {
    env['XDG_DATA_HOME'] = path.join(home, 'data');
    write();
    expect(
      fs.existsSync(path.join(home, 'data/applications/trinity.desktop')),
    ).toBe(true);
  });

  it('lets the app start when the entry cannot be written', () => {
    fs.writeFileSync(path.join(home, '.local'), '');
    expect(() => write()).not.toThrow();
  });
});
