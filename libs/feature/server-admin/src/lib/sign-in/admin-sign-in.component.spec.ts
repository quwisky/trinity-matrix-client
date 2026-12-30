import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TrnSurfaceService } from '@trinity/components/overlay';
import {
  AdminSignInService,
  type AdminSignInPage,
} from '@trinity/data-access/auth';
import { ServerAdminSessionsService } from '@trinity/data-access/server-admin';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { render, screen } from '@trinity/testing';
import { MockProvider } from 'ng-mocks';
import { Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ServerAdminNavigation } from '../server-admin-navigation';
import { AdminSignInComponent } from './admin-sign-in.component';

const ALICE = '@alice:one.example';
const BOB = '@bob:two.example';
const FAILED = "Couldn't open your server's sign-in page.";

/** Settings, open over the area. */
@Component({ template: '<button data-testid="in-dialog">Try again</button>' })
class DialogComponent {}

const pageOf = (
  accountId: string,
  outside: AdminSignInPage['outside'] = null,
): AdminSignInPage => ({
  accountId,
  baseUrl: 'https://one.example',
  metadata: {} as AdminSignInPage['metadata'],
  outside,
});
const OUTSIDE_PAGE = pageOf(ALICE, {
  provider: 'login.example.net',
  homeserver: 'one.example',
});

/** The page as Alice; the test answers each request. */
async function openSignIn(ended: readonly string[] = []) {
  const searches: Subject<AdminSignInPage>[] = [];
  const openings: Subject<void>[] = [];
  const find = vi.fn((_accountId: string) => {
    const search = new Subject<AdminSignInPage>();
    searches.push(search);
    return search;
  });
  const open = vi.fn((_page: AdminSignInPage, _returnPath: string) => {
    const opening = new Subject<void>();
    openings.push(opening);
    return opening;
  });
  const view = await render(AdminSignInComponent, {
    inputs: { accountId: ALICE },
    providers: [
      provideI18nTesting(['common', 'serverAdmin']),
      MockProvider(ServerAdminNavigation, {
        path: signal('users/sam'),
      }),
      MockProvider(ServerAdminSessionsService, {
        endedByServer: signal<ReadonlySet<string>>(new Set(ended)),
      }),
      MockProvider(AdminSignInService, { find, open }),
    ],
  });
  const settle = () => view.fixture.whenStable();
  return {
    find,
    open,
    searches,
    openings,
    settle,
    press: async () => {
      button().click();
      await settle();
    },
    found: async (page: AdminSignInPage) => {
      searches.at(-1)!.next(page);
      searches.at(-1)!.complete();
      await settle();
    },
    /** On a phone or the desktop, also when the person closed the page. */
    closed: async () => {
      openings.at(-1)!.next();
      openings.at(-1)!.complete();
      await settle();
    },
    fail: async <T>(request: Subject<T>) => {
      request.error(new Error('https://one.example/secret @alice:one.example'));
      await settle();
    },
    actAs: async (accountId: string) => {
      view.fixture.componentRef.setInput('accountId', accountId);
      await settle();
    },
  };
}

const button = () => screen.getByTestId('server-admin-sign-in');
const notice = () => screen.queryByTestId('server-admin-sign-in-other-site');
const alert = () => screen.queryByRole('alert');

describe('AdminSignInComponent', () => {
  const logged = vi.fn((..._data: unknown[]) => undefined);

  beforeEach(() => {
    logged.mockClear();
    vi.spyOn(console, 'warn').mockImplementation(logged);
  });
  afterEach(() => vi.restoreAllMocks());

  it('says why a sign-in is needed and how long it lasts, with one button', async () => {
    const { find } = await openSignIn();

    expect(
      screen.getByText(
        "On one.example, admin access has its own sign-in. Your server's sign-in page opens and asks whether Trinity may manage the server. It only lets admins through.",
      ),
    ).toBeVisible();
    expect(
      screen.getByText(
        'Trinity never saves this access. It ends when you close or reload Trinity, or when you choose End admin access.',
      ),
    ).toBeVisible();
    expect(screen.getAllByRole('button')).toEqual([button()]);
    expect(button()).toHaveAccessibleName('Sign in as admin');
    expect(screen.queryByTestId('server-admin-sign-in-ended')).toBeNull();
    expect(find).not.toHaveBeenCalled();
  });

  it('opens the sign-in page of the account, to come back to this page', async () => {
    const page = pageOf(ALICE);
    const signIn = await openSignIn();

    await signIn.press();
    expect(signIn.find).toHaveBeenCalledExactlyOnceWith(ALICE);
    expect(signIn.open).not.toHaveBeenCalled();
    await signIn.found(page);

    expect(signIn.open).toHaveBeenCalledExactlyOnceWith(page, 'users/sam');
    expect(notice()).toBeNull();
  });

  it('opens one page when pressed twice, and waits meanwhile', async () => {
    const signIn = await openSignIn();
    button().focus();

    button().click();
    button().click();
    await signIn.settle();
    expect(signIn.find).toHaveBeenCalledOnce();
    expect(button()).toHaveAttribute('aria-disabled', 'true');
    expect(button()).toHaveAccessibleDescription('Working…');
    expect(button()).toHaveFocus();

    await signIn.found(pageOf(ALICE));
    expect(button()).toHaveAttribute('aria-disabled', 'true');
    await signIn.press();
    expect(signIn.find).toHaveBeenCalledOnce();
    expect(signIn.open).toHaveBeenCalledOnce();
  });

  it('shows no error once the page was closed, and can open it again', async () => {
    const signIn = await openSignIn();
    await signIn.press();
    await signIn.found(pageOf(ALICE));

    await signIn.closed();

    expect(alert()).toBeNull();
    expect(button()).not.toHaveAttribute('aria-disabled');
    await signIn.press();
    expect(signIn.find).toHaveBeenCalledTimes(2);
  });

  describe('when the page belongs to another site', () => {
    it('names it first, and opens it only after Continue', async () => {
      const signIn = await openSignIn();
      await signIn.press();
      await signIn.found(OUTSIDE_PAGE);

      expect(notice()).toHaveTextContent(
        "You'll sign in with login.example.net, which isn't part of one.example. Continue only if you expect one.example to use this provider.",
      );
      expect(notice()).toHaveAttribute('role', 'status');
      expect(notice()).toHaveFocus();
      expect(signIn.open).not.toHaveBeenCalled();
      expect(screen.getAllByRole('button')).toEqual([button()]);
      expect(button()).toHaveAccessibleName('Continue');
      expect(button()).not.toHaveAttribute('aria-disabled');

      await signIn.press();
      expect(signIn.find).toHaveBeenCalledOnce();
      expect(signIn.open).toHaveBeenCalledExactlyOnceWith(
        OUTSIDE_PAGE,
        'users/sam',
      );

      await signIn.closed();
      expect(notice()).toBeNull();
      expect(button()).toHaveAccessibleName('Sign in as admin');
    });

    it('leaves focus in a dialog that was opened meanwhile', async () => {
      const signIn = await openSignIn();
      await signIn.press();
      TestBed.inject(TrnSurfaceService).open(DialogComponent);
      await signIn.settle();
      screen.getByTestId('in-dialog').focus();

      await signIn.found(OUTSIDE_PAGE);

      expect(notice()).not.toBeNull();
      expect(screen.getByTestId('in-dialog')).toHaveFocus();
    });
  });

  describe('a failure', () => {
    const expectFailure = (signIn: Awaited<ReturnType<typeof openSignIn>>) => {
      expect(alert()).toHaveTextContent(FAILED);
      expect(button()).toHaveAccessibleName('Sign in as admin');
      expect(button()).not.toHaveAttribute('aria-disabled');
      expect(logged).toHaveBeenCalledOnce();
      expect(JSON.stringify(logged.mock.calls)).not.toMatch(/one\.example/);
      expect(signIn.find).toHaveBeenCalledOnce();
    };

    it('to find the page is shown, and the button works again', async () => {
      const signIn = await openSignIn();
      await signIn.press();
      await signIn.fail(signIn.searches[0]);
      expectFailure(signIn);

      await signIn.press();
      expect(alert()).toBeNull();
      expect(signIn.find).toHaveBeenCalledTimes(2);
    });

    it.each([
      ['directly', pageOf(ALICE)],
      ['after Continue', OUTSIDE_PAGE],
    ])('to open the page is shown too, %s', async (_case, page) => {
      const signIn = await openSignIn();
      await signIn.press();
      await signIn.found(page);
      if (page.outside) await signIn.press();
      await signIn.fail(signIn.openings[0]);
      expectFailure(signIn);

      await signIn.press();
      expect(alert()).toBeNull();
      expect(signIn.find).toHaveBeenCalledTimes(2);
    });
  });

  describe('when the acting account changes', () => {
    it('opens nothing that was still being looked for', async () => {
      const signIn = await openSignIn();
      await signIn.press();

      await signIn.actAs(BOB);
      await signIn.found(pageOf(ALICE));

      expect(signIn.open).not.toHaveBeenCalled();
      expect(screen.getByText(/^On two\.example/)).toBeVisible();
      expect(button()).not.toHaveAttribute('aria-disabled');
      await signIn.press();
      expect(signIn.find).toHaveBeenLastCalledWith(BOB);
    });

    it('takes the notice away, and the next press asks anew', async () => {
      const signIn = await openSignIn();
      await signIn.press();
      await signIn.found(OUTSIDE_PAGE);

      await signIn.actAs(BOB);

      expect(notice()).toBeNull();
      expect(button()).toHaveAccessibleName('Sign in as admin');
      await signIn.press();
      expect(signIn.open).not.toHaveBeenCalled();
      expect(signIn.find).toHaveBeenLastCalledWith(BOB);
    });

    it('takes a failure away', async () => {
      const signIn = await openSignIn();
      await signIn.press();
      await signIn.fail(signIn.searches[0]);

      await signIn.actAs(BOB);

      expect(alert()).toBeNull();
    });
  });

  it('says above the rest that the server ended the access of this account', async () => {
    const signIn = await openSignIn([ALICE]);
    const ended = screen.getByText('Your admin access has ended');

    expect(ended.nextElementSibling).toHaveTextContent(
      'Your server no longer accepts it. If a change was still running, check whether it was made.',
    );
    expect(
      ended.compareDocumentPosition(screen.getByText(/^On one\.example/)),
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);

    await signIn.actAs(BOB);
    expect(screen.queryByText('Your admin access has ended')).toBeNull();
  });
});
