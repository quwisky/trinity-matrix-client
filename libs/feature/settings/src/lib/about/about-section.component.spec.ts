import {
  BUILD_INFO,
  ExternalBrowserService,
  type BuildInfo,
} from '@trinity/platform-native';
import { of, type Observable } from 'rxjs';
import { provideTrnIcons } from '@trinity/components/foundations';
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
  readonly build?: Partial<BuildInfo>;
  readonly openExternal?: (url: string) => Observable<boolean>;
  /** Leave the groups as the section first shows them, instead of opening each one. */
  readonly collapsed?: boolean;
}

async function renderSection(options: Options = {}) {
  const load = vi.fn(options.load ?? (async () => LOADED));
  const view = await render(AboutSectionComponent, {
    providers: [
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
                trinityLicence: async () => options.trinityLicence ?? null,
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
    expect(
      screen.getByTestId('licence-group').getAttribute('aria-expanded'),
    ).toBe('true');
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

  it('notes that a development build leaves the app packages out', async () => {
    await renderSection({
      load: async () => ({
        kind: 'loaded',
        components: NATIVE,
        appIncluded: false,
      }),
    });

    expect(screen.getByTestId('licences-app-missing').textContent?.trim()).toBe(
      "The app's own package licences are only included in production builds.",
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
  });

  it('says it is loading while the data is on its way', async () => {
    await renderSection({ load: () => new Promise(() => undefined) });

    expect(screen.getByRole('status').textContent).toContain(
      'Loading licences…',
    );
  });
});
