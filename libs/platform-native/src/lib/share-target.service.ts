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

/**
 * Text and files another app shares into Trinity through the system share sheet. Backed by
 * the local `ShareTarget` plugin in the Android host; no other host shares into Trinity yet.
 * The host holds a share until it is asked for, so one that started the app is not lost.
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
