import { Location } from '@angular/common';
import { Component, type Provider } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter, type Routes } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { TranslocoService } from '@jsverse/transloco';
import { provideTrinityI18n } from '@trinity/runtime/i18n';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type Mock,
  vi,
} from 'vitest';
import {
  RELEASE_NOTES,
  WHATS_NEW_LAUNCHER,
} from '@trinity/data-access/whats-new';
import { BUILD_INFO } from '@trinity/platform-native';
import { TrnSettingsGroupComponent } from '@trinity/components/overlay';
import { matchingSettingsSections } from '../settings-sections';
import { SettingsPage } from './settings.page';

// A trivial routed stand-in for each section sub-page, so the shell can be tested
// without pulling in the sections' SDK-backed services.
@Component({
  selector: 'trn-stub-section',
  template: '<h2>Section heading</h2>',
})
class StubSectionComponent {}

// Appearance carries two parts, so the layout registers them and can scroll to one.
@Component({
  selector: 'trn-stub-parts-section',
  imports: [TrnSettingsGroupComponent],
  template: `
    <trn-settings-group title="Messages" />
    <trn-settings-group title="Code blocks" />
  `,
})
class StubPartsSectionComponent {}

const SECTIONS = [
  'profile',
  'presence',
  'appearance',
  'devices',
  'account',
  'security',
  'notifications',
  'server',
  'privacy',
  'gifs',
  'stickers',
  'shortcuts',
  'about',
  'experimental',
  'advanced',
];

const ROUTES: Routes = [
  { path: 'outside', component: StubSectionComponent },
  {
    path: 'settings',
    component: SettingsPage,
    children: SECTIONS.map((path) => ({
      path,
      component:
        path === 'appearance'
          ? StubPartsSectionComponent
          : StubSectionComponent,
    })),
  },
];

/**
 * Give the shell a deterministic wide/narrow viewport (it reads the text-scaled 48rem
 * breakpoint from `innerWidth`), and let a test simulate a resize via `fireChange`.
 */
function stubViewport(wide: boolean): {
  fireChange: (matches: boolean) => void;
  removeListener: Mock;
} {
  const setWidth = (matches: boolean): void => {
    window.innerWidth = matches ? 1024 : 500;
  };
  setWidth(wide);
  return {
    fireChange: (matches: boolean) => {
      setWidth(matches);
      window.dispatchEvent(new Event('resize'));
    },
    removeListener: vi.spyOn(window, 'removeEventListener'),
  };
}

/** Let any queued async navigation (the redirect effect) settle. */
const flush = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve));

async function harnessAt(
  url: string,
  extraProviders: Provider[] = [],
): Promise<{
  harness: RouterTestingHarness;
  shell: SettingsPage;
  router: Router;
}> {
  TestBed.configureTestingModule({
    providers: [
      provideRouter(ROUTES),
      provideI18nTesting(['common', 'settings']),
      ...extraProviders,
      {
        provide: BUILD_INFO,
        useValue: { version: '9.9.9', commit: 'abc1234', builtAt: '' },
      },
    ],
  });
  const harness = await RouterTestingHarness.create();
  const shell = await harness.navigateByUrl('/settings', SettingsPage);
  if (url !== '/settings') {
    await harness.navigateByUrl(url);
    harness.detectChanges();
  }
  return { harness, shell, router: TestBed.inject(Router) };
}

/** Poll the router until it reaches `url` (the wide-layout redirect is async). */
async function settle(router: Router, url: string): Promise<string> {
  for (let i = 0; i < 30 && router.url !== url; i++) {
    await new Promise((resolve) => setTimeout(resolve));
  }
  return router.url;
}

describe('SettingsPage (shell)', () => {
  const originalWidth = window.innerWidth;
  beforeEach(() => {
    Element.prototype.scrollTo = vi.fn(); // jsdom has none
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    window.innerWidth = originalWidth;
    document.documentElement.style.fontSize = '';
    vi.restoreAllMocks();
  });

  it('opens a part result as the section with the part as its fragment', async () => {
    stubViewport(true);
    const { harness, shell, router } = await harnessAt('/settings/profile');
    const [result] = matchingSettingsSections('code', (key) =>
      TestBed.inject(TranslocoService).translate(key),
    );

    shell['openResult'](result);
    await settle(router, '/settings/appearance#code-blocks');
    harness.detectChanges();

    expect(router.url).toBe('/settings/appearance#code-blocks');
  });

  it('scrolls to a repeated part result after scrolling back to the top', async () => {
    stubViewport(true);
    const scrollTo = vi.fn();
    Element.prototype.scrollTo = scrollTo;
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        observe(): void {}
        disconnect(): void {}
      },
    );
    const { harness, shell, router } = await harnessAt('/settings/appearance');
    const [result] = matchingSettingsSections('code', (key) =>
      TestBed.inject(TranslocoService).translate(key),
    );

    shell['openResult'](result);
    await settle(router, '/settings/appearance#code-blocks');
    harness.detectChanges();
    await harness.fixture.whenStable();
    expect(scrollTo).toHaveBeenCalledTimes(1);

    // Scrolling back to the top clears the address bar's fragment, not the router's.
    const detail = (harness.fixture.nativeElement as HTMLElement).querySelector(
      '[data-testid="settings-detail"]',
    )!;
    detail.dispatchEvent(new Event('scrollend'));
    detail.dispatchEvent(new Event('scroll'));
    await new Promise((resolve) => setTimeout(resolve, 250));
    harness.detectChanges();
    expect(TestBed.inject(Location).path()).toBe('/settings/appearance');
    shell['openResult'](result);
    await flush();
    harness.detectChanges();

    expect(scrollTo).toHaveBeenCalledTimes(2);
  });

  describe('Escape', () => {
    const escape = (target: Element): KeyboardEvent => {
      const event = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      });
      target.dispatchEvent(event);
      return event;
    };

    it('closes the wide page like its close button', async () => {
      stubViewport(true);
      const { harness } = await harnessAt('/settings/profile');
      const back = vi.spyOn(TestBed.inject(Location), 'back');
      escape(harness.fixture.nativeElement.querySelector('h1'));
      expect(back).toHaveBeenCalledOnce();
    });

    it('leaves the key to an expanded select or popover trigger', async () => {
      stubViewport(true);
      const { harness } = await harnessAt('/settings/profile');
      const back = vi.spyOn(TestBed.inject(Location), 'back');
      const trigger = document.createElement('button');
      trigger.setAttribute('aria-expanded', 'true');
      harness.fixture.nativeElement
        .querySelector('.settings-layout__column')
        .append(trigger);
      escape(trigger);
      expect(back).not.toHaveBeenCalled();
    });

    it('steps back to the list on a compact section before it closes', async () => {
      stubViewport(false);
      const { harness, router } = await harnessAt('/settings/profile');
      const back = vi.spyOn(TestBed.inject(Location), 'back');
      escape(harness.fixture.nativeElement.querySelector('h1'));
      await settle(router, '/settings');
      expect(router.url).toBe('/settings');
      expect(back).not.toHaveBeenCalled();
    });
  });

  it('uses the text-scaled breakpoint the dialog uses', async () => {
    stubViewport(true); // 1024px wide: two-pane at 16px text
    document.documentElement.style.fontSize = '32px'; // 48rem is now 1536px
    const { harness } = await harnessAt('/settings/profile');
    const layout = (harness.fixture.nativeElement as HTMLElement).querySelector(
      '.settings-layout',
    );
    expect(layout?.getAttribute('data-compact')).toBe('true');
  });

  it('titles the page with the open section', async () => {
    stubViewport(true);
    const { harness } = await harnessAt('/settings/profile');
    harness.detectChanges();
    const heading = (
      harness.fixture.nativeElement as HTMLElement
    ).querySelector('h1');
    expect(heading?.textContent?.trim()).toBe('Profile');
  });

  it('renders a submenu link for every section', async () => {
    stubViewport(false); // narrow: the index stays on the list
    const { harness } = await harnessAt('/settings');
    const el = harness.fixture.nativeElement as HTMLElement;

    expect(el.querySelectorAll('[data-testid^="settings-nav-"]').length).toBe(
      SECTIONS.length,
    );
    for (const path of SECTIONS) {
      expect(
        el.querySelector(`[data-testid="settings-nav-${path}"]`),
      ).not.toBeNull();
    }
  });

  it('filters directory labels and groups without changing the selected route', async () => {
    stubViewport(false);
    const { harness, router } = await harnessAt('/settings/profile');
    const root = harness.fixture.nativeElement as HTMLElement;
    const search = root.querySelector<HTMLInputElement>('input[type="search"]');
    expect(search).not.toBeNull();
    search!.value = ' APPEAR ';
    search!.dispatchEvent(new Event('input', { bubbles: true }));
    harness.detectChanges();
    expect(
      root.querySelectorAll('[data-testid^="settings-nav-"]'),
    ).toHaveLength(1);
    expect(
      root.querySelector('[data-testid="settings-nav-appearance"]'),
    ).not.toBeNull();
    expect(root.querySelector('[role="status"]')?.textContent).toContain(
      '1 section found',
    );
    expect(router.url).toBe('/settings/profile');
    expect(root.querySelector('h2')?.textContent).toBe('Section heading');

    search!.value = 'Preferences';
    search!.dispatchEvent(new Event('input', { bubbles: true }));
    harness.detectChanges();
    expect(
      Array.from(
        root.querySelectorAll('[data-testid^="settings-nav-"]'),
        (item) => item.textContent?.trim(),
      ),
    ).toEqual(['Appearance', 'Notifications', 'Privacy']);
    expect(
      Array.from(
        root.querySelectorAll('.settings-layout__group-label'),
        (item) => item.textContent?.trim(),
      ),
    ).toEqual(['Preferences']);
  });

  it('retains search through a drill-in and browser Back, then resets on a new presentation', async () => {
    const media = stubViewport(false);
    const { harness, shell, router } = await harnessAt('/settings');
    const root = harness.fixture.nativeElement as HTMLElement;
    const search = root.querySelector<HTMLInputElement>(
      'input[type="search"]',
    )!;
    search.value = 'appear';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    harness.detectChanges();
    root
      .querySelector<HTMLButtonElement>(
        '[data-testid="settings-nav-appearance"]',
      )!
      .click();
    await settle(router, '/settings/appearance');
    harness.detectChanges();
    expect(search.value).toBe('appear');
    await harness.navigateByUrl('/settings');
    harness.detectChanges();
    expect(search.value).toBe('appear');
    expect(
      root
        .querySelector('[data-testid="settings-nav-appearance"]')
        ?.hasAttribute('data-route-focus'),
    ).toBe(true);
    media.fireChange(true);
    harness.detectChanges();
    await flush();
    expect(search.value).toBe('appear');
    // The wide default is independent of the filtered directory.
    expect(router.url).toBe('/settings/profile');
    expect(shell.sectionActive()).toBe(true);
    await harness.navigateByUrl('/outside');
    await harness.navigateByUrl('/settings/profile');
    harness.detectChanges();
    expect(
      (
        harness.fixture.nativeElement as HTMLElement
      ).querySelector<HTMLInputElement>('input[type="search"]')!.value,
    ).toBe('');
  });

  it('returns focus to search when the open section no longer matches on mobile Back', async () => {
    stubViewport(false);
    const { harness, shell } = await harnessAt('/settings/profile');
    const root = harness.fixture.nativeElement as HTMLElement;
    const search = root.querySelector<HTMLInputElement>(
      'input[type="search"]',
    )!;
    search.value = 'appearance';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    harness.detectChanges();
    shell.goBack();
    // The section slides off first; jsdom draws no slide, so it ends on the next render.
    await flush();
    expect(search.hasAttribute('data-route-focus')).toBe(true);
  });

  it('shows the running build version and commit in a footer', async () => {
    stubViewport(false);
    const { harness } = await harnessAt('/settings');
    const footer = (harness.fixture.nativeElement as HTMLElement).querySelector(
      '[data-testid="settings-build"]',
    );
    expect(footer?.textContent).toContain('9.9.9');
    expect(footer?.textContent).toContain('abc1234');
  });

  it("opens What's new from the footer", async () => {
    stubViewport(false);
    const showAll = vi.fn();
    const { harness } = await harnessAt('/settings', [
      {
        provide: RELEASE_NOTES,
        useValue: [
          { version: '1.0.0', date: '2026-01-01', sections: { added: ['x'] } },
        ],
      },
      { provide: WHATS_NEW_LAUNCHER, useValue: { showAll } },
    ]);
    (harness.fixture.nativeElement as HTMLElement)
      .querySelector<HTMLButtonElement>('[data-testid="settings-whats-new"]')!
      .click();
    expect(showAll).toHaveBeenCalledOnce();
  });

  it('keeps the category list at the index on the narrow layout', async () => {
    stubViewport(false);
    const { shell, router } = await harnessAt('/settings');
    await flush(); // a stray narrow redirect (regression) would land here and fail

    expect(router.url).toBe('/settings');
    expect(shell.sectionActive()).toBe(false);
  });

  it('auto-selects the first section on the wide layout', async () => {
    stubViewport(true); // wide: the empty index redirects into the first section
    const { router } = await harnessAt('/settings');

    expect(await settle(router, '/settings/profile')).toBe('/settings/profile');
  });

  it('auto-selects the first section when the layout grows to wide', async () => {
    const media = stubViewport(false); // start narrow: index on the list
    const { harness, router } = await harnessAt('/settings');
    expect(router.url).toBe('/settings');

    media.fireChange(true); // resize past the breakpoint
    harness.detectChanges(); // run the effect that reacts to wide()

    expect(await settle(router, '/settings/profile')).toBe('/settings/profile');
  });

  it('does not force a route change when the layout shrinks to narrow', async () => {
    const media = stubViewport(true); // wide: lands on the first section
    const { harness, router } = await harnessAt('/settings');
    expect(await settle(router, '/settings/profile')).toBe('/settings/profile');

    media.fireChange(false); // shrink to narrow while a section is open
    harness.detectChanges();
    await flush();

    // Narrow only changes the layout (single-pane), never the open section.
    expect(router.url).toBe('/settings/profile');
  });

  it('removes its resize listener when destroyed', async () => {
    const media = stubViewport(false);
    const { harness } = await harnessAt('/settings');

    harness.fixture.destroy();

    expect(media.removeListener).toHaveBeenCalled();
  });

  it('marks the current section link active and exposes aria-current', async () => {
    stubViewport(true);
    const { harness } = await harnessAt('/settings/appearance');
    const el = harness.fixture.nativeElement as HTMLElement;

    const active = el.querySelector('[data-testid="settings-nav-appearance"]');
    const other = el.querySelector('[data-testid="settings-nav-profile"]');
    expect(active?.classList.contains('is-active')).toBe(true);
    expect(active?.getAttribute('aria-current')).toBe('page');
    expect(other?.classList.contains('is-active')).toBe(false);
    expect(other?.getAttribute('aria-current')).toBeNull();
  });

  it('does not redirect a directly-opened section on the wide layout', async () => {
    stubViewport(true); // wide, but a section is deep-linked from the start
    TestBed.configureTestingModule({
      providers: [
        provideRouter(ROUTES),
        provideI18nTesting(['common', 'settings']),
        {
          provide: BUILD_INFO,
          useValue: { version: '9.9.9', commit: 'abc1234', builtAt: '' },
        },
      ],
    });
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/settings/devices'); // shell constructs here
    const router = TestBed.inject(Router);

    // The effect must read the URL (not the not-yet-activated child route) and leave
    // the deep-linked section put, rather than hijacking it to the first section.
    expect(await settle(router, '/settings/devices')).toBe('/settings/devices');
  });

  describe('with the app translations', () => {
    async function openWithTranslations(): Promise<{
      root: HTMLElement;
      harness: RouterTestingHarness;
      http: HttpTestingController;
      transloco: TranslocoService;
    }> {
      stubViewport(true);
      TestBed.configureTestingModule({
        providers: [
          provideRouter(ROUTES),
          provideHttpClient(),
          provideHttpClientTesting(),
          provideTrinityI18n({
            languages: [
              { tag: 'en', endonym: 'English' },
              { tag: 'de', endonym: 'Deutsch' },
            ],
          }),
          {
            provide: BUILD_INFO,
            useValue: { version: '9.9.9', commit: 'abc1234', builtAt: '' },
          },
        ],
      });
      const transloco = TestBed.inject(TranslocoService);
      const http = TestBed.inject(HttpTestingController);
      transloco.load('en').subscribe();
      http.expectOne('assets/i18n/common/en.json').flush({});
      const harness = await RouterTestingHarness.create();
      await harness.navigateByUrl('/settings/appearance#code-blocks');
      const root = harness.fixture.nativeElement as HTMLElement;
      return { root, harness, http, transloco };
    }

    it('renders a section once the settings translations first arrive, and keeps it across a language change', async () => {
      const { root, harness, http, transloco } = await openWithTranslations();
      expect(root.querySelector('trn-stub-parts-section')).toBeNull();

      // Transloco asks for the scope once as the language and once as its fallback.
      for (const request of http.match('assets/i18n/settings/en.json')) {
        request.flush({});
      }
      harness.detectChanges();
      await flush();
      const section = root.querySelector('trn-stub-parts-section');
      expect(section).not.toBeNull();
      expect(root.querySelectorAll('.settings-layout__part')).toHaveLength(2);

      transloco.setActiveLang('de');
      for (const request of http.match(() => true)) request.flush({});
      harness.detectChanges();
      await flush();
      expect(transloco.getActiveLang()).toBe('de');
      expect(root.querySelector('trn-stub-parts-section')).toBe(section);
    });

    it('renders a section when the settings translations fail to load', async () => {
      const { root, harness, http } = await openWithTranslations();
      vi.spyOn(console, 'error').mockImplementation(() => undefined);

      // Fail every attempt, Transloco's retries included.
      for (let attempt = 0; attempt < 10; attempt++) {
        for (const request of http.match('assets/i18n/settings/en.json')) {
          if (!request.cancelled) {
            request.flush(null, { status: 404, statusText: 'Not Found' });
          }
        }
      }
      http.expectNone('assets/i18n/settings/en.json');
      harness.detectChanges();
      await flush();
      expect(root.querySelector('trn-stub-parts-section')).not.toBeNull();
    });
  });

  it('marks a section active when its detail is open', async () => {
    stubViewport(false);
    const { harness, shell } = await harnessAt('/settings/appearance');

    expect(shell.sectionActive()).toBe(true);
    // Which pane shows is a component-owned class on each pane rather than a Tailwind
    // breakpoint utility competing with the unlayered settings stylesheet.
    const el = harness.fixture.nativeElement as HTMLElement;
    const nav = el.querySelector('nav')!;
    const detail = el.querySelector('[data-testid="settings-detail"]')!;
    expect(nav.classList.contains('settings-pane--hidden')).toBe(true);
    expect(detail.classList.contains('settings-pane--hidden')).toBe(false);
  });

  it('moves focus to a directly opened section heading', async () => {
    stubViewport(false);
    const { harness } = await harnessAt('/settings/appearance');

    harness.detectChanges();
    await flush();

    const heading = (
      harness.fixture.nativeElement as HTMLElement
    ).querySelector('[data-testid=settings-detail] h1');
    expect(document.activeElement).toBe(heading);
    expect(heading?.getAttribute('tabindex')).toBe('-1');
  });

  it('skips the mobile directory entry when a drilled-in section grows wide', async () => {
    const media = stubViewport(false);
    const { harness, shell } = await harnessAt('/settings');
    const historyGo = vi
      .spyOn(TestBed.inject(Location), 'historyGo')
      .mockImplementation(() => undefined);

    shell.onSectionNavigate();
    await harness.navigateByUrl('/settings/appearance');
    media.fireChange(true);
    harness.detectChanges();
    shell.goBack();

    expect(historyGo).toHaveBeenCalledWith(-2);
  });

  it('forgets a mobile push after history returns to the directory', async () => {
    const media = stubViewport(false);
    const { harness, shell, router } = await harnessAt('/settings');
    const location = TestBed.inject(Location);
    const historyGo = vi
      .spyOn(location, 'historyGo')
      .mockImplementation(() => undefined);
    const back = vi.spyOn(location, 'back').mockImplementation(() => undefined);

    shell.onSectionNavigate();
    await harness.navigateByUrl('/settings/appearance');
    await harness.navigateByUrl('/settings'); // browser/system Back equivalent
    harness.detectChanges();
    await flush();

    const link = (
      harness.fixture.nativeElement as HTMLElement
    ).querySelector<HTMLElement>('[data-testid=settings-nav-appearance]');
    expect(link?.hasAttribute('data-route-focus')).toBe(true);

    media.fireChange(true);
    harness.detectChanges();
    expect(await settle(router, '/settings/profile')).toBe('/settings/profile');
    shell.goBack();

    expect(back).toHaveBeenCalledOnce();
    expect(historyGo).not.toHaveBeenCalled();
  });

  it('leaves settings via history when the close button is clicked at the index', async () => {
    stubViewport(false);
    const { harness } = await harnessAt('/settings');
    const back = vi
      .spyOn(TestBed.inject(Location), 'back')
      .mockImplementation(() => undefined);

    // Click the real button to exercise the (click)/aria-label template wiring.
    const el = harness.fixture.nativeElement as HTMLElement;
    el.querySelector<HTMLButtonElement>(
      '[data-testid="close-settings"]',
    )?.click();

    expect(back).toHaveBeenCalled();
  });

  it('goes up to the category list from a section on the narrow layout', async () => {
    stubViewport(false);
    const { harness, router } = await harnessAt('/settings/appearance');
    const back = vi.spyOn(TestBed.inject(Location), 'back');

    const el = harness.fixture.nativeElement as HTMLElement;
    el.querySelector<HTMLButtonElement>(
      'button[aria-label="Back to sections"]',
    )?.click();

    // Deterministic "up": routes to the list (history may not hold it), not back().
    expect(await settle(router, '/settings')).toBe('/settings');
    expect(back).not.toHaveBeenCalled();
  });

  it('leaves settings via history from a section on the wide layout', async () => {
    stubViewport(true);
    const { harness } = await harnessAt('/settings/appearance');
    const back = vi
      .spyOn(TestBed.inject(Location), 'back')
      .mockImplementation(() => undefined);

    const el = harness.fixture.nativeElement as HTMLElement;
    el.querySelector<HTMLButtonElement>(
      '[data-testid="close-settings"]',
    )?.click();

    // Desktop: section links replace history, so Back exits through history rather
    // than routing "up" — one press leaves settings without retracing sections.
    expect(back).toHaveBeenCalled();
  });
});
