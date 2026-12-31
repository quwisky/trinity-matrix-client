import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MockProvider } from 'ng-mocks';
import { Observable, Subject, firstValueFrom, of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MasAdminRequests,
  NoMasInterfaceError,
} from './mas-admin-requests.service';
import { ServerAdminOfferService } from './server-admin-offer.service';
import { ServerAdminSessionsService } from './server-admin-sessions.service';

const ME = '@me:one.example:8448';
const OTHER = '@other:one.example:8448';
const CONFIG = {
  server_name: 'one.example:8448',
  password_login_enabled: true,
};
const byMas = (accounts: string, passwords = true) => ({
  accounts,
  passwords,
  by: 'sign-in-service',
});

/** Only {@link ME} has a separate admin access. */
function setup(answer: Observable<unknown> = of(CONFIG)) {
  const session = signal<object | null>({});
  const get = vi.fn((..._request: unknown[]) => answer);
  TestBed.configureTestingModule({
    providers: [
      MockProvider(MasAdminRequests, { get } as never),
      MockProvider(ServerAdminSessionsService, {
        sessionOf: (id: string) => (id === ME ? session() : null) as never,
      }),
    ],
  });
  return { offer: TestBed.inject(ServerAdminOfferService), get, session };
}

describe('ServerAdminOfferService', () => {
  const warn = vi.fn();

  beforeEach(() => {
    warn.mockClear();
    vi.spyOn(console, 'warn').mockImplementation(warn);
  });
  afterEach(() => vi.restoreAllMocks());

  it('offers accounts through the homeserver without a separate admin access, and asks nobody', async () => {
    const { offer, get } = setup();

    await firstValueFrom(offer.load(OTHER));
    await firstValueFrom(offer.retry(OTHER));

    expect(offer.offerOf(OTHER)).toEqual({
      accounts: 'available',
      passwords: true,
      by: 'homeserver',
    });
    expect(get).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    'offers what the sign-in service has, passwords: %s',
    async (passwords) => {
      const { offer, get } = setup(
        of({ ...CONFIG, password_login_enabled: passwords }),
      );
      const load = offer.load(ME);
      expect(get).not.toHaveBeenCalled();
      expect(offer.offerOf(ME)).toEqual(byMas('checking'));

      await firstValueFrom(load);

      expect(get).toHaveBeenCalledExactlyOnceWith(ME, '/site-config');
      expect(offer.offerOf(ME)).toEqual(byMas('available', passwords));
    },
  );

  it.each([
    ['another server', of({ ...CONFIG, server_name: 'one.example' })],
    ['null', of(null)],
    ['no word about passwords', of({ server_name: CONFIG.server_name })],
    ['a web page', throwError(() => new SyntaxError('x'))],
    ['a lost connection', throwError(() => new TypeError('x'))],
  ])(
    'finds the service unreachable after %s, and logs it',
    async (_name, answer) => {
      const { offer } = setup(answer);

      await firstValueFrom(offer.load(ME));

      expect(offer.offerOf(ME)).toEqual(byMas('unreachable'));
      expect(warn).toHaveBeenCalledOnce();
      expect(JSON.stringify(warn.mock.calls)).not.toContain('one.example');
    },
  );

  it('logs nothing when the service has no admin interface', async () => {
    const { offer } = setup(throwError(() => new NoMasInterfaceError()));

    await firstValueFrom(offer.load(ME));

    expect(offer.offerOf(ME)).toEqual(byMas('unreachable'));
    expect(warn).not.toHaveBeenCalled();
  });

  it('asks once while the answer is awaited, and never again once it is known', async () => {
    const answer = new Subject<unknown>();
    const { offer, get } = setup(answer);
    const done = vi.fn();

    offer.load(ME).subscribe();
    offer.load(ME).subscribe(done);
    offer.retry(ME).subscribe(done);
    answer.next(CONFIG);
    answer.complete();
    await firstValueFrom(offer.load(ME));

    expect(done).toHaveBeenCalledTimes(2);
    expect(get).toHaveBeenCalledOnce();
  });

  it('asks on although whoever asked first has left', () => {
    const answer = new Subject<unknown>();
    const { offer } = setup(answer);

    offer.load(ME).subscribe().unsubscribe();
    answer.next(CONFIG);

    expect(offer.offerOf(ME)).toEqual(byMas('available'));
  });

  it('asks again when told to, keeping the old answer until then', async () => {
    const { offer, get } = setup(throwError(() => new TypeError('x')));
    await firstValueFrom(offer.load(ME));
    const answer = new Subject<unknown>();
    get.mockReturnValue(answer);

    offer.retry(ME).subscribe();
    expect(offer.offerOf(ME)).toEqual(byMas('unreachable'));
    answer.next(CONFIG);

    expect(offer.offerOf(ME)).toEqual(byMas('available'));
  });

  describe('what signing up asks for', () => {
    it.each([
      ['no-passwords', { password_registration_enabled: false }],
      [
        'no-passwords',
        {
          password_registration_enabled: false,
          password_registration_token_required: true,
        },
      ],
      ['code', { password_registration_token_required: true }],
      ['code', { registration_token_required: true }],
      [
        'not-reported',
        {
          password_registration_token_required: false,
          registration_token_required: true,
        },
      ],
      [
        'not-reported',
        {
          password_registration_enabled: true,
          registration_token_required: false,
        },
      ],
      ['not-reported', {}],
    ])('is %s for %o', async (mode, config) => {
      const { offer } = setup(of({ ...CONFIG, ...config }));

      await firstValueFrom(offer.load(ME));

      expect(offer.signUpModeOf(ME)).toBe(mode);
    });

    it('is not known before the answer, without one, or without a separate admin access', async () => {
      const { offer } = setup(throwError(() => new NoMasInterfaceError()));
      expect(offer.signUpModeOf(ME)).toBeNull();

      await firstValueFrom(offer.load(ME));

      expect(offer.signUpModeOf(ME)).toBeNull();
      expect(offer.signUpModeOf(OTHER)).toBeNull();
    });
  });

  it('drops the late answer for an access that was replaced', async () => {
    const late = new Subject<unknown>();
    const { offer, get, session } = setup(late);
    offer.load(ME).subscribe();

    session.set({});
    late.next(CONFIG);
    expect(offer.offerOf(ME)).toEqual(byMas('checking'));

    get.mockReturnValue(of({ ...CONFIG, password_login_enabled: false }));
    await firstValueFrom(offer.load(ME));
    expect(offer.offerOf(ME)).toEqual(byMas('available', false));
  });
});
