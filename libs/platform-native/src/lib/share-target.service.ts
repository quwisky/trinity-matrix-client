import { Injectable } from '@angular/core';
import {
  Capacitor,
  registerPlugin,
  type PluginListenerHandle,
} from '@capacitor/core';
import { Observable, type Subscriber } from 'rxjs';

const PLUGIN_NAME = 'ShareTarget';

interface ShareTargetPlugin {
  /** The oldest share not yet handed over, or `{ share: null }`. Hands each over once. */
  pending(): Promise<{ share: unknown }>;
  /** Copies the share's files of at most `maxBytes` each to where the WebView can read them. */
  copy(options: { id: string; maxBytes: number }): Promise<unknown>;
  discard(options: { id: string }): Promise<void>;
  addListener(
    event: 'shareReceived',
    listener: () => void,
  ): Promise<PluginListenerHandle>;
}

const shareTarget = registerPlugin<ShareTargetPlugin>(PLUGIN_NAME);

/** What another app shared into Trinity: text, files, or both. */
export interface InboundShare {
  readonly text: string;
  readonly fileCount: number;
  /**
   * Read the shared files of at most `maxBytes` each; the larger ones are counted, never read.
   * The host's copies are discarded once read, so this works once.
   */
  load(maxBytes: number): Promise<InboundShareFiles>;
  /** Drop the share unread, or its copies once placed: the next share waits for this. */
  discard(): void;
}

export interface InboundShareFiles {
  readonly files: readonly File[];
  readonly oversized: number;
  /** Files the sending app withdrew or that could not be read. */
  readonly unreadable: number;
}

const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object'
    ? (value as Record<string, unknown>)
    : null;

/** The host's answer, checked: a share needs an id and text or at least one file. */
function shareOf(answer: unknown): InboundShare | null {
  const share = record(record(answer)?.['share']);
  const id = share?.['id'];
  if (!share || typeof id !== 'string') return null;
  const text = typeof share['text'] === 'string' ? share['text'] : '';
  const fileCount =
    typeof share['fileCount'] === 'number' ? share['fileCount'] : 0;
  if (!text && fileCount < 1) return null;
  const discard = () => void shareTarget.discard({ id }).catch(() => undefined);
  return {
    text,
    fileCount,
    discard,
    load: async (maxBytes) => {
      try {
        const copied = record(await shareTarget.copy({ id, maxBytes }));
        const entries = Array.isArray(copied?.['files']) ? copied['files'] : [];
        const count = (key: string) =>
          typeof copied?.[key] === 'number' ? copied[key] : 0;
        const files: File[] = [];
        let unreadable = count('unreadable');
        for (const entry of entries) {
          const file = await fileOf(record(entry)).catch(() => null);
          if (file) files.push(file);
          else unreadable++;
        }
        return { files, oversized: count('oversized'), unreadable };
      } finally {
        discard();
      }
    },
  };
}

/** One copied file read into the WebView; null when the host's copy can't be read. */
async function fileOf(
  entry: Record<string, unknown> | null,
): Promise<File | null> {
  const path = entry?.['path'];
  if (typeof path !== 'string') return null;
  const response = await fetch(Capacitor.convertFileSrc(path));
  if (!response.ok) return null;
  const blob = await response.blob();
  const name = typeof entry?.['name'] === 'string' ? entry['name'] : 'file';
  const type = entry?.['mimeType'];
  return new File([blob], name, {
    type: typeof type === 'string' && type ? type : blob.type,
  });
}

/** The manifest's `share_target.action`: an installed PWA is opened here with what was shared. */
const WEB_SHARE_PATH = '/share';
const WEB_SHARE_KEY = 'trinity.share-target.text';
const WEB_SHARE_MAX_CHARS = 10_000;

/** One draft from a web share's `title`, `text` and `url`, without repeating a part. */
export function webShareText(params: URLSearchParams): string {
  const [title, text, url] = ['title', 'text', 'url'].map((name) =>
    (params.get(name) ?? '')
      // Whoever builds the link chooses these: keep text, tabs and line breaks only.
      .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')
      .trim(),
  );
  const bare = (link: string) => link.replace(/\/$/, '');
  // Android Chrome puts the link in `text`, and some apps repeat the title there. Only a whole
  // word or line is a repeat: `example` is not a copy of `https://example.org`.
  const linkInText = text.split(/\s+/).some((word) => bare(word) === bare(url));
  const titleInBody = [...text.split('\n'), url].some(
    (line) => line.trim() === title,
  );
  return (
    [titleInBody ? '' : title, text, linkInText ? '' : url]
      .filter(Boolean)
      .join('\n')
      .slice(0, WEB_SHARE_MAX_CHARS)
      // The cut may fall inside a surrogate pair.
      .replace(/[\ud800-\udbff]$/, '')
  );
}

/**
 * Call before the router starts. Keeps what an installed PWA was opened with for
 * `ShareTargetService` and takes it out of the address, so a reload does not share again.
 * Session storage holds it through the sign-in redirect, which drops query parameters and
 * may leave the page.
 */
export function captureWebShare(): void {
  if (location.pathname !== WEB_SHARE_PATH) return;
  const text = webShareText(new URLSearchParams(location.search));
  try {
    if (text) sessionStorage.setItem(WEB_SHARE_KEY, text);
  } catch {
    // Storage is blocked or full: the share is dropped and the app opens as usual.
  }
  history.replaceState(null, '', '/');
}

/** The captured web share, handed over once. */
function takeWebShare(): InboundShare | null {
  let text: string | null = null;
  try {
    text = sessionStorage.getItem(WEB_SHARE_KEY);
    sessionStorage.removeItem(WEB_SHARE_KEY);
  } catch {
    // No storage, no share.
  }
  if (!text) return null;
  return {
    text,
    fileCount: 0,
    load: async () => ({ files: [], oversized: 0, unreadable: 0 }),
    discard: () => undefined,
  };
}

/**
 * Text and files another app shares into Trinity through the system share sheet. The Android
 * and iOS hosts' local `ShareTarget` plugin holds a share until it is asked for, so one that
 * started the app is not lost. An installed PWA receives text and links through the manifest's
 * `share_target`, captured at launch by `captureWebShare`. No other host shares into Trinity yet.
 */
@Injectable({ providedIn: 'root' })
export class ShareTargetService {
  readonly available =
    Capacitor.isNativePlatform() && Capacitor.isPluginAvailable(PLUGIN_NAME);

  /**
   * Shares the host handed over that no subscriber has been given yet: their subscriber had
   * left, as when App lock comes down between the question and the answer, or an earlier share
   * is still being placed. The host no longer offers them.
   */
  private readonly unclaimed: InboundShare[] = [];
  private live: Subscriber<InboundShare> | null = null;
  /** A share is with the subscriber, not yet discarded. */
  private out = false;

  /**
   * The shares waiting in the host, then each one that arrives while subscribed, one at a time:
   * the next is asked for once the subscriber has discarded the one before, so the rest stay
   * in the host if the subscriber goes away. One subscriber at a time.
   */
  readonly received = new Observable<InboundShare>((subscriber) => {
    const fromWeb = takeWebShare();
    if (fromWeb) subscriber.next(fromWeb);
    if (!this.available) return undefined;
    let handle: PluginListenerHandle | undefined;
    let cancelled = false;
    this.live = subscriber;
    void shareTarget
      .addListener('shareReceived', () => this.next())
      .then((value) => {
        handle = value;
        if (cancelled) void value.remove().catch(() => undefined);
      })
      .catch(() => undefined);
    this.next();
    return () => {
      cancelled = true;
      if (this.live === subscriber) this.live = null;
      void handle?.remove().catch(() => undefined);
    };
  });

  private next(): void {
    const live = this.live;
    if (this.out || !live) return;
    const share = this.unclaimed.shift();
    if (!share) {
      void shareTarget
        .pending()
        .then((answer) => {
          const taken = shareOf(answer);
          if (!taken) return;
          // Whoever subscribes by now gets it, not only the subscriber that asked.
          this.unclaimed.push(taken);
          this.next();
        })
        .catch(() => undefined);
      return;
    }
    this.out = true;
    let done = false;
    live.next({
      ...share,
      discard: () => {
        share.discard();
        if (done) return;
        done = true;
        this.out = false;
        this.next();
      },
    });
  }
}
