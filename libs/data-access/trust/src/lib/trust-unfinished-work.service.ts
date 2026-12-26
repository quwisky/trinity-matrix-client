import { Injectable } from '@angular/core';

/**
 * Whether reloading this page now would cut into a setup or reset, or lose a recovery key
 * that is shown once. Says only that there is such work; it never holds the key.
 */
@Injectable({ providedIn: 'root' })
export class TrustUnfinishedWorkService {
  private readonly holds = new Set<() => boolean>();

  pending(): boolean {
    return [...this.holds].some((unfinished) => unfinished());
  }

  /** Count as unfinished work whenever `unfinished` answers true, until released. */
  hold(unfinished: () => boolean): () => void {
    const entry = () => unfinished();
    this.holds.add(entry);
    return () => this.holds.delete(entry);
  }

  /** Lasts as long as `work`, which goes on after the page that asked for it is gone. */
  async during<T>(work: () => Promise<T>): Promise<T> {
    const release = this.hold(() => true);
    try {
      return await work();
    } finally {
      release();
    }
  }
}
