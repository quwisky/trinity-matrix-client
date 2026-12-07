import {
  DestroyRef,
  inject,
  signal,
  untracked,
  type Signal,
} from '@angular/core';
import { type MessageRow } from '../message-row/message-row.component';

/** How long a new row keeps `msg-enter`: the `--trinity-duration-base` entrance plus margin. */
export const ENTER_CLEAR_MS = 260;

/** How long a marked row may take to mount (the pin moving the window to it) before its mark is dropped. */
const ENTER_MOUNT_WAIT_MS = 1_000;

/** The slide-in mark on rows that arrive live, owned by the message list. */
export class RowEntrance {
  private readonly enterTimers = new Set<ReturnType<typeof setTimeout>>();
  /** Marked batches whose rows have not mounted yet; see {@link startEnterClears}. */
  private unmounted: { keys: readonly string[] }[] = [];

  /** Keys of rows that arrived live; each slides in and loses its mark after {@link ENTER_CLEAR_MS}. */
  readonly enteringKeys = signal<ReadonlySet<string>>(new Set());

  constructor(
    private readonly windowedRows: Signal<readonly MessageRow[]>,
    /** The id a jump is landing on, read once: that row does not slide in. */
    private readonly takeLandingJump: () => string | null,
  ) {
    inject(DestroyRef).onDestroy(() => this.enterTimers.forEach(clearTimeout));
  }

  reset(): void {
    this.enterTimers.forEach(clearTimeout);
    this.enterTimers.clear();
    this.unmounted = [];
    this.enteringKeys.set(new Set());
  }

  /**
   * Mark the rows appended below the previous update's rows to slide in: all of them at the
   * bottom, only your own while scrolled up. A list with no previous row left (a replaced window)
   * marks none.
   */
  markEntering(
    rows: readonly MessageRow[],
    previous: ReadonlyMap<string, string>,
    atBottom: boolean,
  ): void {
    let first = rows.length;
    while (first > 0 && !previous.has(rows[first - 1].key)) first--;
    if (first === 0) return;
    const landing = this.takeLandingJump();
    const keys = rows
      .slice(first)
      .filter(
        (row) =>
          // Scrolled up, only a send that ends the update is pinned to, so only it shows.
          (atBottom || (row === rows[rows.length - 1] && row.isOwn)) &&
          row.id !== landing &&
          !row.systemRun?.events.some((event) => event.id === landing),
      )
      .map((row) => row.key);
    if (keys.length === 0) return;
    this.enteringKeys.update((marked) => new Set([...marked, ...keys]));
    const batch = { keys };
    this.unmounted.push(batch);
    const drop = setTimeout(() => {
      this.enterTimers.delete(drop);
      if (!this.unmounted.includes(batch)) return;
      this.unmounted = this.unmounted.filter((other) => other !== batch);
      this.unmark(keys);
    }, ENTER_MOUNT_WAIT_MS);
    this.enterTimers.add(drop);
    this.startEnterClears();
  }

  /**
   * Start each marked batch's clear once its rows are in the window, so the whole entrance plays:
   * an own send while scrolled far up mounts only after the pin has moved the window to it. A batch
   * that has not mounted within {@link ENTER_MOUNT_WAIT_MS} loses its mark unplayed.
   */
  startEnterClears(): void {
    if (this.unmounted.length === 0) return;
    const rendered = new Set(
      untracked(() => this.windowedRows()).map((row) => row.key),
    );
    this.unmounted = this.unmounted.filter(({ keys }) => {
      if (!rendered.has(keys[keys.length - 1])) return true;
      const timer = setTimeout(() => {
        this.enterTimers.delete(timer);
        this.unmark(keys);
      }, ENTER_CLEAR_MS);
      this.enterTimers.add(timer);
      return false;
    });
  }

  private unmark(keys: readonly string[]): void {
    this.enteringKeys.update((marked) => {
      const next = new Set(marked);
      for (const key of keys) next.delete(key);
      return next;
    });
  }
}
