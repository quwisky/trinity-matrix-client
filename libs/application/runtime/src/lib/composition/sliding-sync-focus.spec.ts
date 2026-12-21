import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { WorkspaceNavigationService } from '@trinity/application/workspace';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { describe, expect, it, vi } from 'vitest';
import { provideSlidingSyncFocus } from './sliding-sync-focus';

describe('provideSlidingSyncFocus', () => {
  it('passes the open room to the active account, then clears it', () => {
    const activeRoomId = signal<string | null>(null);
    const focusRoom = vi.fn();
    TestBed.configureTestingModule({
      providers: [
        { provide: WorkspaceNavigationService, useValue: { activeRoomId } },
        { provide: MatrixClientService, useValue: { focusRoom } },
        provideSlidingSyncFocus(),
      ],
    });
    TestBed.inject(WorkspaceNavigationService);

    activeRoomId.set('!a:hs');
    TestBed.tick();
    activeRoomId.set(null);
    TestBed.tick();

    expect(focusRoom.mock.calls).toEqual([['!a:hs'], [null]]);
  });
});
