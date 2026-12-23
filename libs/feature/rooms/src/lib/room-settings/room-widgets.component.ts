import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  OnInit,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { filter, switchMap, tap } from 'rxjs';
import {
  TrnAlertService,
  TrnDialogRef,
  TrnSurfaceService,
  TrnSettingsGroupComponent,
  TrnToastService,
} from '@trinity/components/overlay';
import {
  WidgetManagementError,
  WidgetManagementService,
  WidgetsService,
  isCallWidgetType,
  resolveJitsiJoin,
  resolveWidgetEmbed,
  type JitsiJoin,
  type RoomWidget,
  type RoomWidgetTarget,
  type WidgetEmbed,
  type WidgetLaunch,
} from '@trinity/data-access/widgets';
import { TrnButton } from '@trinity/components/controls';
import {
  ExternalBrowserService,
  isInstalledNativePlatform,
} from '@trinity/platform-native';
import { RoomWidgetFrameComponent } from './room-widget-frame/room-widget-frame.component';
import { RoomWidgetCreateComponent } from './room-widget-create/room-widget-create.component';
import { EmptyStateComponent } from '@trinity/components/generic-content';
import {
  injectRoomsTranslate,
  roomsTranslator,
  type RoomsTranslate,
} from '../shared/rooms-translator';

interface WidgetEntry {
  readonly widget: RoomWidget;
  readonly launch: WidgetLaunch;
  readonly embed: WidgetEmbed;
  /** Set for a Jitsi widget whose conference Trinity can name; such a widget is never embedded. */
  readonly jitsi: JitsiJoin | null;
}

/** Room-widget discovery, safe launch surfaces, and power-gated management. */
@Component({
  selector: 'trn-room-widgets',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('roomSettings')],
  imports: [
    TranslocoDirective,
    EmptyStateComponent,
    TrnButton,
    TrnSettingsGroupComponent,
    RoomWidgetCreateComponent,
  ],
  templateUrl: './room-widgets.component.html',
  styleUrl: './room-widgets.component.scss',
})
export class RoomWidgetsComponent implements OnInit {
  private readonly widgetsService = inject(WidgetsService);
  private readonly management = inject(WidgetManagementService);
  private readonly externalBrowser = inject(ExternalBrowserService);
  private readonly toast = inject(TrnToastService);
  private readonly alert = inject(TrnAlertService);
  private readonly dialog = inject(TrnSurfaceService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly translate = injectRoomsTranslate();
  private readonly liveTranslate = roomsTranslator('roomSettings');
  private connectedTarget: RoomWidgetTarget | null = null;
  private activeWidgetFrame: TrnDialogRef<void> | null = null;
  private readonly createWidget = viewChild(RoomWidgetCreateComponent);
  private readonly focusAfterRemoval = new Set<string>();
  private readonly removalRevisions = new Map<string, string>();

  readonly target = input.required<RoomWidgetTarget>();
  readonly available = input(true);
  /** The installed mobile apps open widgets in the browser instead of a frame. */
  readonly embedAvailable = !isInstalledNativePlatform();
  private readonly confirmingRemoval = signal<ReadonlySet<string>>(new Set());
  readonly removing = signal<ReadonlySet<string>>(new Set());

  readonly canManage = computed(
    () => this.available() && this.widgetsService.canManageFor(this.target())(),
  );

  /** Widgets plus their current, disclosure-audited external destinations. */
  readonly widgets = linkedSignal({
    source: () => ({
      available: this.available(),
      target: this.target(),
      widgets: this.widgetsService.widgetsFor(this.target())(),
      unnamed: this.liveTranslate()('roomSettings.widgets.unnamed'),
    }),
    computation: (source, previous): readonly WidgetEntry[] => {
      if (!source.available) {
        const sameTarget =
          previous?.source.target.accountId === source.target.accountId &&
          previous.source.target.roomId === source.target.roomId;
        return sameTarget ? previous.value : [];
      }
      return source.widgets.map((declared) => {
        const widget = {
          ...declared,
          name: declared.name || source.unnamed,
        };
        const launch = this.widgetsService.launchFor(source.target, widget);
        return {
          widget,
          launch,
          embed: resolveWidgetEmbed(widget, launch, currentOrigin()),
          jitsi: resolveJitsiJoin(widget),
        };
      });
    },
  });

  constructor() {
    // The settings panel owns this demand-driven projection, so sessions that never open
    // room settings pay nothing for widget state they do not inspect.
    this.destroyRef.onDestroy(() => {
      this.activeWidgetFrame?.close();
      this.activeWidgetFrame = null;
      if (this.connectedTarget) {
        this.widgetsService.disconnect(this.connectedTarget);
      }
    });
    effect(() => {
      const visible = new Map(
        this.widgets().map((entry) => [entry.widget.id, entry] as const),
      );
      for (const id of [...this.focusAfterRemoval]) {
        this.reconcileRemoval(id, visible);
      }
    });
  }

  ngOnInit(): void {
    this.connectedTarget = this.target();
    this.widgetsService.connect(this.connectedTarget);
  }

  /** Keep link affordances while routing an intentional tap through platform browser UI. */
  openWidget(event: Event, url: string): void {
    event.preventDefault();
    this.externalBrowser
      .open(url)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((opened) => {
        if (!opened) {
          this.toast.show(
            this.translate('roomSettings.widgets.browserFailed'),
            {
              duration: 4000,
              variant: 'danger',
            },
          );
        }
      });
  }

  /** Revalidate immediately before creating the only live third-party frame. */
  embedWidget(widget: RoomWidget): void {
    const launch = this.widgetsService.launchFor(this.target(), widget);
    const embed = resolveWidgetEmbed(widget, launch, currentOrigin());
    if (!embed.url) {
      this.toast.show(this.translate('roomSettings.widgets.embedUnsafe'), {
        duration: 4000,
        variant: 'danger',
      });
      return;
    }
    this.activeWidgetFrame?.close();
    const frameRef = this.dialog.open<void, RoomWidgetFrameComponent>(
      RoomWidgetFrameComponent,
      {
        kind: 'fullscreen',
        inputs: {
          roomId: this.target().roomId,
          widget,
          embed,
        },
      },
    );
    this.activeWidgetFrame = frameRef;
    frameRef.closed.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => {
      if (this.activeWidgetFrame === frameRef) {
        this.activeWidgetFrame = null;
      }
    });
  }

  canRemove(widget: RoomWidget): boolean {
    return (
      this.canManage() &&
      !!widget.sourceEventId &&
      !isCallWidgetType(widget.type)
    );
  }

  isRemoving(widgetId: string): boolean {
    return this.removing().has(widgetId);
  }

  /** Confirm the named cross-client impact, then tombstone only that projected revision. */
  removeWidget(widget: RoomWidget, origin: string | null): void {
    if (
      !this.canRemove(widget) ||
      this.isRemoving(widget.id) ||
      this.confirmingRemoval().has(widget.id)
    ) {
      return;
    }
    this.confirmingRemoval.update((pending) => new Set(pending).add(widget.id));
    this.alert
      .confirm$({
        cancelText: this.translate('roomSettings.widgets.cancel'),
        header: this.translate('roomSettings.widgets.remove'),
        message: origin
          ? this.translate('roomSettings.widgets.removeMessageOrigin', {
              name: widget.name,
              origin,
            })
          : this.translate('roomSettings.widgets.removeMessage', {
              name: widget.name,
            }),
        confirmText: this.translate('roomSettings.widgets.removeConfirm'),
        variant: 'danger',
      })
      .pipe(
        tap((confirmed) => {
          this.confirmingRemoval.update((pending) => {
            const next = new Set(pending);
            next.delete(widget.id);
            return next;
          });
          if (confirmed) {
            this.removing.update((pending) => new Set(pending).add(widget.id));
            this.removalRevisions.set(
              widget.id,
              widget.sourceEventId as string,
            );
          }
        }),
        filter(Boolean),
        switchMap(() => this.management.remove(this.target(), widget)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: () => {
          this.focusAfterRemoval.add(widget.id);
          this.reconcileRemoval(
            widget.id,
            new Map(
              untracked(this.widgets).map((entry) => [entry.widget.id, entry]),
            ),
          );
        },
        error: (error: unknown) => {
          this.clearRemoving(widget.id);
          this.toast.show(removalFailureText(error, this.translate), {
            duration: 4000,
            variant: 'danger',
          });
        },
      });
  }

  /** The card's note. On the installed apps nothing opens inside Trinity, so only the creator warning applies. */
  widgetWarning({ embed, jitsi }: WidgetEntry): string | null {
    // The Jitsi note under the card says what this widget offers instead.
    if (jitsi && embed.failure === 'call-widget') {
      return null;
    }
    if (this.embedAvailable) {
      return embed.url ? null : this.embedFailureText(embed);
    }
    return embed.failure === 'missing-creator'
      ? this.embedFailureText(embed)
      : null;
  }

  embedFailureText(embed: WidgetEmbed): string {
    switch (embed.failure) {
      case 'insecure':
        return this.translate('roomSettings.widgets.embedInsecure');
      case 'same-origin':
        return this.translate('roomSettings.widgets.embedSameOrigin');
      case 'missing-creator':
        return this.translate('roomSettings.widgets.missingCreator');
      case 'call-widget':
        return this.translate('roomSettings.widgets.callWidget');
      default:
        return this.translate('roomSettings.widgets.embedUnavailable');
    }
  }

  /**
   * The consent sentence as the text before and after the origin, so the template can keep the
   * origin bold: the reader has to see where the address ends, wherever a translation puts it.
   */
  opensAround(launch: WidgetLaunch): readonly string[] {
    const origin = '\u0000';
    const sentence =
      launch.disclosures.length > 0
        ? this.translate('roomSettings.widgets.opensSharing', {
            origin,
            shared: this.disclosureText(launch),
          })
        : this.translate('roomSettings.widgets.opens', { origin });
    const at = sentence.indexOf(origin);
    return at < 0
      ? [`${sentence} `, '']
      : [sentence.slice(0, at), sentence.slice(at + 1)];
  }

  disclosureText(launch: WidgetLaunch): string {
    return launch.disclosures.map((item) => item.label).join(', ');
  }

  hasCreationDraft(): boolean {
    return this.createWidget()?.dirty() ?? false;
  }

  discardCreationDraft(): void {
    this.createWidget()?.discard();
  }

  private clearRemoving(widgetId: string): void {
    this.focusAfterRemoval.delete(widgetId);
    this.removalRevisions.delete(widgetId);
    this.removing.update((pending) => {
      const next = new Set(pending);
      next.delete(widgetId);
      return next;
    });
  }

  private reconcileRemoval(
    widgetId: string,
    visible: ReadonlyMap<string, WidgetEntry>,
  ): void {
    const current = visible.get(widgetId);
    if (!current) {
      this.clearRemoving(widgetId);
      this.toast.show(this.translate('roomSettings.widgets.removed'), {
        duration: 3000,
        variant: 'success',
      });
      this.createWidget()?.focusName();
      return;
    }
    if (current.widget.sourceEventId !== this.removalRevisions.get(widgetId)) {
      this.clearRemoving(widgetId);
      this.toast.show(
        this.translate('roomSettings.widgets.replacedDuringRemoval'),
        { duration: 4000, variant: 'danger' },
      );
    }
  }
}

function currentOrigin(): string {
  return typeof location === 'undefined' ? '' : location.origin;
}

function removalFailureText(error: unknown, tr: RoomsTranslate): string {
  if (error instanceof WidgetManagementError) {
    switch (error.code) {
      case 'conflict':
        return tr('roomSettings.widgets.removeConflict');
      case 'forbidden':
        return tr('roomSettings.widgets.removeForbidden');
      case 'unsupported-type':
        return tr('roomSettings.widgets.removeCallWidget');
      default:
        break;
    }
  }
  return tr('roomSettings.widgets.removeFailed');
}
