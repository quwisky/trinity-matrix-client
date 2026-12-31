import type { WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { LocaleService } from '@trinity/runtime/i18n';
import { provideLocaleStub } from '@trinity/runtime/i18n-testing';
import { MatrixError } from 'matrix-js-sdk';
import { MockProvider } from 'ng-mocks';
import {
  NEVER,
  Observable,
  TimeoutError,
  defer,
  firstValueFrom,
  of,
  throwError,
} from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { READ_TIMEOUT_MS } from './admin-request';
import {
  ChangeNotConfirmedError,
  ChangeNotSentError,
  ServerAdminError,
} from './server-admin-error';
import { ServerAdminRequests } from './server-admin-requests.service';
import { ServerAdminRoomAdminsService } from './server-admin-room-admins.service';

const ME = '@me:hs';
const TOM = '@tom:hs';
const BOB = '@bob:hs';
const VIK = '@vik:elsewhere';
const ROOM = '!a/b?:hs';
const ROOM_PATH = '!a%2Fb%3F%3Ahs';

const member = (userId: string, membership = 'join', displayname?: string) => ({
  type: 'm.room.member',
  state_key: userId,
  sender: userId,
  content: { membership, displayname },
});
const powers = (users: Record<string, number>) => ({
  type: 'm.room.power_levels',
  state_key: '',
  sender: TOM,
  content: { users },
});

const WITHOUT_BOB = [member(TOM), powers({ [TOM]: 100 })];
const WITH_BOB = [...WITHOUT_BOB, member(BOB)];
const WITH_BOB_BANNED = [...WITHOUT_BOB, member(BOB, 'ban')];
const WITH_BOB_INVITED = [...WITHOUT_BOB, member(BOB, 'invite')];
const WITH_VIK = [...WITHOUT_BOB, member(VIK)];
const WITH_BOB_AS_ADMIN = [
  member(TOM),
  member(BOB),
  powers({ [TOM]: 100, [BOB]: 100 }),
];
const ADMIN_GONE = [member(TOM, 'leave'), member(BOB), powers({ [TOM]: 100 })];
const BOB_GONE_AS_ADMIN = [
  member(TOM),
  member(BOB, 'leave'),
  powers({ [TOM]: 100, [BOB]: 100 }),
];
const ONLY_VIK_IS_ADMIN = [member(VIK), member(BOB), powers({ [VIK]: 100 })];
const ADMIN_AND_BOB_GONE = [member(TOM, 'leave'), powers({ [TOM]: 100 })];

const failing = (error: unknown) => throwError(() => error);
const refusal = () => new MatrixError({ errcode: 'M_FORBIDDEN' }, 403);

/** Answers each reading with the next of `states`, or fails it with an Error among them. */
function setup({
  states,
  sent = of({}),
}: {
  states: readonly (readonly unknown[] | Error)[];
  sent?: Observable<unknown>;
}) {
  const get = vi.fn((..._request: unknown[]) => NEVER as Observable<unknown>);
  for (const state of states) {
    get.mockReturnValueOnce(
      state instanceof Error ? failing(state) : of({ state }),
    );
  }
  const send = vi.fn((..._request: unknown[]) => sent);
  TestBed.configureTestingModule({
    providers: [
      provideLocaleStub(),
      MockProvider(ServerAdminRequests, { get, send } as never),
    ],
  });
  return { service: TestBed.inject(ServerAdminRoomAdminsService), get, send };
}

describe('ServerAdminRoomAdminsService', () => {
  it("reads a room's admins", async () => {
    const { service, get } = setup({ states: [WITH_BOB] });

    expect(await firstValueFrom(service.admins(ME, ROOM))).toMatchObject({
      roomId: ROOM,
      admins: [{ userId: TOM }],
      candidates: [{ userId: BOB }],
    });
    expect(get).toHaveBeenCalledExactlyOnceWith(
      ME,
      `/v1/rooms/${ROOM_PATH}/state`,
    );
  });

  it.each([
    ['de', ['Ärna', 'Zoe']],
    ['sv', ['Zoe', 'Ärna']],
  ])(
    "sorts names as Trinity's format locale %s does",
    async (locale, names) => {
      const { service } = setup({
        states: [[member(BOB, 'join', 'Zoe'), member(TOM, 'join', 'Ärna')]],
      });
      (
        TestBed.inject(LocaleService).formatLocales as WritableSignal<
          readonly string[] | undefined
        >
      ).set([locale]);

      const { candidates } = await firstValueFrom(service.admins(ME, ROOM));

      expect(candidates.map(({ displayName }) => displayName)).toEqual(names);
    },
  );

  it.each([{}, { state: null }, { state: {} }])(
    "can't read them from the answer %j",
    async (answer) => {
      const { service, get } = setup({ states: [] });
      get.mockReturnValue(of(answer));

      await expect(firstValueFrom(service.admins(ME, ROOM))).rejects.toEqual(
        new ServerAdminError('unsupported'),
      );
    },
  );

  describe('making an admin', () => {
    afterEach(() => void vi.useRealTimers());

    it('sends one request for a member, and says so once they are an admin', async () => {
      const { service, get, send } = setup({
        states: [WITH_BOB, WITH_BOB_AS_ADMIN],
      });

      expect(
        await firstValueFrom(service.makeAdmin(ME, ROOM, BOB)),
      ).toMatchObject({
        outcome: 'made',
        admins: { admins: [{ userId: BOB }, { userId: TOM }] },
      });
      expect(get).toHaveBeenCalledTimes(2);
      expect(get).toHaveBeenCalledWith(ME, `/v1/rooms/${ROOM_PATH}/state`);
      expect(send).toHaveBeenCalledExactlyOnceWith(
        ME,
        'POST',
        `/v1/rooms/${ROOM_PATH}/make_room_admin`,
        { user_id: BOB },
        { abortSignal: expect.any(AbortSignal) },
      );
    });

    it.each([
      ['has left', BOB, WITHOUT_BOB, 'not-in-room'],
      ['is banned', BOB, WITH_BOB_BANNED, 'not-in-room'],
      ['is only invited', BOB, WITH_BOB_INVITED, 'not-in-room'],
      ['is from another server', VIK, WITH_VIK, 'not-in-room'],
      ['has left, as has the admin', BOB, ADMIN_AND_BOB_GONE, 'not-in-room'],
      ['is an admin who has left', BOB, BOB_GONE_AS_ADMIN, 'not-in-room'],
      ['is a remote admin', VIK, ONLY_VIK_IS_ADMIN, 'not-in-room'],
      ['has nobody to hand over', BOB, ADMIN_GONE, 'nobody-left'],
      ['has only a remote admin', BOB, ONLY_VIK_IS_ADMIN, 'nobody-left'],
      ['is an admin already', BOB, WITH_BOB_AS_ADMIN, 'made'],
    ])(
      'sends nothing when the person %s',
      async (_case, userId, state, outcome) => {
        const { service, get, send } = setup({ states: [state] });

        expect(
          await firstValueFrom(service.makeAdmin(ME, ROOM, userId)),
        ).toMatchObject({ outcome, admins: { roomId: ROOM } });
        expect(get).toHaveBeenCalledOnce();
        expect(send).not.toHaveBeenCalled();
      },
    );

    it('is cold', () => {
      const { service, get, send } = setup({ states: [] });
      const read = vi.fn(() => of({ state: WITH_BOB }));
      const post = vi.fn(() => NEVER);
      get.mockReturnValue(defer(read));
      send.mockReturnValue(defer(post));

      const command = service.makeAdmin(ME, ROOM, BOB);

      expect(read).not.toHaveBeenCalled();
      expect(post).not.toHaveBeenCalled();
      command.subscribe();
      expect(read).toHaveBeenCalledOnce();
      expect(post).toHaveBeenCalledOnce();
    });

    it('says when the server accepted it without making them one', async () => {
      const { service, send } = setup({ states: [WITH_BOB, WITH_BOB] });

      expect(
        await firstValueFrom(service.makeAdmin(ME, ROOM, BOB)),
      ).toMatchObject({ outcome: 'not-made', admins: { roomId: ROOM } });
      expect(send).toHaveBeenCalledOnce();
    });

    it("sends nothing when the room can't be read", async () => {
      const cause = refusal();
      const { service, send } = setup({ states: [cause] });

      const failure = await firstValueFrom(
        service.makeAdmin(ME, ROOM, BOB),
      ).catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(ChangeNotSentError);
      expect((failure as Error).cause).toBe(cause);
      expect(send).not.toHaveBeenCalled();
    });

    it('passes a refusal on and reads nothing more', async () => {
      const error = refusal();
      const { service, get } = setup({
        states: [WITH_BOB],
        sent: failing(error),
      });

      await expect(
        firstValueFrom(service.makeAdmin(ME, ROOM, BOB)),
      ).rejects.toBe(error);
      expect(get).toHaveBeenCalledOnce();
    });

    it('gives up on a request that is never answered', async () => {
      vi.useFakeTimers();
      const { service, get, send } = setup({ states: [WITH_BOB], sent: NEVER });
      const failure = firstValueFrom(service.makeAdmin(ME, ROOM, BOB)).catch(
        (error: unknown) => error,
      );

      await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS);

      expect(await failure).toBeInstanceOf(TimeoutError);
      expect(send).toHaveBeenCalledOnce();
      expect(get).toHaveBeenCalledOnce();
    });

    it('aborts each request once its own time is up, and not before', async () => {
      vi.useFakeTimers();
      const { service, send } = setup({ states: [], sent: NEVER });
      const signalOf = (run: number) =>
        (send.mock.calls[run][4] as { abortSignal: AbortSignal }).abortSignal;
      const start = () => {
        vi.mocked(TestBed.inject(ServerAdminRequests).get).mockReturnValueOnce(
          of({ state: WITH_BOB }),
        );
        service.makeAdmin(ME, ROOM, BOB).subscribe({ error: () => undefined });
      };

      start();
      await vi.advanceTimersByTimeAsync(1_000);
      start();
      await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS - 1_001);
      expect(signalOf(0).aborted).toBe(false);

      await vi.advanceTimersByTimeAsync(1);
      expect(signalOf(0).aborted).toBe(true);
      expect(signalOf(1).aborted).toBe(false);
    });

    it.each([
      ['fails', new Error('offline')],
      ['is refused', refusal()],
    ])("isn't confirmed when the second reading %s", async (_case, error) => {
      const { service, send } = setup({ states: [WITH_BOB, error] });

      await expect(
        firstValueFrom(service.makeAdmin(ME, ROOM, BOB)),
      ).rejects.toBeInstanceOf(ChangeNotConfirmedError);
      expect(send).toHaveBeenCalledOnce();
    });
  });
});
