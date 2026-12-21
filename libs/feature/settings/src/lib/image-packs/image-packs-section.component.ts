import { TrnCardImports } from '@trinity/components/navigation-layout';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  FormField,
  FormRoot,
  form,
  submit,
  validate,
} from '@angular/forms/signals';
import { ActivatedRoute } from '@angular/router';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { commonTranslator } from '@trinity/runtime/i18n';
import { TrnInput } from '@trinity/components/controls';
import { TrnCheckboxComponent } from '@trinity/components/controls';
import { TrnLabel } from '@trinity/components/controls';
import {
  ImagePackManagementError,
  ImagePackManagementService,
  type ImagePackDiscovery,
  type ManagedImagePack,
  type ImagePackUsage,
  validateImagePackSource,
} from '@trinity/data-access/media';
import { TrnButton } from '@trinity/components/controls';
import {
  catchError,
  filter,
  finalize,
  firstValueFrom,
  map,
  of,
  switchMap,
  tap,
} from 'rxjs';
import {
  TrnAlertService,
  TrnSettingsGroupComponent,
} from '@trinity/components/overlay';
import { shownError } from '@trinity/util/ui';
import { EmptyStateComponent } from '@trinity/components/generic-content';
import {
  settingsTranslator,
  type SettingsTranslate,
} from '../shared/settings-translator';
import { PersonalPackComponent } from './personal-pack/personal-pack.component';

interface SourceFormModel {
  source: string;
}

@Component({
  selector: 'trn-image-packs-section',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('settings')],
  imports: [
    TranslocoDirective,
    EmptyStateComponent,
    TrnCardImports,
    TrnSettingsGroupComponent,
    FormField,
    FormRoot,
    TrnButton,
    TrnCheckboxComponent,
    TrnInput,
    TrnLabel,
    PersonalPackComponent,
  ],
  templateUrl: './image-packs-section.component.html',
  styleUrl: './image-packs-section.component.scss',
})
export class ImagePacksSectionComponent {
  private readonly management = inject(ImagePackManagementService);
  private readonly alert = inject(TrnAlertService);
  private readonly route = inject(ActivatedRoute);
  private readonly destroyRef = inject(DestroyRef);
  private readonly translate = settingsTranslator();
  private readonly common = commonTranslator();
  private readonly sourceModel = signal<SourceFormModel>({ source: '' });
  private readonly resultsHeading =
    viewChild<ElementRef<HTMLElement>>('resultsHeading');
  private readonly installedHeading =
    viewChild<ElementRef<HTMLElement>>('installedHeading');
  private readonly sourceInput =
    viewChild<ElementRef<HTMLInputElement>>('sourceInput');
  private sourceSeeded = false;

  /** Initial room/account source supplied by the modal presenter. */
  readonly initialSource = input<string>();
  readonly shownError = shownError;
  readonly installed = this.management.installed;
  readonly discovery = signal<ImagePackDiscovery | null>(null);
  readonly finding = signal(false);
  readonly busyId = signal<string | null>(null);
  readonly error = signal<string | null>(null);
  readonly notice = signal<string | null>(null);
  readonly installedIds = computed(
    () => new Set(this.installed().map((pack) => pack.id)),
  );

  readonly sourceForm = form(this.sourceModel, (path) => {
    validate(path.source, ({ value }) => {
      try {
        validateImagePackSource(value());
        return undefined;
      } catch {
        return {
          kind: 'invalid-source',
          message: this.translate()(
            'settings.imagePacks.install.invalidSource',
          ),
        };
      }
    });
  });

  constructor() {
    this.management.connect();
    this.destroyRef.onDestroy(() => this.management.disconnect());
    effect(() => {
      if (this.sourceSeeded) return;
      const source =
        this.initialSource() ??
        this.route.snapshot.queryParamMap.get('roomId') ??
        undefined;
      if (!source) return;
      this.sourceSeeded = true;
      this.sourceForm.source().value.set(source);
    });
  }

  find(): void {
    if (this.finding() || this.busyId() !== null) return;
    this.error.set(null);
    this.notice.set(null);
    void submit(this.sourceForm, {
      action: (field) => {
        this.discovery.set(null);
        this.finding.set(true);
        return firstValueFrom(
          this.management.discover(field().value().source).pipe(
            tap((result) => {
              this.discovery.set(result);
              queueMicrotask(() =>
                this.resultsHeading()?.nativeElement.focus(),
              );
            }),
            map(() => undefined),
            catchError((error: unknown) => {
              this.discovery.set(null);
              this.error.set(
                managementErrorText(error, 'discover', this.translate()),
              );
              queueMicrotask(() => this.sourceInput()?.nativeElement.focus());
              return of(undefined);
            }),
            finalize(() => this.finding.set(false)),
          ),
        );
      },
      // Signal Forms owns the Promise callback. The action itself remains an RxJS command
      // and crosses into that callback only through firstValueFrom.
    });
  }

  install(pack: ManagedImagePack, trigger?: HTMLElement): void {
    if (this.busyId() !== null) return;
    this.error.set(null);
    this.notice.set(null);
    this.busyId.set(pack.id);
    this.management
      .install(pack)
      .pipe(
        finalize(() => this.busyId.set(null)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: () => {
          this.notice.set(
            this.translate()('settings.imagePacks.nowAvailable', {
              name: this.packName(pack),
            }),
          );
          queueMicrotask(() => this.installedHeading()?.nativeElement.focus());
        },
        error: (error: unknown) => {
          this.error.set(
            managementErrorText(error, 'install', this.translate()),
          );
          queueMicrotask(() => trigger?.focus());
        },
      });
  }

  remove(pack: ManagedImagePack, trigger?: HTMLElement): void {
    if (this.busyId() !== null) return;
    this.error.set(null);
    this.notice.set(null);
    this.alert
      .confirm$({
        header: this.translate()('settings.imagePacks.confirmRemove.header', {
          name: this.packName(pack),
        }),
        message: this.translate()('settings.imagePacks.confirmRemove.message'),
        confirmText: this.translate()(
          'settings.imagePacks.confirmRemove.confirm',
        ),
        cancelText: this.translate()(
          'settings.imagePacks.confirmRemove.cancel',
        ),
        variant: 'danger',
      })
      .pipe(
        filter(Boolean),
        tap(() => this.busyId.set(pack.id)),
        switchMap(() => this.management.uninstall(pack)),
        finalize(() => this.busyId.set(null)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: () => {
          this.notice.set(
            this.translate()('settings.imagePacks.removed', {
              name: this.packName(pack),
            }),
          );
          queueMicrotask(() => this.installedHeading()?.nativeElement.focus());
        },
        error: (error: unknown) => {
          this.error.set(
            managementErrorText(error, 'remove', this.translate()),
          );
          queueMicrotask(() => trigger?.focus());
        },
      });
  }

  setUsage(
    pack: ManagedImagePack,
    usage: ImagePackUsage,
    enabled: boolean,
  ): void {
    if (this.busyId() !== null) return;
    this.error.set(null);
    this.notice.set(null);
    this.busyId.set(pack.id);
    const next = pack.enabledUsage.filter((item) => item !== usage);
    if (enabled) next.push(usage);
    const canonical = (['emoticon', 'sticker'] as const).filter((item) =>
      next.includes(item),
    );
    this.management
      .setEnabledUsage(pack, canonical)
      .pipe(
        finalize(() => this.busyId.set(null)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: () =>
          this.notice.set(
            this.translate()('settings.imagePacks.usageUpdated', {
              name: this.packName(pack),
            }),
          ),
        error: (error: unknown) =>
          this.error.set(managementErrorText(error, 'usage', this.translate())),
      });
  }

  packName(pack: ManagedImagePack): string {
    if (pack.name !== null) return pack.name;
    switch (pack.status) {
      case 'missing':
        return this.translate()('settings.imagePacks.deletedName');
      case 'unavailable':
        return this.translate()('settings.imagePacks.unavailableName');
      default:
        return this.common('imagePack.unnamed');
    }
  }

  statusText(pack: ManagedImagePack): string {
    const text = this.translate();
    switch (pack.status) {
      case 'available':
        return text('settings.imagePacks.status.available', {
          count: pack.imageCount,
        });
      case 'empty':
        return text('settings.imagePacks.status.empty');
      case 'unavailable':
        return text('settings.imagePacks.status.unavailable');
      case 'missing':
        return text('settings.imagePacks.status.missing');
      case 'malformed':
        return text('settings.imagePacks.status.malformed');
    }
  }

  stateKeyText(stateKey: string): string {
    const printable = stateKey.replace(/[\u0000-\u001f\u007f]/g, '�');
    if (printable.length === 0) {
      return this.translate()('settings.imagePacks.emptyStateKey');
    }
    return printable.length > 256 ? `${printable.slice(0, 255)}…` : printable;
  }
}

function managementErrorText(
  error: unknown,
  action: 'discover' | 'install' | 'remove' | 'usage',
  text: SettingsTranslate,
): string {
  if (error instanceof ImagePackManagementError) {
    switch (error.code) {
      case 'invalid-source':
        return text('settings.imagePacks.error.invalidSource');
      case 'not-signed-in':
        return text('settings.imagePacks.error.notSignedIn');
      case 'no-packs':
        return text('settings.imagePacks.error.noPacks');
      case 'write-conflict':
        return text('settings.imagePacks.error.writeConflict');
    }
  }
  if (action === 'discover') {
    return text('settings.imagePacks.error.discover');
  }
  if (action === 'install') return text('settings.imagePacks.error.install');
  if (action === 'usage') return text('settings.imagePacks.error.usage');
  return text('settings.imagePacks.error.remove');
}
