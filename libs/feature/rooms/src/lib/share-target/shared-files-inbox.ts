import { Injectable, signal } from '@angular/core';

interface SharedFiles {
  readonly accountId: string;
  readonly roomId: string;
  readonly files: readonly File[];
}

/**
 * Files another app shared, on their way to one conversation's composer. Kept apart from the
 * delivery workflow so a composer depends on this slot alone.
 */
@Injectable({ providedIn: 'root' })
export class SharedFilesInbox {
  private readonly slot = signal<SharedFiles | null>(null);

  readonly waiting = this.slot.asReadonly();

  put(files: SharedFiles): void {
    this.slot.set(files);
  }

  /** The files waiting for this conversation's composer, handed over once. */
  take(accountId: string, roomId: string): readonly File[] | null {
    const waiting = this.slot();
    if (waiting?.accountId !== accountId || waiting.roomId !== roomId) {
      return null;
    }
    this.slot.set(null);
    return waiting.files;
  }
}
