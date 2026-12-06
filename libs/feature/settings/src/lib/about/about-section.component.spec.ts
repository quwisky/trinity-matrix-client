import { BUILD_INFO, type BuildInfo } from '@trinity/platform-native';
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
const LOADED: ThirdPartyLicences = { kind: 'loaded', components: COMPONENTS };

interface Options {
  readonly load?: () => Promise<ThirdPartyLicences>;
  readonly trinityLicence?: string | null;
  readonly build?: Partial<BuildInfo>;
}

async function renderSection(options: Options = {}) {
  const load = vi.fn(options.load ?? (async () => LOADED));
  const view = await render(AboutSectionComponent, {
    providers: [
      provideTrnIcons(),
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

    expect(await screen.findByRole('heading', { name: 'App' })).toBeTruthy();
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

  it('says so when a package ships no licence text', async () => {
    const { settle } = await renderSection({
      load: async () => ({
        kind: 'loaded',
        components: [
          { name: '@ng-icons/core', license: 'MIT', group: 'app', text: '' },
        ],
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

    expect(await screen.findAllByTestId('licence-row')).toHaveLength(3);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('says it is loading while the data is on its way', async () => {
    await renderSection({ load: () => new Promise(() => undefined) });

    expect(screen.getByRole('status').textContent).toContain(
      'Loading licences…',
    );
  });
});
