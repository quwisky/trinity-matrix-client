import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  OnDestroy,
  AfterViewInit,
  computed,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { TrnIconComponent } from '@trinity/components/foundations';
import { BannerComponent } from '@trinity/components/generic-content';
import {
  TrnDialogRef,
  TrnDialogShellComponent,
} from '@trinity/components/overlay';
import {
  WidgetBridgeService,
  type RoomWidget,
  type WidgetBridgeSession,
  type WidgetEmbed,
} from '@trinity/data-access/widgets';
import { isInstalledNativePlatform } from '@trinity/platform-native';
import { injectRoomsTranslate } from '../../shared/rooms-translator';

@Component({
  selector: 'trn-room-widget-frame',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [BannerComponent, TrnDialogShellComponent, TrnIconComponent],
  templateUrl: './room-widget-frame.component.html',
  styleUrl: './room-widget-frame.component.scss',
})
export class RoomWidgetFrameComponent implements AfterViewInit, OnDestroy {
  readonly roomId = input.required<string>();
  readonly widget = input.required<RoomWidget>();
  readonly embed = input.required<WidgetEmbed>();

  private readonly bridge = inject(WidgetBridgeService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly dialogRef = inject<TrnDialogRef<void>>(TrnDialogRef);
  private readonly frame =
    viewChild.required<ElementRef<HTMLIFrameElement>>('widgetFrame');
  private readonly session = signal<WidgetBridgeSession | null>(null);
  private readonly startupFailed = signal(false);
  private readonly translate = injectRoomsTranslate();

  // Translated here, not through `*transloco`: the iframe must exist by ngAfterViewInit.
  protected readonly closeText = this.translate('roomSettings.widgets.close');
  protected readonly notice = computed(() =>
    this.translate('roomSettings.widgets.frameNotice', {
      origin: this.embed().origin,
    }),
  );
  protected readonly frameTitle = computed(() =>
    this.translate('roomSettings.widgets.frameTitle', {
      name: this.widget().name,
    }),
  );

  readonly state = computed(() =>
    this.startupFailed()
      ? 'startup-failed'
      : (this.session()?.state() ?? 'frame-loading'),
  );

  readonly statusText = computed(() => {
    switch (this.state()) {
      case 'startup-failed':
        return this.translate('roomSettings.widgets.startupFailed');
      case 'ready':
        return this.translate('roomSettings.widgets.ready');
      case 'failed':
        return this.translate('roomSettings.widgets.apiFailed');
      case 'negotiating':
        return this.translate('roomSettings.widgets.negotiating');
      default:
        return this.translate('roomSettings.widgets.loading');
    }
  });

  ngAfterViewInit(): void {
    const iframe = this.frame().nativeElement;
    const embed = this.embed();
    // The installed mobile apps open widgets in the browser, so no page loads here.
    if (!embed.url || isInstalledNativePlatform()) {
      this.startupFailed.set(true);
      return;
    }
    const url = embed.url;
    // The bridge loads the Widget API on first use; the page loads only once it listens.
    this.bridge
      .start(this.widget(), embed, this.roomId(), iframe)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (session) => {
          this.session.set(session);
          iframe.setAttribute('src', url);
        },
        error: () => this.startupFailed.set(true),
      });
  }

  ngOnDestroy(): void {
    this.session()?.stop();
  }

  close(): void {
    this.session()?.stop();
    this.dialogRef.close();
  }
}
