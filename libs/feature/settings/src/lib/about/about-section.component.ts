import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal,
} from '@angular/core';
import { TrnButton, TrnInput } from '@trinity/components/controls';
import { TrnIconComponent } from '@trinity/components/foundations';
import { TrnSettingsGroupComponent } from '@trinity/components/overlay';
import { BUILD_INFO } from '@trinity/platform-native';
import {
  ThirdPartyLicencesService,
  type ThirdPartyComponent,
  type ThirdPartyGroup,
  type ThirdPartyLicences,
} from './third-party-licences';

/** Groups in page order, with the heading each one shows. */
const GROUPS: readonly (readonly [ThirdPartyGroup, string])[] = [
  ['app', 'App'],
  ['crypto', 'Encryption library'],
  ['android', 'Android'],
  ['ios', 'iOS'],
  ['desktop', 'Desktop'],
];

interface LicenceGroup {
  readonly heading: string;
  readonly components: readonly ThirdPartyComponent[];
}

/** About: the running build, Trinity's licence, and the licences of what it ships. */
@Component({
  selector: 'trn-about-section',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './about-section.component.html',
  imports: [TrnSettingsGroupComponent, TrnButton, TrnInput, TrnIconComponent],
  providers: [ThirdPartyLicencesService],
})
export class AboutSectionComponent {
  private readonly licences = inject(ThirdPartyLicencesService);
  private readonly build = inject(BUILD_INFO);

  protected readonly versionLine = this.describeBuild();
  protected readonly trinityLicence = signal<string | null>(null);
  protected readonly trinityLicenceOpen = signal(false);
  protected readonly state = signal<ThirdPartyLicences | 'loading'>('loading');
  protected readonly query = signal('');
  /** The open row's key; one licence text is shown at a time. */
  protected readonly open = signal<string | null>(null);

  protected readonly groups = computed<readonly LicenceGroup[]>(() => {
    const state = this.state();
    if (state === 'loading' || state.kind !== 'loaded') return [];
    const query = this.query().trim().toLowerCase();
    const matching = state.components.filter(
      (component) =>
        !query ||
        component.name.toLowerCase().includes(query) ||
        component.license.toLowerCase().includes(query),
    );
    return GROUPS.map(([group, heading]) => ({
      heading,
      components: matching.filter((component) => component.group === group),
    })).filter((group) => group.components.length > 0);
  });

  constructor() {
    void this.load();
    void this.licences
      .trinityLicence()
      .then((text) => this.trinityLicence.set(text));
  }

  protected async load(): Promise<void> {
    this.state.set('loading');
    this.state.set(await this.licences.load());
  }

  protected keyOf(component: ThirdPartyComponent): string {
    return `${component.group}/${component.name}@${component.version ?? ''}`;
  }

  protected toggle(component: ThirdPartyComponent): void {
    const key = this.keyOf(component);
    this.open.update((current) => (current === key ? null : key));
  }

  private describeBuild(): string {
    const { version, commit, builtAt } = this.build;
    const built = builtAt ? new Date(builtAt) : null;
    const date =
      built && !Number.isNaN(built.getTime())
        ? `, built ${built.toLocaleDateString(undefined, { dateStyle: 'medium' })}`
        : '';
    return `Version ${version} (${commit})${date}`;
  }
}
