import { TestBed } from '@angular/core/testing';
import { ConnectionError } from 'matrix-js-sdk';
import { MockProvider } from 'ng-mocks';
import { NEVER, firstValueFrom, of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MasAdminRequests } from './mas-admin-requests.service';
import { MasCodes } from './mas-codes';
import { UnreadableAnswerError } from './mas-resources';
import {
  ChangeNotConfirmedError,
  ServerAdminError,
} from './server-admin-error';
import { ServerAdminOfferService } from './server-admin-offer.service';
import type { SignUpMode } from './sign-up-codes.model';

const ME = '@me:one.example';
const UNSUPPORTED = new ServerAdminError('unsupported');
const PATH = '/user-registration-tokens';

const resource = (id: string, attributes: object = {}) => ({
  type: 'user-registration_token',
  id,
  attributes: {
    token: `code-${id}`,
    valid: true,
    usage_limit: null,
    times_used: 0,
    created_at: '2026-12-30T10:00:00Z',
    last_used_at: null,
    expires_at: null,
    revoked_at: null,
    ...attributes,
  },
});
const plain = (id: string) => ({
  id,
  code: `code-${id}`,
  accountsAllowed: null,
  accountsCreated: 0,
  endsAt: null,
  revoked: false,
});

/** An empty page that names where the next one starts. */
const pageBefore = (place: string) => ({
  data: [],
  links: { next: `${PATH}?page[after]=${place}` },
});

function setup(...answers: unknown[]) {
  const next = () => {
    const answer = answers.shift();
    return answer instanceof Error ? throwError(() => answer) : of(answer);
  };
  const get = vi.fn((..._request: unknown[]) => next());
  const post = vi.fn((..._request: unknown[]) => next());
  const signUpModeOf = vi.fn((_accountId: string): SignUpMode | null => 'code');
  TestBed.configureTestingModule({
    providers: [
      MockProvider(MasAdminRequests, { get, post } as never),
      MockProvider(ServerAdminOfferService, { signUpModeOf }),
    ],
  });
  return { codes: TestBed.inject(MasCodes), get, post, signUpModeOf };
}

describe('MasCodes', () => {
  afterEach(() => void vi.useRealTimers());

  describe('codes', () => {
    it('reads every page', async () => {
      const { codes, get } = setup(
        {
          data: [
            resource('1', {
              usage_limit: 3,
              times_used: 2,
              expires_at: '2027-01-15T08:00:00Z',
            }),
          ],
          links: { next: `/api/admin/v1${PATH}?page[after]=1&page[first]=100` },
        },
        {
          data: [resource('2', { revoked_at: '2026-12-30T10:00:00Z' })],
          links: {},
        },
      );

      expect(await firstValueFrom(codes.codes(ME))).toEqual([
        {
          ...plain('1'),
          accountsAllowed: 3,
          accountsCreated: 2,
          endsAt: 1_800_000_000_000,
        },
        { ...plain('2'), revoked: true },
      ]);
      expect(get.mock.calls).toEqual([
        [ME, PATH, { 'page[first]': 100 }],
        [ME, PATH, { 'page[first]': 100, 'page[after]': '1' }],
      ]);
    });

    it('fails when a later page does', async () => {
      const lost = new ConnectionError('lost');
      const { codes } = setup(
        { data: [resource('1')], links: { next: `${PATH}?page[after]=1` } },
        lost,
      );

      await expect(firstValueFrom(codes.codes(ME))).rejects.toBe(lost);
    });

    it.each([
      ['1', '1'],
      ['1', '2', '1'],
    ])(
      'stops at a page that was read before: %s, %s, %s',
      async (...places) => {
        const { codes, get } = setup(...places.map(pageBefore));

        await expect(firstValueFrom(codes.codes(ME))).rejects.toEqual(
          new UnreadableAnswerError(),
        );
        expect(get).toHaveBeenCalledTimes(places.length);
      },
    );

    it('reads the same pages again for another subscriber', async () => {
      const last = { data: [resource('2')] };
      const { codes } = setup(pageBefore('1'), last, pageBefore('1'), last);
      const list = codes.codes(ME);

      expect(await firstValueFrom(list)).toEqual([plain('2')]);
      expect(await firstValueFrom(list)).toEqual([plain('2')]);
    });

    it('gives up after a minute, however many pages there are', async () => {
      vi.useFakeTimers();
      const { codes, get } = setup();
      get.mockReturnValue(NEVER);
      const failed = vi.fn();

      codes.codes(ME).subscribe({ error: failed });
      vi.advanceTimersByTime(59_999);
      expect(failed).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);

      expect(failed).toHaveBeenCalledOnce();
    });

    it.each([
      ['null', null],
      ['no data', {}],
      ['no list', { data: {} }],
    ])(
      'says that there are no codes to manage for %s',
      async (_name, answer) => {
        const { codes } = setup(answer);

        await expect(firstValueFrom(codes.codes(ME))).rejects.toEqual(
          UNSUPPORTED,
        );
      },
    );

    it.each([
      ['something else in the list', { data: [null] }],
      ['no code', { data: [resource('1', { token: undefined })] }],
      ['no ID', { data: [{ ...resource('1'), id: undefined }] }],
      ['no count', { data: [resource('1', { times_used: '2' })] }],
      ['a strange limit', { data: [resource('1', { usage_limit: '2' })] }],
      ['a strange end', { data: [resource('1', { expires_at: 'soon' })] }],
      ['a strange revocation', { data: [resource('1', { revoked_at: 5 })] }],
      ['a next page without a place', { data: [], links: { next: PATH } }],
      ['a second page without a list', pageBefore('1'), {}],
    ])('fails as unreadable for %s', async (_name, ...answers) => {
      const { codes } = setup(...answers);

      await expect(firstValueFrom(codes.codes(ME))).rejects.toEqual(
        new UnreadableAnswerError(),
      );
    });
  });

  describe('create', () => {
    it('makes a code with limits, counting the days from subscription', async () => {
      vi.useFakeTimers({ now: 1_000 });
      const { codes, post } = setup({ data: resource('1') });

      const made = codes.create(ME, { accounts: 1, days: 7 });
      vi.setSystemTime(5_000);
      expect(post).not.toHaveBeenCalled();

      expect(await firstValueFrom(made)).toEqual(plain('1'));
      expect(post).toHaveBeenCalledExactlyOnceWith(ME, PATH, {
        usage_limit: 1,
        expires_at: '1970-01-08T00:00:05.000Z',
      });
    });

    it('leaves out the limits that are not set', async () => {
      const { codes, post } = setup({ data: resource('1') });

      await firstValueFrom(codes.create(ME, { accounts: null, days: null }));

      expect(post.mock.calls[0][2]).toStrictEqual({});
    });

    it.each([undefined, null, {}, { data: { id: '1' } }])(
      'is not certain after an answer without the code: %o',
      async (answer) => {
        const { codes, post } = setup(answer);

        await expect(
          firstValueFrom(codes.create(ME, { accounts: 1, days: 7 })),
        ).rejects.toEqual(new ChangeNotConfirmedError());
        expect(post).toHaveBeenCalledOnce();
      },
    );

    it.each([new ServerAdminError('refused', 400), new ConnectionError('x')])(
      'passes a failure on, and sends once: %s',
      async (error) => {
        const { codes, post } = setup(error);

        await expect(
          firstValueFrom(codes.create(ME, { accounts: 1, days: 7 })),
        ).rejects.toBe(error);
        expect(post).toHaveBeenCalledOnce();
      },
    );
  });

  describe('retire', () => {
    const REFUSED = new ServerAdminError('refused', 400);
    const CONFLICT = new ServerAdminError('conflict');
    const REVOKED = {
      data: resource('a/b', { revoked_at: '2026-12-30T10:00:00Z' }),
    };

    it('revokes the code, by its ID', async () => {
      const { codes, get, post } = setup(REVOKED);

      await expect(
        firstValueFrom(codes.retire(ME, 'a/b')),
      ).resolves.toBeUndefined();

      expect(post).toHaveBeenCalledExactlyOnceWith(ME, `${PATH}/a%2Fb/revoke`);
      expect(get).not.toHaveBeenCalled();
    });

    it('counts a code that is gone as retired', async () => {
      const { codes } = setup(new ServerAdminError('not-found'));

      await expect(
        firstValueFrom(codes.retire(ME, 'a/b')),
      ).resolves.toBeUndefined();
    });

    it.each([REFUSED, CONFLICT])(
      'looks once whether a refusal means that it was revoked before: %s',
      async (refusal) => {
        const { codes, get, post } = setup(refusal, REVOKED);

        await expect(
          firstValueFrom(codes.retire(ME, 'a/b')),
        ).resolves.toBeUndefined();
        expect(get).toHaveBeenCalledExactlyOnceWith(ME, `${PATH}/a%2Fb`);
        expect(post).toHaveBeenCalledOnce();
      },
    );

    it('fails with a conflict when the code still works', async () => {
      const { codes, get, post } = setup(CONFLICT, { data: resource('a/b') });

      await expect(firstValueFrom(codes.retire(ME, 'a/b'))).rejects.toBe(
        CONFLICT,
      );
      expect(get).toHaveBeenCalledOnce();
      expect(post).toHaveBeenCalledOnce();
    });

    it.each([
      ['it still works', { data: resource('a/b') }],
      ['that can not be read', new ConnectionError('lost')],
      ['that is no code', {}],
    ])('fails with the refusal when %s', async (_case, read) => {
      const { codes, get, post } = setup(REFUSED, read);

      await expect(firstValueFrom(codes.retire(ME, 'a/b'))).rejects.toBe(
        REFUSED,
      );
      expect(get).toHaveBeenCalledOnce();
      expect(post).toHaveBeenCalledOnce();
    });

    it.each([new ConnectionError('lost'), UNSUPPORTED])(
      'neither looks nor sends again after another failure: %s',
      async (error) => {
        const { codes, get, post } = setup(error);

        await expect(firstValueFrom(codes.retire(ME, 'a/b'))).rejects.toBe(
          error,
        );
        expect(get).not.toHaveBeenCalled();
        expect(post).toHaveBeenCalledOnce();
      },
    );
  });

  it.each(['code', 'not-reported', 'no-passwords', null] as const)(
    'knows what signing up asks for from the offer, without asking: %s',
    async (mode) => {
      const { codes, get, post, signUpModeOf } = setup();
      signUpModeOf.mockReturnValue(mode);

      expect(await firstValueFrom(codes.signUpMode(ME))).toBe(mode);
      expect(signUpModeOf).toHaveBeenCalledExactlyOnceWith(ME);
      expect(get).not.toHaveBeenCalled();
      expect(post).not.toHaveBeenCalled();
    },
  );
});
