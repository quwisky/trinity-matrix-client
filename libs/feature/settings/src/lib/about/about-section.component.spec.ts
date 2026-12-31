import { TestBed } from '@angular/core/testing';
import {
  BUILD_INFO,
  ExternalBrowserService,
  type BuildInfo,
} from '@trinity/platform-native';
import { of, type Observable } from 'rxjs';
import { provideTrnIcons } from '@trinity/components/foundations';
import { TrnToastService } from '@trinity/components/overlay';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { fireEvent, render, screen } from '@trinity/testing';
import { describe, expect, it, vi } from 'vitest';
import { AboutSectionComponent } from './about-section.component';
import {
  ThirdPartyLicencesService,
  type ThirdPartyComponent,
  type ThirdPartyLicences,
} from './third-party-licences';

const COMPONENTS: ThirdPartyComponent[] = [
  { name: '@angular/core', license: 'MIT', group: 'app', text: 'MIT text' },
  { name: 'rxjs', license: 'Apache-2.0', group: 'app', text: 'Apache text' },
  { name: 'tslib', license: '0BSD', group: 'app', text: 'BSD text' },
];
const LOADED: ThirdPartyLicences = {
  kind: 'loaded',
  components: COMPONENTS,
  appIncluded: true,
};
const SERDE: ThirdPartyComponent = {
  name: 'serde',
  version: '1.0.229',
  license: 'MIT OR Apache-2.0',
  group: 'crypto',
  source: 'https://github.com/serde-rs/serde',
  text: 'Serde text',
};
const NATIVE: ThirdPartyComponent[] = [
  { name: 'Chromium', license: 'BSD-3-Clause', group: 'desktop', text: 'c' },
  { name: 'capacitor-swift-pm', license: 'MIT', group: 'ios', text: 'i' },
  {
    name: 'androidx.core:core',
    license: 'Apache-2.0',
    group: 'android',
    text: 'a',
  },
  SERDE,
];

interface Options {
  readonly load?: () => Promise<ThirdPartyLicences>;
  readonly trinityLicence?: string | null;
  /** One answer per fetch of Trinity's licence, in order; the last one repeats. */
  readonly trinityLicences?: readonly (string | null)[];
  readonly build?: Partial<BuildInfo>;
  readonly openExternal?: (url: string) => Observable<boolean>;
  /** Leave the groups as the section first shows them, instead of opening each one. */
  readonly collapsed?: boolean;
}

async function renderSection(options: Options = {}) {
  const load = vi.fn(options.load ?? (async () => LOADED));
  const trinity = [
    ...(options.trinityLicences ?? [options.trinityLicence ?? null]),
  ];
  const view = await render(AboutSectionComponent, {
    providers: [
      provideI18nTesting(['common', 'settings']),
      provideTrnIcons(),
      {
        provide: ExternalBrowserService,
        useValue: { open: options.openExternal ?? (() => of(true)) },
      },
      {
        provide: BUILD_INFO,
        useValue: {
          version: '1.2.3',
          commit: 'abc1234',
          builtAt: '2026-12-06T10:00:00.000Z',
          ...options.build,
        },
      },
    ],
    // The zoneless render has no `componentProviders`; replace the component's own provider.
    configureTestBed: (testBed) =>
      testBed.overrideComponent(AboutSectionComponent, {
        set: {
          providers: [
            {
              provide: ThirdPartyLicencesService,
              useValue: {
                load,
                trinityLicence: async () =>
                  trinity.length > 1 ? trinity.shift() : trinity[0],
              },
            },
          ],
        },
      }),
  });
  // Zoneless fixture: let the pending loads resolve, then render what they set.
  const settle = async (): Promise<void> => {
    await new Promise((done) => setTimeout(done));
    view.fixture.detectChanges();
  };
  await settle();
  if (!options.collapsed) {
    for (const group of screen.queryAllByTestId('licence-group'))
      fireEvent.click(group);
    await settle();
  }
  return { ...view, load, settle };
}

const rows = (): string[] =>
  screen
    .queryAllByTestId('licence-row')
    .map((row) => row.getAttribute('data-name') ?? '');

describe('AboutSectionComponent', () => {
  it('shows the version, commit and build date', async () => {
    await renderSection();

    expect(screen.getByTestId('about-version').textContent).toMatch(
      /Version 1\.2\.3 \(abc1234\), built .*2026/,
    );
  });

  it('leaves the build date out when it is unknown', async () => {
    await renderSection({ build: { builtAt: '' } });

    expect(screen.getByTestId('about-version').textContent?.trim()).toBe(
      'Version 1.2.3 (abc1234)',
    );
  });

  it("names Trinity's licence without a text to open when none is bundled", async () => {
    await renderSection();

    expect(screen.getByTestId('about-trinity-licence').tagName).toBe('P');
    expect(screen.queryByRole('button', { name: /MIT licence/ })).toBeNull();
  });

  it("opens Trinity's own licence", async () => {
    const { settle } = await renderSection({
      trinityLicence: 'MIT License\n…',
    });
    const row = await screen.findByRole('button', { name: /MIT licence/ });
    fireEvent.click(row);
    await settle();
    await screen.findByTestId('about-trinity-licence-text');
    expect(screen.getByTestId('about-trinity-licence-text').textContent).toBe(
      'MIT License\n…',
    );
  });

  it('lists the components under their group, with name and licence', async () => {
    await renderSection();

    expect(await screen.findByRole('heading', { name: /^App/ })).toBeTruthy();
    expect(rows()).toEqual(['@angular/core', 'rxjs', 'tslib']);
    expect(screen.getAllByTestId('licence-row')[1].textContent).toContain(
      'Apache-2.0',
    );
  });

  it('searches by name and by licence', async () => {
    const { settle } = await renderSection();
    const search = await screen.findByTestId('licences-search');

    fireEvent.input(search, { target: { value: 'rx' } });

    await settle();
    expect(rows()).toEqual(['rxjs']);

    fireEvent.input(search, { target: { value: 'APACHE' } });

    await settle();
    expect(rows()).toEqual(['rxjs']);

    fireEvent.input(search, { target: { value: 'nothing-like-this' } });

    await settle();
    expect(rows()).toEqual([]);
    expect(screen.getByText('No components match')).toBeTruthy();
  });

  it('announces how many components a search finds', async () => {
    const { settle } = await renderSection();
    const status = screen.getByRole('status');
    expect(status.getAttribute('aria-live')).toBe('polite');
    expect(status.textContent?.trim()).toBe('');

    fireEvent.input(screen.getByTestId('licences-search'), {
      target: { value: 'rx' },
    });
    await settle();
    expect(screen.getByRole('status')).toBe(status);
    expect(status.textContent?.trim()).toBe('1 component found');

    fireEvent.input(screen.getByTestId('licences-search'), {
      target: { value: 'nothing-like-this' },
    });
    await settle();
    expect(status.textContent?.trim()).toBe('0 components found');
  });

  it('leaves the groups alone until the search has two characters', async () => {
    const { settle } = await renderSection({ collapsed: true });

    fireEvent.input(screen.getByTestId('licences-search'), {
      target: { value: 'r' },
    });
    await settle();

    expect(rows()).toEqual([]);
    const group = screen.getByTestId('licence-group');
    expect(group.textContent).toMatch(/App\s+3/);
    expect(group.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(group);
    await settle();
    expect(rows()).toEqual(['@angular/core', 'rxjs', 'tslib']);
  });

  it('points each row and group button at the panel it opens', async () => {
    const { settle } = await renderSection();
    const controls = (button: HTMLElement): string => {
      const id = button.getAttribute('aria-controls') ?? '';
      expect(id).toMatch(/^[A-Za-z][\w-]*$/);
      return id;
    };

    const group = screen.getByTestId('licence-group');
    expect(document.getElementById(controls(group))?.tagName).toBe('UL');

    const buttons = screen.getAllByTestId('licence-row');
    expect(new Set(buttons.map(controls)).size).toBe(buttons.length);
    fireEvent.click(buttons[0]);
    await settle();
    expect(
      document
        .getElementById(controls(buttons[0]))
        ?.contains(screen.getByTestId('licence-text')),
    ).toBe(true);
  });

  it('collapses an expanded row, group or Trinity licence on Escape', async () => {
    const { settle } = await renderSection({
      trinityLicence: 'MIT License\n…',
    });
    const escape = async (button: HTMLElement): Promise<boolean> => {
      // False when the handler took the key, which is what keeps Settings open.
      const untouched = fireEvent.keyDown(button, { key: 'Escape' });
      await settle();
      return untouched;
    };
    const row = screen.getAllByTestId('licence-row')[0];
    const group = screen.getByTestId('licence-group');
    const trinity = screen.getByRole('button', { name: /MIT licence/ });
    fireEvent.click(row);
    fireEvent.click(trinity);
    await settle();

    // The Settings dialog closes on an Escape that reaches the body.
    const reachedBody = vi.fn();
    document.body.addEventListener('keydown', reachedBody);
    expect(await escape(row)).toBe(false);
    document.body.removeEventListener('keydown', reachedBody);
    expect(reachedBody).not.toHaveBeenCalled();
    expect(row.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('licence-text')).toBeNull();
    // Nothing left to collapse: the key goes on to close Settings.
    expect(await escape(row)).toBe(true);

    expect(await escape(trinity)).toBe(false);
    expect(trinity.getAttribute('aria-expanded')).toBe('false');

    expect(await escape(group)).toBe(false);
    expect(group.getAttribute('aria-expanded')).toBe('false');
    expect(rows()).toEqual([]);
  });

  it('opens and closes a licence text from its row button', async () => {
    const { settle } = await renderSection();
    const row = (await screen.findAllByTestId('licence-row'))[1];
    expect(row.tagName).toBe('BUTTON');
    expect(row.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(row);

    await settle();
    expect(row.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByTestId('licence-text').textContent).toBe('Apache text');

    fireEvent.click(row);

    await settle();
    expect(screen.queryByTestId('licence-text')).toBeNull();
  });

  it('shows the groups in page order, with the version after the name', async () => {
    await renderSection({
      load: async () => ({
        kind: 'loaded',
        components: [...NATIVE, ...COMPONENTS],
        appIncluded: true,
      }),
    });

    expect(
      screen
        .getAllByRole('heading', { level: 3 })
        .map((h) => h.textContent?.replace(/\s+/g, ' ').trim()),
    ).toEqual([
      'App 3',
      'Encryption library 1',
      'Android 1',
      'iOS 1',
      'Desktop 1',
    ]);
    const serde = screen
      .getAllByTestId('licence-row')
      .find((row) => row.getAttribute('data-name') === 'serde');
    expect(serde?.textContent).toMatch(
      /serde\s+1\.0\.229\s+MIT OR Apache-2\.0/,
    );
  });

  it('starts with each group closed, and opens one from its heading', async () => {
    const { settle } = await renderSection({ collapsed: true });
    const group = screen.getByTestId('licence-group');
    expect(group.tagName).toBe('BUTTON');
    expect(group.getAttribute('aria-expanded')).toBe('false');
    expect(rows()).toEqual([]);

    fireEvent.click(group);
    await settle();

    expect(group.getAttribute('aria-expanded')).toBe('true');
    expect(rows()).toEqual(['@angular/core', 'rxjs', 'tslib']);
  });

  it('shows what a search finds without opening the group', async () => {
    const { settle } = await renderSection({ collapsed: true });

    fireEvent.input(screen.getByTestId('licences-search'), {
      target: { value: 'rxjs' },
    });
    await settle();

    expect(rows()).toEqual(['rxjs']);
  });

  it('makes a group heading inert while a search holds every group open', async () => {
    const { settle } = await renderSection({ collapsed: true });
    const search = screen.getByTestId('licences-search');
    fireEvent.input(search, { target: { value: 'rxjs' } });
    await settle();

    const group = screen.getByTestId('licence-group');
    expect(group.getAttribute('aria-disabled')).toBe('true');
    // Not a disclosure for now, so Escape on it is not held back from Settings.
    expect(group.hasAttribute('aria-expanded')).toBe(false);
    fireEvent.click(group);
    await settle();
    expect(rows()).toEqual(['rxjs']);

    fireEvent.input(search, { target: { value: '' } });
    await settle();
    expect(group.hasAttribute('aria-disabled')).toBe(false);
    expect(group.getAttribute('aria-expanded')).toBe('false');
    expect(rows()).toEqual([]);
  });

  it('says so when no browser could open the source', async () => {
    const { settle } = await renderSection({
      load: async () => ({
        kind: 'loaded',
        components: [SERDE],
        appIncluded: true,
      }),
      openExternal: () => of(false),
    });
    const show = vi.spyOn(TestBed.inject(TrnToastService), 'show');
    fireEvent.click(screen.getByTestId('licence-row'));
    await settle();

    fireEvent.click(screen.getByTestId('licence-source'));

    expect(show).toHaveBeenCalledWith(
      'Trinity Chat couldn’t open the page in your browser. Try again.',
      expect.objectContaining({ variant: 'danger' }),
    );
  });

  it('opens the source of an open row in the external browser', async () => {
    const openExternal = vi.fn(() => of(true));
    const { settle } = await renderSection({
      load: async () => ({
        kind: 'loaded',
        components: [SERDE],
        appIncluded: true,
      }),
      openExternal,
    });
    expect(screen.queryByTestId('licence-source')).toBeNull();

    fireEvent.click(screen.getByTestId('licence-row'));
    await settle();
    const link = screen.getByTestId('licence-source');
    expect(link.textContent?.trim()).toBe('Source');
    expect(link.getAttribute('href')).toBe('https://github.com/serde-rs/serde');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');

    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    link.dispatchEvent(click);

    expect(openExternal).toHaveBeenCalledWith(
      'https://github.com/serde-rs/serde',
    );
    expect(click.defaultPrevented).toBe(true);
  });

  it('notes that the build leaves the app packages out', async () => {
    await renderSection({
      load: async () => ({
        kind: 'loaded',
        components: NATIVE,
        appIncluded: false,
      }),
    });

    expect(screen.getByTestId('licences-app-missing').textContent?.trim()).toBe(
      "The licences of the app's own packages are not included in this build.",
    );
  });

  it('has no such note when the app packages are there', async () => {
    await renderSection();
    expect(screen.queryByTestId('licences-app-missing')).toBeNull();
  });

  it('says so when a package ships no licence text', async () => {
    const { settle } = await renderSection({
      load: async () => ({
        kind: 'loaded',
        components: [
          { name: '@ng-icons/core', license: 'MIT', group: 'app', text: '' },
        ],
        appIncluded: true,
      }),
    });

    fireEvent.click(await screen.findByTestId('licence-row'));

    await settle();
    expect(screen.getByTestId('licence-text').textContent).toBe(
      'This package ships no licence text.',
    );
  });

  it('shows markup in a licence as literal text', async () => {
    const text = '<script>alert(1)</script> & <b>x</b>';
    const { container, settle } = await renderSection({
      load: async () => ({
        kind: 'loaded',
        components: [{ ...COMPONENTS[0], text }],
        appIncluded: true,
      }),
    });

    fireEvent.click(await screen.findByTestId('licence-row'));

    await settle();

    const shown = screen.getByTestId('licence-text');
    expect(shown.textContent).toBe(text);
    expect(shown.children).toHaveLength(0);
    expect(container.querySelector('script')).toBeNull();
  });

  it('says so when the build carries no licence data', async () => {
    await renderSection({ load: async () => ({ kind: 'absent' }) });

    expect(
      (await screen.findByTestId('licences-absent')).textContent,
    ).toContain('Licence information is not included in this build.');
    expect(screen.queryByTestId('licences-search')).toBeNull();
  });

  it('offers a retry after a failed load, which then shows the list', async () => {
    let attempt = 0;
    const { load, settle } = await renderSection({
      load: async () => (attempt++ === 0 ? { kind: 'failed' } : LOADED),
    });

    expect(await screen.findByTestId('licences-failed')).toBeTruthy();
    fireEvent.click(screen.getByTestId('licences-retry'));
    await settle();

    expect(screen.getByTestId('licence-group').textContent).toMatch(/App\s+3/);
    expect(load).toHaveBeenCalledTimes(2);
    expect(document.activeElement).toBe(screen.getByTestId('licences-search'));
  });

  it('keeps focus in the section when a retry fails again or finds nothing', async () => {
    const results: ThirdPartyLicences[] = [
      { kind: 'failed' },
      { kind: 'failed' },
      { kind: 'absent' },
    ];
    const { settle } = await renderSection({
      load: async () => results.shift() ?? { kind: 'absent' },
    });

    fireEvent.click(screen.getByTestId('licences-retry'));
    await settle();
    expect(document.activeElement).toBe(screen.getByTestId('licences-retry'));

    fireEvent.click(screen.getByTestId('licences-retry'));
    await settle();
    expect(document.activeElement).toBe(screen.getByTestId('licences-absent'));
  });

  it('drops a retry that finishes after the section has gone', async () => {
    let attempt = 0;
    let finish: (result: ThirdPartyLicences) => void = () => undefined;
    const { fixture, settle } = await renderSection({
      load: () =>
        attempt++ === 0
          ? Promise.resolve({ kind: 'failed' })
          : new Promise((done) => (finish = done)),
    });
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);

    fireEvent.click(screen.getByTestId('licences-retry'));
    fixture.destroy();
    finish(LOADED);
    await settle();

    process.off('unhandledRejection', unhandled);
    expect(unhandled).not.toHaveBeenCalled();
  });

  it("fetches Trinity's own licence again on a retry", async () => {
    let attempt = 0;
    const { settle } = await renderSection({
      load: async () => (attempt++ === 0 ? { kind: 'failed' } : LOADED),
      trinityLicences: [null, 'MIT License\n…'],
    });
    expect(screen.queryByRole('button', { name: /MIT licence/ })).toBeNull();

    fireEvent.click(screen.getByTestId('licences-retry'));
    await settle();

    expect(screen.getByRole('button', { name: /MIT licence/ })).toBeTruthy();
  });

  it('does not take focus on the first load', async () => {
    await renderSection();
    expect(document.activeElement).toBe(document.body);
  });

  it('says it is loading while the data is on its way', async () => {
    await renderSection({ load: () => new Promise(() => undefined) });

    expect(screen.getByRole('status').textContent).toContain(
      'Loading licences…',
    );
  });

  it('announces a retry in the status element that was already there', async () => {
    let attempt = 0;
    const { settle } = await renderSection({
      load: () =>
        attempt++ === 0
          ? Promise.resolve({ kind: 'failed' })
          : new Promise(() => undefined),
    });
    const status = screen.getByRole('status');
    expect(status.textContent?.trim()).toBe('');

    fireEvent.click(screen.getByTestId('licences-retry'));
    await settle();

    expect(screen.getByRole('status')).toBe(status);
    expect(status.textContent?.trim()).toBe('Loading licences…');
  });
});
