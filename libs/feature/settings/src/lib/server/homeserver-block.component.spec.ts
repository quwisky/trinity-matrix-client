import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { computed, signal, type Signal } from '@angular/core';
import { WorkspaceApplicationSurfaceService } from '@trinity/application/workspace';
import { render, screen } from '@trinity/testing';
import { MockProvider } from 'ng-mocks';
import { EMPTY, Observable, Subject, of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HomeserverInfoService,
  type HomeserverInfo,
} from '@trinity/data-access/homeserver';
import { AccountIdentitiesService } from '@trinity/data-access/identity';
import {
  ServerAdminAccessService,
  type ServerAdminAccess,
} from '@trinity/data-access/server-admin';
import {
  TrustAccountStatusService,
  type AccountTrustSummary,
} from '@trinity/data-access/trust';
import { FeatureFlagsService } from '@trinity/platform-native';
import { HomeserverBlockComponent } from './homeserver-block.component';

const USER_ID = '@me:example.org';

/** A fully-answered record; each test narrows the field it is about. */
function info(overrides: Partial<HomeserverInfo> = {}): HomeserverInfo {
  return {
    userId: USER_ID,
    serverName: 'example.org',
    baseUrl: 'https://example.org',
    discovered: false,
    software: {
      name: 'Synapse',
      version: '1.158.0',
      source: 'base-url',
      host: 'https://example.org',
    },
    specVersions: ['v1.11', 'v1.12'],
    unstableFeatures: [],
    capabilities: {
      defaultRoomVersion: '10',
      roomVersions: null,
      canChangePassword: true,
    },
    ...overrides,
  };
}

interface ServerAdmin {
  /** The server administration switch. */
  readonly on: boolean;
  /** The held answer; null before the first one arrives. */
  readonly access?: Signal<ServerAdminAccess | null>;
  readonly refresh?: (userId: string) => Observable<void>;
}

const adminProviders = ({
  on,
  access = signal(null),
  refresh = () => of(undefined),
}: ServerAdmin) => [
  MockProvider(FeatureFlagsService, { serverAdmin: signal(on).asReadonly() }),
  MockProvider(ServerAdminAccessService, {
    access: computed<ReadonlyMap<string, ServerAdminAccess>>(() => {
      const held = access();
      return held ? new Map([[USER_ID, held]]) : new Map();
    }),
    refresh,
  }),
];

function renderBlock(
  record: HomeserverInfo | null,
  load: Observable<void> = of(undefined),
  trust: AccountTrustSummary | null = null,
  serverAdmin: ServerAdmin = { on: false },
) {
  const infos = signal<ReadonlyMap<string, HomeserverInfo>>(
    record ? new Map([[USER_ID, record]]) : new Map(),
  );
  const summaries = signal<ReadonlyMap<string, AccountTrustSummary>>(
    trust ? new Map([[USER_ID, trust]]) : new Map(),
  );
  return render(HomeserverBlockComponent, {
    inputs: { userId: USER_ID },
    providers: [
      provideI18nTesting(['common', 'settings']),
      MockProvider(HomeserverInfoService, {
        infos: infos.asReadonly(),
        load: () => load,
      }),
      MockProvider(AccountIdentitiesService, {
        identityOf: (userId: string) => ({
          userId,
          displayName: 'Me',
          avatarMxc: null,
        }),
      }),
      MockProvider(TrustAccountStatusService, {
        summaries: summaries.asReadonly(),
      }),
      ...adminProviders(serverAdmin),
    ],
  });
}

const text = (container: Element, testid: string) =>
  container.querySelector(`[data-testid="${testid}"]`)?.textContent?.trim();

/** The heading levels in document order, as a section sits under its page's h1. */
function skippedHeadingLevel(root: HTMLElement): string | null {
  let previous = 1;
  for (const heading of root.querySelectorAll('h1, h2, h3, h4, h5, h6')) {
    const level = Number(heading.tagName.slice(1));
    if (level > previous + 1) {
      return `${heading.tagName} "${heading.textContent?.trim()}" follows h${previous}`;
    }
    previous = level;
  }
  return null;
}

describe('HomeserverBlockComponent', () => {
  beforeEach(() => vi.clearAllMocks());

  it('heads the block with the account it describes', async () => {
    // Nothing else asserted the heading, so the whole `AccountIdentitiesService` dependency —
    // which exists only for this line — could be dropped for the bare mxid unnoticed.
    const { container } = await renderBlock(info());

    expect(text(container, 'hs-account')).toBe('Me');
  });

  it('marks the account when its device here is unverified, beside the heading', async () => {
    const { container } = await renderBlock(
      info(),
      of(undefined),
      'unverified',
    );

    expect(text(container, 'hs-account-unverified')).toBe('Unverified');
    // Inside the heading, so heading navigation and the block's name both say it.
    const heading = container.querySelector('[data-testid="hs-account"]');
    expect(
      heading?.querySelector('[data-testid="hs-account-unverified"]'),
    ).not.toBeNull();
    expect(heading?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
      'Me Unverified',
    );
    const block = container.querySelector('[data-testid="server-block"]');
    expect(block?.getAttribute('aria-label')).toBe(
      'Homeserver for Me, unverified',
    );
    expect(block?.getAttribute('data-trust')).toBe('unverified');
  });

  it.each(['verified', 'not-set-up', 'unknown'] as const)(
    'shows no mark for an account that is %s',
    async (trust) => {
      const { container } = await renderBlock(info(), of(undefined), trust);

      expect(
        container.querySelector('[data-testid="hs-account-unverified"]'),
      ).toBeNull();
      const block = container.querySelector('[data-testid="server-block"]');
      expect(block?.getAttribute('aria-label')).toBe('Homeserver for Me');
      // A positive anchor, so a journey can wait for the status before asserting no mark.
      expect(block?.getAttribute('data-trust')).toBe(trust);
    },
  );

  it('skips no heading level under the page heading', async () => {
    const { container } = await renderBlock(info());

    expect(container.querySelector('h2')).not.toBeNull();
    expect(skippedHeadingLevel(container as HTMLElement)).toBeNull();
  });

  it('shows a build-suffixed version verbatim rather than tidying it up', async () => {
    // matrix.org's real answer. The suffix is the half that says WHICH build is live, which
    // is the question that asked for this feature — trimming to `1.158.0` would throw away
    // exactly the information the reader came for.
    const version = '1.158.0 (b=matrix-org-hotfixes-priv,5569b9e479)';
    const { container } = await renderBlock(
      info({
        software: {
          name: 'Synapse',
          version,
          source: 'delegated',
          host: 'https://matrix-federation.example.org',
        },
      }),
    );

    expect(text(container, 'hs-software')).toBe(`Synapse ${version}`);
  });

  it('reads Unknown, not blank, when neither attempt answered', async () => {
    // The requirement in the issue: unknown or hidden, never an error. A blank value would
    // read as a rendering bug rather than as an answer.
    const { container } = await renderBlock(info({ software: null }));

    expect(text(container, 'hs-software')).toBe('Unknown');
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it('still shows the URL when every remote field is unknown', async () => {
    // The local half of the block never needed the network, so an unreachable server must
    // not blank the whole thing.
    const { container } = await renderBlock(
      info({ software: null, specVersions: null, capabilities: null }),
    );

    expect(text(container, 'hs-url')).toBe('https://example.org');
    expect(text(container, 'hs-spec-versions')).toBe('Unknown');
  });

  it('omits the server-name row when it IS the homeserver', async () => {
    // One render per test: `render()` configures the TestBed, which cannot be reconfigured
    // once instantiated, so the two halves of this pair are two tests.
    const { container } = await renderBlock(info({ discovered: false }));

    expect(
      container.querySelector('[data-testid="hs-server-name"]'),
    ).toBeNull();
  });

  it('shows the server name when it differs from the homeserver', async () => {
    const { container } = await renderBlock(
      info({
        discovered: true,
        serverName: 'example.org',
        baseUrl: 'https://matrix.example.org',
      }),
    );

    expect(text(container, 'hs-server-name')).toContain('example.org');
  });

  it('describes a differing server name without claiming .well-known', async () => {
    // Trinity does not record HOW the URL was arrived at, and a hand-typed address that
    // happens to differ looks identical from here. The copy therefore states what is true —
    // the two values — rather than naming a mechanism it cannot verify.
    const { container } = await renderBlock(
      info({ discovered: true, baseUrl: 'https://matrix.example.org' }),
    );

    const row = text(container, 'hs-server-name') ?? '';
    expect(row).toContain('a different address');
    expect(row).not.toContain('.well-known');
    // Nor any other word for the mechanism: "discovered" was the previous wording and it
    // claimed the same unverifiable thing in softer clothes.
    expect(row).not.toContain('discovered');
  });

  it('lists the spec versions the server advertises', async () => {
    const { container } = await renderBlock(info());

    expect(text(container, 'hs-spec-versions')).toBe('v1.11, v1.12');
  });

  it('shows the capability rows the server stated', async () => {
    const { container } = await renderBlock(info());

    expect(text(container, 'hs-room-version')).toBe('10');
    expect(text(container, 'hs-change-password')).toBe('Supported here');
  });

  it('omits a capability row the server left unstated', async () => {
    // null means "the server did not say", which is not the same as "no" — rendering it as
    // a definite answer would be a guess presented as a fact.
    const { container } = await renderBlock(
      info({
        capabilities: {
          defaultRoomVersion: null,
          roomVersions: null,
          canChangePassword: null,
        },
      }),
    );

    expect(
      container.querySelector('[data-testid="hs-room-version"]'),
    ).toBeNull();
    expect(
      container.querySelector('[data-testid="hs-change-password"]'),
    ).toBeNull();
  });

  it('puts unstable features behind a disclosure, counted', async () => {
    const { container } = await renderBlock(
      info({ unstableFeatures: ['org.matrix.msc3916', 'org.matrix.msc4028'] }),
    );

    const details = container.querySelector('[data-testid="hs-unstable"]');
    expect(details?.querySelector('summary')?.textContent?.trim()).toBe(
      '2 enabled',
    );
    expect(details?.querySelectorAll('li').length).toBe(2);
  });

  it('wraps the flags across the row, not inside the 16rem value column', async () => {
    // Real flags run to 45 characters (`uk.half-shot.msc2666.query_mutual_rooms.stable`), so in
    // the 16rem column that caps every other value no two of them share a line.
    const { container } = await renderBlock(
      info({
        unstableFeatures: [
          'org.matrix.msc4380.stable',
          'uk.half-shot.msc2666.query_mutual_rooms.stable',
        ],
      }),
    );

    const details = container.querySelector('[data-testid="hs-unstable"]');
    expect(details?.className).not.toMatch(/\bmax-w-/);
    expect(details?.querySelector('ul')?.className).toContain('flex-wrap');
  });

  it('omits the unstable row entirely when none are enabled', async () => {
    const { container } = await renderBlock(info({ unstableFeatures: [] }));

    expect(container.querySelector('[data-testid="hs-unstable"]')).toBeNull();
  });

  it('shows a status line while the first probe is still running', async () => {
    // An absent record is "not asked yet" and a record full of nulls is "asked, unknown".
    // Collapsing the two would leave an unreachable server spinning forever.
    const { container } = await renderBlock(null, new Observable<void>());

    expect(text(container, 'hs-loading')).toContain('Checking');
    expect(container.querySelector('[data-testid="hs-software"]')).toBeNull();
  });

  it('announces the ANSWER, not only that it is looking', async () => {
    // The live region is persistent and its CONTENT changes. Wired the other way round — a
    // region inserted with its loading text and then removed when the rows replace it — a
    // screen reader hears "Checking…" and then silence, on a surface whose entire point is
    // a value that arrives seconds later. Same rule the banner component states.
    const { container } = await renderBlock(info());
    const live = container.querySelector('[data-testid="hs-status"]');

    expect(live?.getAttribute('aria-live')).toBe('polite');
    expect(live?.textContent).toContain('Synapse 1.158.0');
    // And the loading line is gone — the region above is the one thing that persists across
    // both states, which is what lets it be updated rather than replaced.
    expect(container.querySelector('[data-testid="hs-loading"]')).toBeNull();
  });

  it('announces an unknown version rather than falling silent', async () => {
    const { container } = await renderBlock(info({ software: null }));

    expect(
      container.querySelector('[data-testid="hs-status"]')?.textContent,
    ).toContain('server version unknown');
  });

  it('keeps the visible status out of the announcement', async () => {
    // Two live regions saying the same thing double-announce; the visible line is decoration
    // for the region above it.
    const { container } = await renderBlock(null, new Observable<void>());

    expect(
      container
        .querySelector('[data-testid="hs-loading"]')
        ?.getAttribute('aria-hidden'),
    ).toBe('true');
    expect(
      container.querySelector('[data-testid="hs-status"]')?.textContent,
    ).toContain('Checking');
  });

  it('says so when a probe finished without storing anything', async () => {
    // The third state. It used to render a bare heading and nothing else — the exact silent
    // blank the error branch below is wired to prevent.
    const { container } = await renderBlock(null, of(undefined));

    expect(text(container, 'hs-unchecked')).toContain('Not checked yet');
  });

  it('loads through the service on first render', async () => {
    const load = vi.fn(() => of(undefined));
    const infos = signal<ReadonlyMap<string, HomeserverInfo>>(new Map());
    await render(HomeserverBlockComponent, {
      inputs: { userId: USER_ID },
      providers: [
        provideI18nTesting(['common', 'settings']),
        MockProvider(HomeserverInfoService, {
          infos: infos.asReadonly(),
          load,
        }),
        MockProvider(AccountIdentitiesService, {
          identityOf: (userId: string) => ({
            userId,
            displayName: 'Me',
            avatarMxc: null,
          }),
        }),
        ...adminProviders({ on: false }),
      ],
    });

    // `load`, not `refresh`: opening the section a second time must not re-probe. The
    // deliberate re-check is the section's Check again button.
    expect(load).toHaveBeenCalledWith(USER_ID);
  });

  it('surfaces an error inline rather than leaving the block blank', async () => {
    // The branch is unreachable today — the service resolves rather than throws, which its
    // own spec asserts — so this pins the wiring, not a live path: if the service ever does
    // start failing, the block says so instead of rendering nothing.
    const { container } = await renderBlock(
      null,
      throwError(() => new Error('probe exploded')),
    );

    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      'probe exploded',
    );
  });

  describe('server administration', () => {
    const adminRow = () => screen.queryByTestId('server-admin-state');
    const tryAgain = () => screen.queryByTestId('server-admin-try-again');
    const renderAdmin = (serverAdmin: ServerAdmin) =>
      renderBlock(info(), of(undefined), null, serverAdmin);

    it('shows no state while the switch is off', async () => {
      await renderAdmin({ on: false, access: signal('admin') });

      expect(adminRow()).toBeNull();
      expect(screen.getByRole('status')).toHaveTextContent(
        /^Me: Synapse 1\.158\.0$/,
      );
    });

    it.each([
      [null, 'checking', 'Checking…'],
      ['not-admin', 'not-admin', 'Not an admin on this server'],
      [
        'separate-sign-in',
        'separate-sign-in',
        "Admin access needs a separate sign-in that Trinity Chat doesn't support yet",
      ],
      [
        'unavailable',
        'unavailable',
        "This server's admin interface isn't available from here",
      ],
      ['unreachable', 'unreachable', "Couldn't check"],
    ] as const)(
      'says what a check of %s means',
      async (access, state, copy) => {
        await renderAdmin({ on: true, access: signal(access) });

        expect(adminRow()).toHaveAttribute('data-state', state);
        expect(adminRow()).toHaveTextContent(copy);
        expect(screen.getByRole('status')).toHaveTextContent(`Me: ${copy}`);
        expect(tryAgain() !== null).toBe(access === 'unreachable');
      },
    );

    it('opens the area as this account when it is an admin', async () => {
      const { fixture } = await renderAdmin({
        on: true,
        access: signal('admin'),
      });
      const open = vi
        .spyOn(
          fixture.debugElement.injector.get(WorkspaceApplicationSurfaceService),
          'open',
        )
        .mockReturnValue(EMPTY);

      expect(adminRow()).toHaveAttribute('data-state', 'admin');
      expect(screen.getByRole('status')).toHaveTextContent(
        "Me: You're an admin on this server",
      );
      const button = screen.getByRole('button', { name: 'Open server admin' });
      expect(button).toBe(screen.getByTestId('server-admin-open'));
      button.click();

      expect(open).toHaveBeenCalledExactlyOnceWith({
        surface: { kind: 'server-admin', section: null, accountId: USER_ID },
      });
    });

    it('opens the area as this account to sign in as admin', async () => {
      const { fixture } = await renderAdmin({
        on: true,
        access: signal('sign-in-needed'),
      });
      const open = vi
        .spyOn(
          fixture.debugElement.injector.get(WorkspaceApplicationSurfaceService),
          'open',
        )
        .mockReturnValue(EMPTY);

      expect(adminRow()).toHaveAttribute('data-state', 'sign-in-needed');
      expect(screen.getByRole('status')).toHaveTextContent(
        'Me: Sign in as admin',
      );
      const button = screen.getByRole('button', { name: 'Sign in as admin' });
      expect(button).toBe(screen.getByTestId('server-admin-sign-in-open'));
      expect(screen.queryByTestId('server-admin-open')).toBeNull();
      button.click();

      expect(open).toHaveBeenCalledExactlyOnceWith({
        surface: { kind: 'server-admin', section: null, accountId: USER_ID },
      });
    });

    it.each([
      ['still running', new Observable<void>()],
      ['finished without an answer', of(undefined)],
    ])(
      'comes first in the block, with the server probe %s',
      async (_probe, load) => {
        await renderBlock(null, load, null, {
          on: true,
          access: signal('admin'),
        });

        expect(adminRow()).toHaveAttribute('data-state', 'admin');
        // The live region between them is for screen readers only.
        expect(adminRow()?.previousElementSibling).toBe(
          screen.getByRole('status'),
        );
        expect(screen.getByRole('status').previousElementSibling).toBe(
          screen.getByTestId('hs-account'),
        );
      },
    );

    describe('Try again', () => {
      /** Press Try again from the keyboard's place, and hold the answer back. */
      async function pressTryAgain() {
        const access = signal<ServerAdminAccess | null>('unreachable');
        const answer = new Subject<void>();
        const refresh = vi.fn(() => answer);
        const { fixture } = await renderAdmin({ on: true, access, refresh });
        const button = screen.getByRole('button', { name: 'Try again' });
        button.focus();
        button.click();
        fixture.detectChanges();
        const settle = (result: ServerAdminAccess) => {
          access.set(result);
          answer.next();
          answer.complete();
          fixture.detectChanges();
        };
        return { button, refresh, settle };
      }

      it('checks this account again, and announces each step in one live region', async () => {
        const { refresh, settle } = await pressTryAgain();
        const live = screen.getByRole('status');

        expect(refresh).toHaveBeenCalledExactlyOnceWith(USER_ID);
        expect(adminRow()).toHaveAttribute('data-state', 'checking');
        expect(live).toHaveTextContent('Me: Checking…');

        settle('admin');

        expect(adminRow()).toHaveAttribute('data-state', 'admin');
        expect(screen.getByRole('status')).toBe(live);
        expect(live).toHaveTextContent("Me: You're an admin on this server");
      });

      it('keeps focus on the button when the check fails again', async () => {
        const { button, settle } = await pressTryAgain();

        settle('unreachable');

        expect(adminRow()).toHaveAttribute('data-state', 'unreachable');
        expect(button).toHaveFocus();
      });

      it.each([
        ['not-admin', 'Not an admin on this server'],
        ['admin', 'Open server admin'],
      ] as const)(
        'moves focus to the answer %s when the button goes away',
        async (access, copy) => {
          const { button, settle } = await pressTryAgain();

          settle(access);

          expect(button).not.toBeInTheDocument();
          expect(adminRow()).toContainElement(
            document.activeElement as HTMLElement,
          );
          expect(document.activeElement).toHaveTextContent(copy);
        },
      );

      it('leaves focus alone when it has moved on from the button', async () => {
        const { button, settle } = await pressTryAgain();
        button.blur();

        settle('admin');

        expect(document.body).toHaveFocus();
      });
    });
  });
});
