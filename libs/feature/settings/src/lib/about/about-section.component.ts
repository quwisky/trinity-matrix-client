import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { TrnButton, TrnInput } from '@trinity/components/controls';
import { TrnIconComponent } from '@trinity/components/foundations';
import { TrnSettingsGroupComponent } from '@trinity/components/overlay';
import { BUILD_INFO, ExternalBrowserService } from '@trinity/platform-native';
import {
  ThirdPartyLicencesService,
  type ThirdPartyComponent,
  type ThirdPartyGroup,
  type ThirdPartyLicences,
} from './third-party-licences';
import { pageOpenFailure } from '../shared/page-open-failure';
import { settingsTranslator } from '../shared/settings-translator';
import { AutoUpdateRowComponent } from './auto-update-row.component';

/** Groups in page order, with the key of the heading each one shows. */
const GROUPS: readonly (readonly [ThirdPartyGroup, string])[] = [
  ['app', 'settings.about.thirdParty.group.app'],
  ['crypto', 'settings.about.thirdParty.group.crypto'],
  ['android', 'settings.about.thirdParty.group.android'],
  ['ios', 'settings.about.thirdParty.group.ios'],
  ['desktop', 'settings.about.thirdParty.group.desktop'],
];

interface LicenceGroup {
  readonly id: ThirdPartyGroup;
  readonly heading: string;
  readonly open: boolean;
  readonly components: readonly ThirdPartyComponent[];
}

/** About: the running build, Trinity's licence, and the licences of what it ships. */
@Component({
  selector: 'trn-about-section',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './about-section.component.html',
  imports: [
    TranslocoDirective,
    AutoUpdateRowComponent,
    TrnSettingsGroupComponent,
    TrnButton,
    TrnInput,
    TrnIconComponent,
  ],
  providers: [ThirdPartyLicencesService, provideTranslocoScope('settings')],
})
export class AboutSectionComponent {
  private readonly licences = inject(ThirdPartyLicencesService);
  private readonly sayPageNotOpened = pageOpenFailure();
  private readonly build = inject(BUILD_INFO);
  private readonly externalBrowser = inject(ExternalBrowserService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly translate = settingsTranslator();
  /** Whichever of the search field, retry button or "not included" line a load leaves. */
  private readonly afterRetry = viewChild('afterRetry', {
    read: ElementRef<HTMLElement>,
  });
  /** A live region announces a change of its text, not text it is inserted with. */
  private readonly rendered = signal(false);

  protected readonly versionLine = computed(() => this.describeBuild());
  protected readonly trinityLicence = signal<string | null>(null);
  protected readonly trinityLicenceOpen = signal(false);
  protected readonly state = signal<ThirdPartyLicences | 'loading'>('loading');
  protected readonly query = signal('');
  /** The open row's key; one licence text is shown at a time. */
  protected readonly open = signal<string | null>(null);
  /** Groups start closed: several hundred rows at once are slow to render on a phone. */
  private readonly openGroups = signal<ReadonlySet<ThirdPartyGroup>>(new Set());

  /** One letter matches most of the list, which is slow to render on a phone. */
  protected readonly term = computed(() => {
    const query = this.query().trim().toLowerCase();
    return query.length < 2 ? '' : query;
  });

  protected readonly groups = computed<readonly LicenceGroup[]>(() => {
    const state = this.state();
    if (state === 'loading' || state.kind !== 'loaded') return [];
    const query = this.term();
    const matching = state.components.filter(
      (component) =>
        !query ||
        component.name.toLowerCase().includes(query) ||
        component.license.toLowerCase().includes(query),
    );
    const openGroups = this.openGroups();
    const text = this.translate();
    return GROUPS.map(([group, headingKey]) => ({
      id: group,
      heading: text(headingKey),
      // A search shows what it finds.
      open: query !== '' || openGroups.has(group),
      components: matching.filter((component) => component.group === group),
    })).filter((group) => group.components.length > 0);
  });

  protected readonly status = computed(() => {
    if (this.state() === 'loading')
      return this.rendered()
        ? this.translate()('settings.about.thirdParty.loading')
        : '';
    if (!this.term()) return '';
    const found = this.groups().reduce(
      (count, group) => count + group.components.length,
      0,
    );
    return this.translate()('settings.about.thirdParty.found', {
      count: found,
    });
  });

  constructor() {
    void this.load();
    afterNextRender(() => this.rendered.set(true));
  }

  protected async retry(): Promise<void> {
    await this.load();
    if (this.destroyRef.destroyed) return;
    // The retry button went with the failure; without this, focus falls to the page body.
    afterNextRender(() => this.afterRetry()?.nativeElement.focus(), {
      injector: this.injector,
    });
  }

  /**
   * Escape on an expanded control collapses it and goes no further: the Settings page skips
   * such a control, and the Settings dialog closes on any Escape that reaches the body.
   */
  protected collapse(event: Event): void {
    const button = event.currentTarget as HTMLElement;
    if (button.getAttribute('aria-expanded') !== 'true') return;
    event.preventDefault();
    event.stopPropagation();
    button.click();
  }

  protected search(event: Event): void {
    this.query.set((event.target as HTMLInputElement).value);
  }

  protected keyOf(component: ThirdPartyComponent): string {
    return `${component.group}/${component.name}@${component.version ?? ''}`;
  }

  protected toggleGroup(group: ThirdPartyGroup): void {
    // A search holds every group open; a toggle would only show once it is cleared.
    if (this.term()) return;
    this.openGroups.update((current) => {
      const next = new Set(current);
      if (!next.delete(group)) next.add(group);
      return next;
    });
  }

  protected toggle(component: ThirdPartyComponent): void {
    const key = this.keyOf(component);
    this.open.update((current) => (current === key ? null : key));
  }

  /** Through the host's browser: a plain link would navigate the app's own web view. */
  protected openSource(event: Event, url: string): void {
    event.preventDefault();
    this.externalBrowser
      .open(url)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((opened) => {
        if (!opened) this.sayPageNotOpened();
      });
  }

  private async load(): Promise<void> {
    this.state.set('loading');
    if (this.trinityLicence() === null) {
      void this.licences
        .trinityLicence()
        .then((text) => this.trinityLicence.set(text));
    }
    this.state.set(await this.licences.load());
  }

  private describeBuild(): string {
    const { version, commit, builtAt } = this.build;
    const built = builtAt ? new Date(builtAt) : null;
    return built && !Number.isNaN(built.getTime())
      ? this.translate()('settings.about.versionBuilt', {
          version,
          commit,
          date: built.toLocaleDateString(undefined, { dateStyle: 'medium' }),
        })
      : this.translate()('settings.about.version', { version, commit });
  }
}
