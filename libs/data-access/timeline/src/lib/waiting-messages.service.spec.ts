import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { DraftStoreService } from '@trinity/platform-native';
import { afterEach, expect, it, vi } from 'vitest';
import { conversationDraftKey } from './conversation-draft-key';
import { CONVERSATION_TEXT_SENDER } from './conversation-text-sender.service';
import { WaitingMessages } from './waiting-messages.service';

const ALICE = '@alice:hs';
const BOB = '@bob:hs';

afterEach(() => localStorage.clear());

it("restores each account's waiting rooms once its rooms are ready, and after its first sync", async () => {
  const prepared = signal<string[]>([]);
  const synced = signal<string[]>([]);
  const restore = vi.fn();
  TestBed.configureTestingModule({
    providers: [
      { provide: CONVERSATION_TEXT_SENDER, useValue: { restore } },
      {
        provide: MatrixClientService,
        useValue: {
          accountIds: signal([ALICE, BOB]),
          roomsPrepared: (id: string) => prepared().includes(id),
          serverSynced: (id: string) => synced().includes(id),
          clientFor: (id: string) => ({ getDeviceId: () => `${id}-device` }),
        },
      },
    ],
  });
  const store = TestBed.inject(DraftStoreService);
  await store.init();
  const hold = (accountId: string, roomId: string, waiting: boolean) =>
    store.holdWaiting(conversationDraftKey({ accountId, roomId }), 'txn', {
      body: 'kept',
      deviceId: `${accountId}-device`,
      waiting,
    });
  hold(ALICE, '!one:hs', true);
  hold(ALICE, '!two:hs', true);
  hold(ALICE, '!failed:hs', false);
  hold(BOB, '!bob:hs', true);

  const running = TestBed.inject(WaitingMessages).run().subscribe();
  TestBed.tick();
  expect(restore).not.toHaveBeenCalled();

  prepared.set([ALICE]);
  TestBed.tick();
  const alice = [
    [{ accountId: ALICE, roomId: '!one:hs' }],
    [{ accountId: ALICE, roomId: '!two:hs' }],
  ];
  expect(restore.mock.calls).toEqual(alice);

  synced.set([ALICE]);
  TestBed.tick();
  expect(restore.mock.calls).toEqual([...alice, ...alice]);
  running.unsubscribe();
});
