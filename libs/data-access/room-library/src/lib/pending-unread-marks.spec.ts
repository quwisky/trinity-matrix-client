import { TestBed } from '@angular/core/testing';
import { EventEmitter } from 'node:events';
import { RoomEvent, type MatrixClient, type Room } from 'matrix-js-sdk';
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

function client(): MatrixClient & EventEmitter {
  return new EventEmitter() as unknown as MatrixClient & EventEmitter;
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
});
