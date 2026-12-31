import { TestBed } from '@angular/core/testing';
import { MockProvider } from 'ng-mocks';
import { firstValueFrom, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { MasAdminRequests } from './mas-admin-requests.service';
import { MasUsers } from './mas-users';
import { ServerAdminError } from './server-admin-error';

const ME = '@me:one.example:8448';
const ALICE = '@alice:one.example:8448';
const UNSUPPORTED = new ServerAdminError('unsupported');

const resource = (username: string, attributes: object = {}) => ({
  type: 'user',
  id: `id-of-${username}`,
  attributes: {
    username,
    admin: false,
    locked_at: null,
    deactivated_at: null,
    ...attributes,
  },
});

function setup(...answers: unknown[]) {
  const get = vi.fn((..._request: unknown[]) => of(answers.shift()));
  TestBed.configureTestingModule({
    providers: [MockProvider(MasAdminRequests, { get } as never)],
  });
  return { users: TestBed.inject(MasUsers), get };
}

describe('MasUsers', () => {
  describe('find', () => {
    it.each([
      [{}, { admin: false, locked: false, deactivated: false }],
      [{ admin: true }, { admin: true, locked: false, deactivated: false }],
      [
        { locked_at: '2026-12-30T10:00:00Z' },
        { admin: false, locked: true, deactivated: false },
      ],
      [
        { deactivated_at: '2026-12-30T10:00:00Z' },
        { admin: false, locked: false, deactivated: true },
      ],
    ])('reads an account with %o', async (attributes, expected) => {
      const { users } = setup({ data: resource('alice', attributes) });

      expect(await firstValueFrom(users.find(ME, ALICE))).toEqual({
        id: 'id-of-alice',
        ...expected,
      });
    });

    it('asks for exactly the name, escaped', async () => {
      const { users, get } = setup({ data: resource('a/b=c') });

      expect(
        await firstValueFrom(users.find(ME, '@a/b=c:one.example:8448')),
      ).toHaveProperty('id', 'id-of-a/b=c');
      expect(get).toHaveBeenCalledExactlyOnceWith(
        ME,
        '/users/by-username/a%2Fb%3Dc',
      );
    });

    it.each(['@alice:other.example', '@alice:one.example', '@alice'])(
      'knows nobody of another server, and does not ask about %s',
      async (userId) => {
        const { users, get } = setup({ data: resource('alice') });

        expect(await firstValueFrom(users.find(ME, userId))).toBeNull();
        expect(get).not.toHaveBeenCalled();
      },
    );

    it('does not take a similar name for the account', async () => {
      const { users } = setup({ data: resource('Alice') });

      expect(await firstValueFrom(users.find(ME, ALICE))).toBeNull();
    });

    it('answers null for an account the service does not know', async () => {
      const { users, get } = setup();
      get.mockReturnValue(
        throwError(() => new ServerAdminError('not-found')) as never,
      );

      expect(await firstValueFrom(users.find(ME, ALICE))).toBeNull();
    });

    it('passes any other failure on', async () => {
      const { users, get } = setup();
      get.mockReturnValue(throwError(() => UNSUPPORTED) as never);

      await expect(firstValueFrom(users.find(ME, ALICE))).rejects.toBe(
        UNSUPPORTED,
      );
    });

    it.each([
      ['null', null],
      ['a list', { data: [resource('alice')] }],
      ['no attributes', { data: { id: '1' } }],
      ['no ID', { data: { ...resource('alice'), id: undefined } }],
      ['no admin mark', { data: resource('alice', { admin: 'yes' }) }],
      ['a strange lock', { data: resource('alice', { locked_at: 5 }) }],
    ])('refuses an answer with %s', async (_name, answer) => {
      const { users } = setup(answer);

      await expect(firstValueFrom(users.find(ME, ALICE))).rejects.toEqual(
        UNSUPPORTED,
      );
    });
  });

  describe('admins', () => {
    it('reads every page', async () => {
      const { users, get } = setup(
        {
          data: [resource('alice'), resource('bob')],
          links: {
            next: '/api/admin/v1/users?filter[admin]=true&page[after]=id%2B2&page[first]=100',
          },
        },
        { data: [resource('carol')], links: {} },
      );

      expect(await firstValueFrom(users.admins(ME))).toEqual(
        new Set(['alice', 'bob', 'carol']),
      );
      const query = { 'filter[admin]': true, 'page[first]': 100 };
      expect(get.mock.calls).toEqual([
        [ME, '/users', query],
        [ME, '/users', { ...query, 'page[after]': 'id+2' }],
      ]);
    });

    it('stops at a next page that is the same one again', async () => {
      const again = { data: [], links: { next: '/users?page[after]=1' } };
      const { users, get } = setup(again, again, again);

      await expect(firstValueFrom(users.admins(ME))).rejects.toEqual(
        UNSUPPORTED,
      );
      expect(get).toHaveBeenCalledTimes(2);
    });

    it('stops at a page that was read before', async () => {
      const pages = ['1', '2', '1'].map((place) => ({
        data: [],
        links: { next: `/users?page[after]=${place}` },
      }));
      const { users, get } = setup(...pages);

      await expect(firstValueFrom(users.admins(ME))).rejects.toEqual(
        UNSUPPORTED,
      );
      expect(get).toHaveBeenCalledTimes(3);
    });

    it('answers with nobody for an empty list', async () => {
      const { users } = setup({ data: [] });

      expect(await firstValueFrom(users.admins(ME))).toEqual(new Set());
    });

    it.each([
      ['null', null],
      ['no list', { data: {} }],
      ['something else in the list', { data: [null] }],
      ['a next page without a place', { data: [], links: { next: '/users' } }],
      ['a next page that is no address', { data: [], links: { next: 5 } }],
    ])('refuses an answer with %s', async (_name, answer) => {
      const { users } = setup(answer);

      await expect(firstValueFrom(users.admins(ME))).rejects.toEqual(
        UNSUPPORTED,
      );
    });
  });
});
