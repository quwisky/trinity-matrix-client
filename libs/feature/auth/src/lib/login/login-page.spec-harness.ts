// Shared render for the login.page specs.
import { signal, type WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  ActivatedRoute,
  DefaultUrlSerializer,
  Router,
  type UrlCreationOptions,
  type UrlTree,
} from '@angular/router';
import {
  AuthService,
  AUTHENTICATION_HOMESERVER_DISCOVERY,
  OidcStateStore,
  QrSignInAvailability,
  QrSignInService,
  RegistrationService,
  SignInRedirectService,
  type NewDeviceState,
} from '@trinity/data-access/auth';
import {
  ACCOUNT_LIFECYCLE_PORT,
  AccountRuntimeService,
} from '@trinity/data-access/accounts';
import {
  ACCOUNT_DELETION_LAUNCHER,
  ACCOUNT_REMOVAL_LAUNCHER,
  AppRestartService,
  BUG_REPORT_LAUNCHER,
  QrCodeService,
  SessionStorageService,
  provideHostCapabilities,
  type AccountRemovalLauncher,
  type AccountRemovalOutcome,
} from '@trinity/platform-native';
import { TrnAlertService } from '@trinity/components/overlay';
import {
  provideI18nTesting,
  provideLocaleStub,
} from '@trinity/runtime/i18n-testing';
import { render } from '@trinity/testing';
import { MockProvider } from 'ng-mocks';
import { EMPTY, NEVER, map, of, throwError, type Observable } from 'rxjs';
import { vi } from 'vitest';
import { LoginPage } from './login.page';

export const READY_OUTCOME = {
  kind: 'ready',
  accountId: '@me:hs',
  placement: 'active',
} as const;

export async function renderLogin(
  auth: Partial<AuthService> & {
    discoverHomeserver?: (input: string) => Observable<string>;
  },
  opts: {
    add?: boolean;
    reauth?: string;
    /** `device=new` on a re-auth: sign in as a new device whatever the store holds. */
    newDevice?: boolean;
    record?: unknown;
    /** The device re-auth may reuse; defaults to the record's own. */
    reusableDevice?: string | null;
    /** Whether the re-authenticating account has mention history here; absent reads as unknown. */
    mentionHistory?: boolean;
    /** Make the read of whether the stored device can be reused fail. */
    reusableFails?: boolean;
    oidcStore?: Partial<OidcStateStore>;
    /** Overrides for the redirect handoff (cold Observables that complete). */
    redirect?: Partial<SignInRedirectService>;
    /** Accounts the registry reports, which the erase confirmation names. */
    stored?: { userId: string }[];
    /** Make the registry read fail, as a wedged install would. */
    listFails?: boolean;
    /** What the alert's typed confirmation returns (null = cancelled). */
    typed?: string | null;
    /** What the wipe reports back. */
    report?: { blocked: string[]; failed: string[] };
    /** The app's Report a bug launcher; absent unless a test provides one. */
    bugReport?: { open: () => void };
    /** The account whose deletion led here, as the deletion launcher hands it over. */
    deleted?: string | WritableSignal<string | null>;
    /** Whether the homeserver supports QR sign-in; it does not unless a test says so. */
    qrSupported?: boolean;
    /** The states a QR sign-in emits; it never moves unless a test says so. */
    qrFlow?: Observable<NewDeviceState>;
    /** The navigation state the reset-password page leaves when it signs the person back in. */
    navigationState?: { passwordReset: true };
    /** `?homeserver=`, as the reset and registration pages hand back. */
    homeserver?: string;
    /** How the removal flow ends; the person keeps the account unless a test says so. */
    removal?: Observable<AccountRemovalOutcome>;
    /** Whether another account is live; none is unless a test says so. */
    liveAccount?: boolean;
    /** The active account, for a test in which it changes while the page is open. */
    activeAccount?: WritableSignal<string | null>;
  } = {},
): Promise<{
  fixture: Awaited<ReturnType<typeof render<LoginPage>>>['fixture'];
  cmp: LoginPage;
  router: Router;
  redirect: SignInRedirectService;
  oidcStore: OidcStateStore;
  alert: TrnAlertService;
  reset: AccountRuntimeService;
  restart: AppRestartService;
  removal: AccountRemovalLauncher;
}> {
  const queryParamMap = {
    has: (key: string) => key === 'add' && !!opts.add,
    get: (key: string) =>
      key === 'reauth'
        ? (opts.reauth ?? null)
        : key === 'device' && opts.newDevice
          ? 'new'
          : key === 'homeserver'
            ? (opts.homeserver ?? null)
            : null,
  };
  const discoverHomeserver = auth.discoverHomeserver;
  const { fixture } = await render(LoginPage, {
    providers: [
      provideHostCapabilities(),
      provideI18nTesting(['common', 'auth']),
      provideLocaleStub(),
      MockProvider(AuthService, auth),
      {
        provide: ACCOUNT_LIFECYCLE_PORT,
        useValue: {
          hasMentionHistory: (_accountId?: string, ifUnknown = false) =>
            of(opts.mentionHistory ?? ifUnknown),
        },
      },
      {
        provide: AUTHENTICATION_HOMESERVER_DISCOVERY,
        useValue: {
          discover: (input: string) =>
            (discoverHomeserver?.(input) ?? of(`https://${input}`)).pipe(
              map((baseUrl) => ({ domain: input, baseUrl })),
            ),
        },
      },
      MockProvider(RegistrationService, {
        getAvailability: vi.fn(() => of('unknown' as const)),
      }),
      MockProvider(Router, {
        // routerLink builds its href and watches events through the router.
        events: EMPTY,
        createUrlTree: (commands: unknown[], extras?: UrlCreationOptions) =>
          new DefaultUrlSerializer().parse(
            `${(commands as string[]).join('/')}?${new URLSearchParams(
              extras?.queryParams as Record<string, string>,
            )}`,
          ),
        serializeUrl: (tree: UrlTree) =>
          new DefaultUrlSerializer().serialize(tree),
        currentNavigation: () =>
          opts.navigationState
            ? { extras: { state: opts.navigationState } }
            : null,
      } as unknown as Partial<Router>),
      MockProvider(SignInRedirectService, {
        startSso: vi.fn(() => of(undefined)),
        startOidc: vi.fn(() => of(undefined)),
        ssoAvailable: vi.fn(() => true),
        ...opts.redirect,
      }),
      MockProvider(OidcStateStore, {
        save: vi.fn().mockResolvedValue(undefined),
        peek: vi.fn().mockResolvedValue({}),
        ...opts.oidcStore,
      }),
      MockProvider(SessionStorageService, {
        record: vi.fn(() => of(opts.record ?? null) as never),
        reusableDeviceId: vi.fn((record: { deviceId: string }) =>
          opts.reusableFails
            ? throwError(() => new Error('store unreadable'))
            : of(
                opts.reusableDevice === undefined
                  ? record.deviceId
                  : opts.reusableDevice,
              ),
        ),
        list: vi.fn(() =>
          opts.listFails
            ? throwError(() => new Error('registry unreadable'))
            : (of(opts.stored ?? []) as never),
        ),
        clearAll: vi.fn(() => of([]) as never),
      }),
      MockProvider(TrnAlertService, {
        prompt$: vi.fn(() => of(opts.typed ?? null)),
      }),
      MockProvider(AccountRuntimeService, {
        hasActiveAccount: signal(opts.liveAccount ?? false).asReadonly(),
        activeAccountId: (opts.activeAccount ?? signal(null)).asReadonly(),
        resetInstallation: vi.fn(() =>
          of(
            (opts.report?.blocked.length ?? 0) +
              (opts.report?.failed.length ?? 0) >
              0
              ? ({
                  kind: 'partial-cleanup' as const,
                  issues: [
                    {
                      scope: 'indexed-db' as const,
                      recovery: 'restart-application' as const,
                    },
                  ],
                } as const)
              : ({ kind: 'ready' as const } as const),
          ),
        ),
      }),
      MockProvider(AppRestartService, { restart: vi.fn() }),
      MockProvider(QrSignInAvailability, {
        supports: vi.fn(() => of(opts.qrSupported ?? false)),
      }),
      MockProvider(QrSignInService, {
        signInByShowingCode: vi.fn(() => opts.qrFlow ?? NEVER),
      }),
      MockProvider(QrCodeService),
      ...(opts.bugReport
        ? [{ provide: BUG_REPORT_LAUNCHER, useValue: opts.bugReport }]
        : []),
      ...(opts.deleted
        ? [
            {
              provide: ACCOUNT_DELETION_LAUNCHER,
              useValue: {
                deletedNotice:
                  typeof opts.deleted === 'string'
                    ? signal(opts.deleted).asReadonly()
                    : opts.deleted.asReadonly(),
                dismissDeletedNotice: vi.fn(),
              },
            },
          ]
        : []),
      {
        provide: ACCOUNT_REMOVAL_LAUNCHER,
        useValue: {
          remove: vi.fn(() => opts.removal ?? of({ kind: 'kept' as const })),
        },
      },
      { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap } } },
    ],
  });
  return {
    fixture,
    cmp: fixture.componentInstance,
    router: TestBed.inject(Router),
    redirect: TestBed.inject(SignInRedirectService),
    oidcStore: TestBed.inject(OidcStateStore),
    alert: TestBed.inject(TrnAlertService),
    reset: TestBed.inject(AccountRuntimeService),
    restart: TestBed.inject(AppRestartService),
    removal: TestBed.inject(ACCOUNT_REMOVAL_LAUNCHER),
  };
}
