import { Injectable } from '@angular/core';
import { Observable, defer, from } from 'rxjs';
import { Capacitor } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';

/** `cancelled` when the user dismissed the native share sheet; the web path can't tell. */
export type FileSaveResult = 'saved' | 'cancelled';

/**
 * Host adapter that saves a downloaded attachment blob: natively it writes the bytes to the
 * cache and opens the OS share sheet; on the web it triggers an `<a download>` download.
 */
@Injectable({ providedIn: 'root' })
export class FileSaveService {
  /** Whether the host supports a direct browser-style download affordance. */
  readonly directDownloadAvailable = !Capacitor.isNativePlatform();

  /** True when native save/share (Filesystem + Share) should be used. */
  readonly nativeAvailable =
    Capacitor.isNativePlatform() &&
    Capacitor.isPluginAvailable('Filesystem') &&
    Capacitor.isPluginAvailable('Share');

  /** Native saves under way, each until its share sheet closes. */
  private activeSaves = 0;
  /** The last sweep of earlier files, which every save waits for before it writes. */
  private sweep: Promise<void> = Promise.resolve();
  /** How often the shared files were cleared; a save that began before the last time stops. */
  private clears = 0;

  /** Save (native: write + share sheet; web: download link) a blob under its name. */
  save(blob: Blob, filename: string): Observable<FileSaveResult> {
    return defer(() =>
      from(
        this.nativeAvailable
          ? this.saveNative(blob, filename)
          : this.saveWeb(blob, filename),
      ),
    );
  }

  /**
   * Delete every file handed to the share sheet. Sign-out and erase call it, as nothing
   * else removes the last share until the next save. Rejects when the files are still there.
   */
  clearShared(): Promise<void> {
    this.clears++;
    return this.nativeAvailable ? sweepShareDir() : Promise.resolve();
  }

  /** Write the blob to the cache and surface the native share sheet. */
  private async saveNative(
    blob: Blob,
    filename: string,
  ): Promise<FileSaveResult> {
    const clears = this.clears;
    const assertNotCleared = (): void => {
      if (this.clears !== clears) throw new Error('Shared files were cleared');
    };
    // The receiving app reads a content:// URI asynchronously; on Android share() resolves
    // before that finishes, so deleting now can truncate the share (same on iOS). Each share
    // gets its own cache subfolder (so the target sees a clean filename) and earlier shares
    // are swept first: by the next save the earlier receiver has long finished reading, so
    // plaintext never lingers and the delete can't race it. Not while another save is under
    // way, whose file is still needed. Best-effort: a failed sweep must not block this save,
    // and the next one repeats it.
    if (this.activeSaves++ === 0) {
      this.sweep = sweepShareDir().catch(() => undefined);
    }
    const folder = {
      path: `${SHARE_DIR}/${uniqueToken()}`,
      directory: Directory.Cache,
    };
    try {
      await this.sweep;
      const uri = await writeForShare(blob, filename, folder, assertNotCleared);
      await Share.share({ files: [uri], dialogTitle: 'Save or share' });
      return 'saved';
    } catch (err) {
      // Dismissing the share sheet rejects: a user choice, neither a save nor a failure.
      if (isShareCancel(err)) {
        return 'cancelled';
      }
      // Nobody reads this file any more; a write that was under way during a clear may even
      // have put the folder back.
      await Filesystem.rmdir({ ...folder, recursive: true }).catch(
        () => undefined,
      );
      throw err;
    } finally {
      this.activeSaves--;
    }
  }

  /** Browser download via a transient object URL on an `<a download>`. */
  private async saveWeb(blob: Blob, filename: string): Promise<FileSaveResult> {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.style.display = 'none';
    document.body.append(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    return 'saved';
  }
}

/** Cache subfolder holding files handed to the OS share sheet (swept per save). */
const SHARE_DIR = 'trinity-shared';

/** The most bytes one plugin call carries; a multiple of 3, so its base64 needs no padding. */
const PART_BYTES = 3 * 1024 * 1024;

/**
 * Write the blob to its own cache `folder` and return its URI. It goes in parts: the host
 * holds each call in memory several times over, and a large video at once would close the app.
 * `assertWanted` throws once the file must not be on the device any more.
 */
async function writeForShare(
  blob: Blob,
  filename: string,
  folder: { readonly path: string; readonly directory: Directory },
  assertWanted: () => void,
): Promise<string> {
  const file = { ...folder, path: `${folder.path}/${safeName(filename)}` };
  const readPart = async (at: number): Promise<string> => {
    const data = await blobToBase64(blob.slice(at, at + PART_BYTES));
    assertWanted();
    return data;
  };
  const { uri } = await Filesystem.writeFile({
    ...file,
    data: await readPart(0),
    recursive: true,
  });
  for (let at = PART_BYTES; at < blob.size; at += PART_BYTES) {
    await Filesystem.appendFile({ ...file, data: await readPart(at) });
  }
  assertWanted();
  return uri;
}

/**
 * Delete the cache subfolder of all previous shares, so a former share's plaintext never
 * lingers without deleting a file the current receiver may still be reading.
 */
async function sweepShareDir(): Promise<void> {
  const folder = { path: SHARE_DIR, directory: Directory.Cache };
  try {
    await Filesystem.rmdir({ ...folder, recursive: true });
  } catch (error) {
    // The plugin's "missing folder" error differs per platform; ask instead. No folder
    // (nothing was shared yet) means nothing is left, anything else is a failed delete.
    const remains = await Filesystem.stat(folder).then(
      () => true,
      () => false,
    );
    if (remains) throw error;
  }
}

/** A random, collision-free folder name so concurrent/sequential shares never clash. */
function uniqueToken(): string {
  const c = globalThis.crypto;
  if (c?.randomUUID) {
    return c.randomUUID();
  }
  const bytes = new Uint8Array(16);
  c?.getRandomValues?.(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Read a blob as an unprefixed base64 string (what Filesystem.writeFile expects). */
function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    // onload is success-only; onloadend also fires on error, where reader.result is null.
    reader.onload = () => {
      const result = reader.result;
      if (typeof result !== 'string') {
        reject(reader.error ?? new Error('Could not read file'));
        return;
      }
      // Filesystem wants raw base64, without the `data:<mime>;base64,` prefix.
      resolve(result.slice(result.indexOf(',') + 1));
    };
    reader.onerror = () =>
      reject(reader.error ?? new Error('Could not read file'));
    reader.readAsDataURL(blob);
  });
}

/** Max filename size in UTF-8, kept well under the common 255-byte filesystem limit. */
const MAX_NAME_BYTES = 200;

/** Reduce a (sender-controlled, possibly path-bearing/empty) filename to a safe basename. */
function safeName(filename: string): string {
  let base = filename.replace(/[/\\]/g, '_').trim();
  // A bare "." / ".." would resolve to the cache dir (or its parent) and fail.
  if (!base || base === '.' || base === '..') {
    base = 'download';
  }
  if (utf8Bytes(base) <= MAX_NAME_BYTES) {
    return base;
  }
  // Truncate, preserving a short extension when present.
  const dot = base.lastIndexOf('.');
  const extension = dot > 0 && base.length - dot <= 16 ? base.slice(dot) : '';
  const stem = base.slice(0, base.length - extension.length);
  return (
    truncateToBytes(stem, MAX_NAME_BYTES - utf8Bytes(extension)) + extension
  );
}

function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** The start of `text` that fits in `maxBytes`, cut between code points. */
function truncateToBytes(text: string, maxBytes: number): string {
  let kept = '';
  let bytes = 0;
  for (const character of text) {
    bytes += utf8Bytes(character);
    if (bytes > maxBytes) break;
    kept += character;
  }
  return kept;
}

/**
 * The code-less rejection @capacitor/share 8 gives a dismissed sheet: iOS when
 * `UIActivityViewController` completes with `completed == false`, Android when the chooser
 * returns `RESULT_CANCELED` while Trinity's activity never stopped.
 *
 * Re-check this exact match whenever @capacitor/share is upgraded (8.0.3: `SharePlugin.swift:63`,
 * `SharePlugin.java:79`); if the message changes, a dismissal becomes a reported failure.
 */
const SHARE_CANCELED = 'Share canceled';

/** Whether a Share rejection is the user dismissing the sheet (not an error). */
function isShareCancel(err: unknown): boolean {
  return err instanceof Error && err.message === SHARE_CANCELED;
}
