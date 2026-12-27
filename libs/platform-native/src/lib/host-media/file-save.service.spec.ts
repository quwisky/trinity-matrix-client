import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from 'vitest';
import { Capacitor } from '@capacitor/core';
import { Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { FileSaveService } from './file-save.service';

// Capacitor + the native plugins are unavailable under jsdom; mock them so both
// the web fallback and the native write+share branch can be exercised.
vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: vi.fn(() => false),
    isPluginAvailable: vi.fn(() => true),
  },
}));
vi.mock('@capacitor/filesystem', () => ({
  Filesystem: {
    writeFile: vi.fn(),
    appendFile: vi.fn(),
    rmdir: vi.fn(),
    stat: vi.fn(),
  },
  Directory: { Cache: 'CACHE' },
}));
vi.mock('@capacitor/share', () => ({
  Share: { share: vi.fn() },
}));

const isNative = Capacitor.isNativePlatform as unknown as Mock;
const writeFile = Filesystem.writeFile as unknown as Mock;
const appendFile = Filesystem.appendFile as unknown as Mock;
const rmdir = Filesystem.rmdir as unknown as Mock;
const stat = Filesystem.stat as unknown as Mock;
const share = Share.share as unknown as Mock;

/** The basename a per-share path ('trinity-shared/<token>/<name>') ends with. */
const sharedBasename = (path: string) => path.split('/').pop();

function build(): FileSaveService {
  TestBed.configureTestingModule({ providers: [FileSaveService] });
  return TestBed.inject(FileSaveService);
}

describe('FileSaveService host adapter', () => {
  beforeEach(() => {
    isNative.mockReturnValue(false);
    writeFile.mockReset().mockResolvedValue({ uri: 'file:///cache/pic.png' });
    appendFile.mockReset().mockResolvedValue(undefined);
    rmdir.mockReset().mockResolvedValue(undefined);
    stat.mockReset().mockRejectedValue(new Error('missing'));
    share.mockReset().mockResolvedValue(undefined);
  });

  describe('web fallback', () => {
    let origCreate: typeof URL.createObjectURL;
    let origRevoke: typeof URL.revokeObjectURL;
    let createObjectURL: Mock;
    let revokeObjectURL: Mock;

    beforeEach(() => {
      isNative.mockReturnValue(false);
      // jsdom doesn't implement the object-URL API.
      origCreate = URL.createObjectURL;
      origRevoke = URL.revokeObjectURL;
      createObjectURL = vi.fn(() => 'blob:dl');
      revokeObjectURL = vi.fn();
      URL.createObjectURL =
        createObjectURL as unknown as typeof URL.createObjectURL;
      URL.revokeObjectURL =
        revokeObjectURL as unknown as typeof URL.revokeObjectURL;
    });

    afterEach(() => {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
      vi.restoreAllMocks();
    });

    it('downloads via an <a download> link and revokes the object URL', async () => {
      const svc = build();
      expect(svc.nativeAvailable).toBe(false);
      // Capture the download attribute at click time (and stop jsdom navigation).
      let downloadName: string | undefined;
      vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(
        function (this: HTMLAnchorElement) {
          downloadName = this.download;
        },
      );

      await expect(
        firstValueFrom(svc.save(new Blob(['x']), 'pic.png')),
      ).resolves.toBe('saved');

      expect(downloadName).toBe('pic.png');
      expect(createObjectURL).toHaveBeenCalledTimes(1);
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:dl');
      // The native plugins are never touched on the web.
      expect(writeFile).not.toHaveBeenCalled();
      expect(share).not.toHaveBeenCalled();
    });
  });

  it('has no shared files to clear on the web', async () => {
    await build().clearShared();

    expect(rmdir).not.toHaveBeenCalled();
  });

  describe('native', () => {
    beforeEach(() => isNative.mockReturnValue(true));

    it('deletes every shared file on request, without a new save', async () => {
      await build().clearShared();

      expect(rmdir).toHaveBeenCalledExactlyOnceWith({
        path: 'trinity-shared',
        directory: 'CACHE',
        recursive: true,
      });
    });

    it('has nothing to delete when no file was ever shared', async () => {
      rmdir.mockRejectedValue(new Error('Folder does not exist.'));

      await expect(build().clearShared()).resolves.toBeUndefined();
    });

    it('rejects when the shared files are still on disk after the delete failed', async () => {
      rmdir.mockRejectedValue(new Error('Unable to delete directory'));
      stat.mockResolvedValue({ type: 'directory' });

      await expect(build().clearShared()).rejects.toThrow(
        'Unable to delete directory',
      );
      expect(stat).toHaveBeenCalledExactlyOnceWith({
        path: 'trinity-shared',
        directory: 'CACHE',
      });
    });

    it('still shares when the earlier shares cannot be swept', async () => {
      rmdir.mockRejectedValue(new Error('Unable to delete directory'));
      stat.mockResolvedValue({ type: 'directory' });
      writeFile.mockResolvedValue({ uri: 'file:///cache/pic.png' });
      share.mockResolvedValue({});

      await expect(
        firstValueFrom(build().save(new Blob(['x']), 'pic.png')),
      ).resolves.toBe('saved');
    });

    it('sweeps prior shares, writes to a per-share folder, then shares', async () => {
      const svc = build();
      expect(svc.nativeAvailable).toBe(true);

      await firstValueFrom(svc.save(new Blob(['hello']), 'pic.png'));

      // Previous shares are swept first so plaintext never lingers, but the file
      // for *this* share is left in place — deleting it now could truncate the
      // receiver's still-pending read (notably on Android).
      expect(rmdir).toHaveBeenCalledWith({
        path: 'trinity-shared',
        directory: 'CACHE',
        recursive: true,
      });
      expect(writeFile).toHaveBeenCalledTimes(1);
      const opts = writeFile.mock.calls[0][0];
      // A unique subfolder under the share dir, keeping a clean filename.
      expect(opts.path).toMatch(/^trinity-shared\/[^/]+\/pic\.png$/);
      expect(opts.directory).toBe('CACHE');
      expect(opts.recursive).toBe(true); // creates the per-share subfolder
      expect(typeof opts.data).toBe('string'); // base64, no data: prefix
      expect(opts.data).not.toContain(',');
      expect(share).toHaveBeenCalledWith(
        expect.objectContaining({ files: ['file:///cache/pic.png'] }),
      );
    });

    describe('a large file', () => {
      const MIB = 1024 * 1024;
      const large = () => {
        const bytes = new Uint8Array(7 * MIB + 5);
        for (let i = 0; i < bytes.length; i += 1000) bytes[i] = i % 251;
        return bytes;
      };

      it('goes to the host in small parts that add up to the file', async () => {
        const bytes = large();

        await firstValueFrom(build().save(new Blob([bytes]), 'clip.mp4'));

        const first = writeFile.mock.calls[0][0];
        const rest = appendFile.mock.calls.map(([options]) => options);
        expect(rest.length).toBeGreaterThan(0);
        for (const part of rest) {
          expect(part).toMatchObject({ path: first.path, directory: 'CACHE' });
        }
        const parts = [first, ...rest].map(({ data }) => data as string);
        expect(
          Math.max(...parts.map((part) => part.length)),
        ).toBeLessThanOrEqual(4 * MIB);
        const written = Buffer.concat(
          parts.map((part) => Buffer.from(part, 'base64')),
        );
        expect(written.equals(Buffer.from(bytes))).toBe(true);
        expect(share).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ files: ['file:///cache/pic.png'] }),
        );
      });

      it('is not shared when a part could not be written', async () => {
        appendFile.mockRejectedValue(new Error('No space left on device'));

        await expect(
          firstValueFrom(build().save(new Blob([large()]), 'clip.mp4')),
        ).rejects.toThrow('No space left on device');
        expect(share).not.toHaveBeenCalled();
      });

      it('leaves nothing on the device when a part could not be written', async () => {
        appendFile.mockRejectedValue(new Error('No space left on device'));

        await firstValueFrom(
          build().save(new Blob([large()]), 'clip.mp4'),
        ).catch(() => undefined);

        const folder = writeFile.mock.calls[0][0].path.replace('/clip.mp4', '');
        expect(folder).toMatch(/^trinity-shared\/[^/]+$/);
        expect(rmdir).toHaveBeenLastCalledWith({
          path: folder,
          directory: 'CACHE',
          recursive: true,
        });
      });

      it('is neither written further nor shared once shared files are cleared', async () => {
        const svc = build();
        appendFile.mockImplementationOnce(() => svc.clearShared());

        await expect(
          firstValueFrom(svc.save(new Blob([large()]), 'clip.mp4')),
        ).rejects.toThrow();

        expect(appendFile).toHaveBeenCalledOnce();
        expect(share).not.toHaveBeenCalled();
        // The write under way may have put the folder back after the clear.
        expect(rmdir.mock.lastCall?.[0].path).toMatch(/^trinity-shared\/.+/);
      });
    });

    describe('while another save is under way', () => {
      const sweeps = () =>
        rmdir.mock.calls.filter(([{ path }]) => path === 'trinity-shared');
      const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

      it('keeps the file that is still in the share sheet', async () => {
        const svc = build();
        let closeSheet!: () => void;
        share.mockReturnValueOnce(
          new Promise<void>((resolve) => (closeSheet = resolve)),
        );
        const first = firstValueFrom(svc.save(new Blob(['x']), 'one.png'));
        await vi.waitFor(() => expect(share).toHaveBeenCalledOnce());

        await firstValueFrom(svc.save(new Blob(['y']), 'two.png'));
        expect(sweeps()).toHaveLength(1);

        closeSheet();
        await first;
        await firstValueFrom(svc.save(new Blob(['z']), 'three.png'));
        expect(sweeps()).toHaveLength(2);
      });

      it('waits for the sweep the other one started', async () => {
        const svc = build();
        let finishSweep!: () => void;
        rmdir.mockReturnValueOnce(
          new Promise<void>((resolve) => (finishSweep = resolve)),
        );
        const saves = ['one.png', 'two.png'].map((name) =>
          firstValueFrom(svc.save(new Blob(['x']), name)),
        );
        await flush();
        expect(writeFile).not.toHaveBeenCalled();

        finishSweep();
        await Promise.all(saves);
        expect(sweeps()).toHaveLength(1);
        expect(writeFile).toHaveBeenCalledTimes(2);
      });
    });

    it('reduces a path-bearing filename to a safe basename', async () => {
      const svc = build();

      await firstValueFrom(svc.save(new Blob(['x']), 'a/b\\c.png'));

      expect(sharedBasename(writeFile.mock.calls[0][0].path)).toBe('a_b_c.png');
    });

    it('falls back to "download" for empty or dot-only filenames', async () => {
      const svc = build();

      await firstValueFrom(svc.save(new Blob(['x']), '   '));
      expect(sharedBasename(writeFile.mock.calls[0][0].path)).toBe('download');

      await firstValueFrom(svc.save(new Blob(['x']), '..'));
      expect(sharedBasename(writeFile.mock.calls[1][0].path)).toBe('download');
    });

    it('gives each share its own folder so a sweep never hits a live file', async () => {
      const svc = build();

      await firstValueFrom(svc.save(new Blob(['x']), 'pic.png'));
      await firstValueFrom(svc.save(new Blob(['y']), 'pic.png'));

      const first = writeFile.mock.calls[0][0].path as string;
      const second = writeFile.mock.calls[1][0].path as string;
      expect(first).not.toBe(second); // distinct per-share tokens
      expect(rmdir).toHaveBeenCalledTimes(2); // each save sweeps prior shares
    });

    it('truncates an over-long filename while keeping its extension', async () => {
      const svc = build();

      await firstValueFrom(svc.save(new Blob(['x']), `${'a'.repeat(400)}.png`));

      const name = sharedBasename(writeFile.mock.calls[0][0].path) as string;
      expect(name.length).toBe(200);
      expect(name.endsWith('.png')).toBe(true);
    });

    it.each([
      ['Cyrillic', 'щ'],
      ['Chinese', '图'],
      ['emoji', '😀'],
    ])(
      'keeps a long %s name within what a file system accepts',
      async (_script, character) => {
        const svc = build();

        await firstValueFrom(
          svc.save(new Blob(['x']), `a${character.repeat(120)}.png`),
        );

        const name = sharedBasename(writeFile.mock.calls[0][0].path) as string;
        const bytes = new TextEncoder().encode(name).length;
        expect(bytes).toBeLessThanOrEqual(200);
        expect(bytes).toBeGreaterThan(190);
        expect(name).toMatch(new RegExp(`^a(${character})+\\.png$`, 'u'));
      },
    );

    it('keeps a non-Latin name that already fits', async () => {
      const svc = build();

      await firstValueFrom(svc.save(new Blob(['x']), 'Отчёт за май.pdf'));

      expect(sharedBasename(writeFile.mock.calls[0][0].path)).toBe(
        'Отчёт за май.pdf',
      );
    });

    // iOS resolves with the chosen activity; Android with the chosen package, or '' when
    // the chooser closed after Trinity stopped without naming one.
    it.each([
      [{ activityType: 'com.apple.DocumentManagerUICore.SaveToFiles' }],
      [{ activityType: '' }],
    ])('reports a share the user completed as saved (%o)', async (result) => {
      share.mockResolvedValueOnce(result);
      const svc = build();

      await expect(
        firstValueFrom(svc.save(new Blob(['x']), 'pic.png')),
      ).resolves.toBe('saved');
    });

    // Both native plugins reject a dismissed sheet with exactly this message and no code.
    it('reports a dismissed share sheet as cancelled, no immediate delete', async () => {
      share.mockRejectedValueOnce(new Error('Share canceled'));
      const svc = build();

      await expect(
        firstValueFrom(svc.save(new Blob(['x']), 'pic.png')),
      ).resolves.toBe('cancelled');
      // The file is left for the next save's sweep — never deleted out from under
      // a receiver that may still be reading it.
      expect(writeFile).toHaveBeenCalledTimes(1);
    });

    it.each(['Error sharing item', "Can't share while sharing is in progress"])(
      'propagates any other share rejection as a failure and removes the file (%s)',
      async (message) => {
        share.mockRejectedValueOnce(new Error(message));
        const svc = build();

        await expect(
          firstValueFrom(svc.save(new Blob(['x']), 'pic.png')),
        ).rejects.toThrow(message);
        const written = writeFile.mock.calls[0][0].path;
        expect(rmdir).toHaveBeenLastCalledWith({
          path: written.slice(0, written.lastIndexOf('/')),
          directory: 'CACHE',
          recursive: true,
        });
      },
    );
  });
});
