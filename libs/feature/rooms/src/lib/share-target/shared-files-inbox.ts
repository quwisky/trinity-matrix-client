import { Injectable, signal } from '@angular/core';

interface SharedFiles {
  readonly accountId: string;
  readonly roomId: string;
  readonly files: readonly File[];
}

/**
 * Files another app shared, on their way to their conversations' composers. Kept apart from the
 * delivery workflow so a composer depends on this inbox alone.
 */
@Injectable({ providedIn: 'root' })
export class SharedFilesInbox {
  private readonly shared = signal<readonly SharedFiles[]>([]);

  readonly waiting = this.shared.asReadonly();

  /** Added after what already waits: a composer may not have taken an earlier share yet. */
  put(files: SharedFiles): void {
    this.shared.update((waiting) => [...waiting, files]);
  }

  /** The files waiting for this conversation's composer, oldest first, handed over once. */
  take(accountId: string, roomId: string): readonly File[] | null {
    const mine = this.shared().filter(
      (shared) => shared.accountId === accountId && shared.roomId === roomId,
    );
    if (mine.length === 0) return null;
    this.shared.update((waiting) =>
      waiting.filter((shared) => !mine.includes(shared)),
    );
    return mine.flatMap((shared) => shared.files);
  }
}
