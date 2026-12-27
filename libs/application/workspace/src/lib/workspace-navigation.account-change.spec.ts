import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { convertToParamMap } from '@angular/router';
import { AccountRuntimeService } from '@trinity/data-access/accounts';
import { encodeRoomSegment } from '@trinity/util/matrix';
import { of } from 'rxjs';
import { describe, expect, it } from 'vitest';
import {
  ALICE,
  BOB,
  type HarnessOptions,
  ROOM,
  harness,
  settle,
} from './workspace-navigation.spec-harness';

const bobsRecent = {
  accountId: BOB,
  scope: { kind: 'recent' },
  roomId: null,
  pane: 'list',
  panel: null,
};

/** Alice's Room is open while Bob is signed in too. */
async function aliceOpen(options: HarnessOptions = {}) {
  const h = harness({ routeAccountId: ALICE, routeRoomId: ROOM, ...options });
  const restoring = signal<ReadonlySet<string>>(new Set());
  Object.assign(TestBed.inject(AccountRuntimeService), {
    restoringAccountIds: restoring.asReadonly(),
  });
  await settle();
  expect(h.service.view()).toMatchObject({ accountId: ALICE, roomId: ROOM });
  h.navigate.mockClear();
  return { ...h, restoring };
}

describe('WorkspaceNavigationService when the active Account changes by itself', () => {
  it("opens the new active Account's Recent once the shown one is removed", async () => {
    const h = await aliceOpen();

    h.activeAccountId.set(BOB);
    await settle();

    expect(h.service.view()).toEqual(bobsRecent);
    expect(h.navigate).toHaveBeenCalledExactlyOnceWith(['/rooms'], {
      queryParams: { account: BOB },
      replaceUrl: true,
    });
    expect(h.conversations.blur).toHaveBeenCalled();
  });

  it('keeps the view when no Account is left', async () => {
    const h = await aliceOpen();

    h.activeAccountId.set(null);
    await settle();

    expect(h.service.view()).toMatchObject({ accountId: ALICE, roomId: ROOM });
    expect(h.navigate).not.toHaveBeenCalled();
  });

  it('keeps the view of an Account that restarts and becomes active again', async () => {
    const h = await aliceOpen();

    h.restoring.set(new Set([ALICE]));
    h.activeAccountId.set(BOB);
    await settle();
    expect(h.navigate).not.toHaveBeenCalled();
    h.activeAccountId.set(ALICE);
    h.restoring.set(new Set());
    await settle();

    expect(h.service.view()).toMatchObject({ accountId: ALICE, roomId: ROOM });
    expect(h.navigate).not.toHaveBeenCalled();
  });

  it('follows once that restart has failed', async () => {
    const h = await aliceOpen();

    h.restoring.set(new Set([ALICE]));
    h.activeAccountId.set(BOB);
    await settle();
    h.restoring.set(new Set());
    await settle();

    expect(h.service.view()).toEqual(bobsRecent);
  });

  it('follows on return to a URL that still names an Account removed elsewhere', async () => {
    const h = await aliceOpen();
    h.locationMode.next('outside');
    h.activeAccountId.set(BOB);
    await settle();
    expect(h.navigate).not.toHaveBeenCalled();
    h.switchActiveAccount.mockImplementation((accountId) =>
      of({ kind: 'failed', accountId, failure: 'account-unavailable' }),
    );

    h.paramMap.next(convertToParamMap({ roomId: encodeRoomSegment(ROOM) }));
    h.locationMode.next('workspace');
    await settle();

    expect(h.service.view()).toEqual(bobsRecent);
    expect(h.navigate).toHaveBeenLastCalledWith(['/rooms'], {
      queryParams: { account: BOB },
      replaceUrl: true,
    });
  });
});
