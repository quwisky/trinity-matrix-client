import { TestBed } from '@angular/core/testing';
import { EventEmitter } from 'node:events';
import {
  ClientEvent,
  RoomEvent,
  type MatrixClient,
  type Room,
} from 'matrix-js-sdk';
import { describe, expect, it } from 'vitest';
import { PendingUnreadMarks } from './pending-unread-marks';
import type { RoomSummary } from './room-library.service';

/** A room whose synced `m.marked_unread` content the test sets directly. */
function room(roomId: string): Room & { unread?: boolean } {
  const r = {
    roomId,
    unread: undefined as boolean | undefined,
    getAccountData: (type: string) =>
      type === 'm.marked_unread' && r.unread !== undefined
        ? { getContent: () => ({ unread: r.unread }) }
        : undefined,
  };
  return r as unknown as Room & { unread?: boolean };
}

function client(
  rooms: Room[] = [],
): MatrixClient & EventEmitter & { rooms: Room[] } {
  return Object.assign(new EventEmitter(), {
    rooms,
    getRoom(this: { rooms: Room[] }, roomId: string) {
      return this.rooms.find((r) => r.roomId === roomId) ?? null;
    },
  }) as unknown as MatrixClient & EventEmitter & { rooms: Room[] };
}

/** /sync delivered the room's account data. */
function echo(
  c: EventEmitter,
  r: Room & { unread?: boolean },
  unread: boolean,
) {
  r.unread = unread;
  c.emit(RoomEvent.AccountData, {}, r);
}

function setup() {
  const marks = TestBed.inject(PendingUnreadMarks);
  const changes: string[] = [];
  marks.changes.subscribe(({ roomId }) => changes.push(roomId));
  return { marks, changes };
}

describe('PendingUnreadMarks', () => {
  it('get returns what set stored, per client', () => {
    const { marks } = setup();
    const a = client();
    const b = client();

    marks.set(a, '!r', true);

    expect(marks.get(a, '!r')).toBe(true);
    expect(marks.get(b, '!r')).toBeUndefined();
  });

  it('prunes when the echo agrees', () => {
    const { marks, changes } = setup();
    const a = client();
    const r = room('!r');

    marks.set(a, '!r', true);
    marks.written(a, '!r', true);
    echo(a, r, true);

    expect(marks.get(a, '!r')).toBeUndefined();
    expect(changes).toEqual(['!r', '!r']);
  });

  it('keeps a newer mark when an older echo lands', () => {
    const { marks } = setup();
    const a = client();
    const r = room('!r');

    marks.set(a, '!r', true);
    marks.set(a, '!r', false);
    echo(a, r, true);
    expect(marks.get(a, '!r')).toBe(false);

    marks.written(a, '!r', false);
    echo(a, r, false);
    expect(marks.get(a, '!r')).toBeUndefined();
  });

  it('delete removes the entry and the listener', () => {
    const { marks } = setup();
    const a = client();

    marks.set(a, '!r', true);
    marks.delete(a, '!r');

    expect(marks.get(a, '!r')).toBeUndefined();
    expect(a.listenerCount(RoomEvent.AccountData)).toBe(0);
  });

  it('entries belong to one client object', () => {
    const { marks } = setup();
    const before = client();
    const replacement = client();

    marks.set(before, '!r', true);

    expect(marks.get(replacement, '!r')).toBeUndefined();
  });

  it('overlay applies a pending mark and leaves others alone', () => {
    const { marks } = setup();
    const a = client();
    const summary = {
      id: '!r',
      unreadCount: 0,
      markedUnread: false,
      hasUnread: false,
    } as RoomSummary;
    const other = { ...summary, id: '!other' } as RoomSummary;

    marks.set(a, '!r', true);

    expect(marks.overlay(a, summary)).toMatchObject({
      markedUnread: true,
      hasUnread: true,
    });
    expect(marks.overlay(a, other)).toBe(other);
  });

  it('a rollback leaves a newer mark for the same room alone', () => {
    const { marks } = setup();
    const a = client();

    marks.set(a, '!r', true);
    marks.set(a, '!r', false);
    marks.delete(a, '!r', true); // the first write failed

    expect(marks.get(a, '!r')).toBe(false);
  });

  it('forgets a written mark the room already agrees with at the next sync', () => {
    // A server that skips re-sending identical account data sends no echo.
    const { marks } = setup();
    const r = room('!r');
    const a = client([r]);
    r.unread = true;

    marks.set(a, '!r', true);
    a.emit(ClientEvent.Sync, 'SYNCING');
    expect(marks.get(a, '!r')).toBe(true); // still being written

    marks.written(a, '!r', true);
    a.emit(ClientEvent.Sync, 'SYNCING');
    expect(marks.get(a, '!r')).toBeUndefined();
    expect(a.listenerCount(ClientEvent.Sync)).toBe(0);
  });

  it('keeps a written mark the room does not show yet', () => {
    const { marks } = setup();
    const r = room('!r');
    const a = client([r]);

    marks.set(a, '!r', true);
    marks.written(a, '!r', true);
    a.emit(ClientEvent.Sync, 'SYNCING');

    expect(marks.get(a, '!r')).toBe(true);
  });

  it('forgets a written mark for a room the client no longer holds', () => {
    const { marks } = setup();
    const a = client([room('!r')]);

    marks.set(a, '!r', true);
    marks.written(a, '!r', true);
    a.rooms = [];
    a.emit(ClientEvent.Sync, 'SYNCING');

    expect(marks.get(a, '!r')).toBeUndefined();
  });

  it('an echo keeps a mark whose own write is still queued', () => {
    // Mark, clear, mark: the first write's echo matches the third mark, which has not
    // been sent yet. Dropping it would show the clear land before the mark comes back.
    const { marks } = setup();
    const a = client();
    const r = room('!r');

    marks.set(a, '!r', true);
    marks.set(a, '!r', false);
    marks.set(a, '!r', true);
    echo(a, r, true);

    expect(marks.get(a, '!r')).toBe(true);
  });
});
