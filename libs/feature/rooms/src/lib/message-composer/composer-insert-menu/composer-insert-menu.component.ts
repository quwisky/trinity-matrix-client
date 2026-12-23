import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { provideTranslocoScope } from '@jsverse/transloco';
import { roomsTranslator } from '../../shared/rooms-translator';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { TrnIconButton } from '@trinity/components/controls';
import {
  TrnSurfaceService,
  TrnDropdownMenu,
  TrnDropdownMenuItem,
  TrnDropdownMenuTrigger,
  type ActionSheetButton,
  type TrnActionSheetRef,
} from '@trinity/components/overlay';
import { TrnSpinnerComponent } from '@trinity/components/generic-content';
import { TrnTooltip } from '@trinity/components/generic-content';
import {
  TrnIconComponent,
  type TrnIconName,
} from '@trinity/components/foundations';
import { isMobileOs, type CaptureMode } from '@trinity/platform-native';

interface ComposerInsertAction {
  readonly text: string;
  readonly icon: TrnIconName;
  readonly testId: string;
  readonly disabled: boolean;
  /** The launched surface deliberately owns focus after the sheet closes. */
  readonly transfersFocus: boolean;
  /** Starts a card on a phone sheet: attach and capture, the composed kinds, then Format. */
  readonly cardBefore?: boolean;
  /** Opens a sheet of its own. */
  readonly submenu?: boolean;
  readonly run: () => void;
}

interface OwnedSheet {
  readonly ref: TrnActionSheetRef;
  restoreOnDismiss: boolean;
}

/**
 * The composer's `+`: every way something other than typed text gets into a message.
 *
 * A dropdown tray when there is more than one action to offer, a plain attach button when
 * there is not (see {@link hasMenu}). Presentational; the workflows live in
 * `ComposerAttachmentsService`. The host is `display: contents` so the button stays a direct
 * grid item of `.composer__field`.
 */
@Component({
  selector: 'trn-composer-insert-menu',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('composer')],
  imports: [
    TrnIconButton,
    TrnIconComponent,
    TrnDropdownMenu,
    TrnDropdownMenuItem,
    TrnDropdownMenuTrigger,
    TrnSpinnerComponent,
    TrnTooltip,
  ],
  templateUrl: './composer-insert-menu.component.html',
  styleUrl: './composer-insert-menu.component.scss',
})
export class ComposerInsertMenuComponent {
  private readonly actionSheet = inject(TrnSurfaceService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly mobileTrigger =
    viewChild<ElementRef<HTMLButtonElement>>('mobileTrigger');
  private readonly plainTrigger =
    viewChild<ElementRef<HTMLButtonElement>>('plainTrigger');

  /** iOS/Android interaction model, including mobile web/PWAs; Electron is excluded. */
  protected readonly mobileInteraction = isMobileOs();
  protected readonly mobileSheetOpen = signal(false);
  private ownedSheet: OwnedSheet | null = null;

  /** Whether the `+` opens a tray rather than acting as a plain attach button. */
  readonly hasMenu = input(false);
  /** Room/thread identity; changing it invalidates an open sheet's action snapshot. */
  readonly contextKey = input<string | null>(null);
  /** Edit mode disables the whole tray — an edit can't become an attachment. */
  readonly editing = input(false);
  /**
   * A media send is in flight. Gates the item that dispatches IMMEDIATELY — a voice clip
   * goes straight out and would collide with it. Attaching is deliberately not gated:
   * a send takes the whole staged batch, so a file added during one waits for the next press.
   */
  readonly uploading = input(false);
  /** Whether the room-scoped rich actions (poll, location, voice) are offered. */
  readonly richActions = input(false);
  /** Whether this device can record voice (mic + MediaRecorder present). */
  readonly voiceSupported = input(false);
  /** Whether a voice message is already being recorded. */
  readonly recording = input(false);
  /** Whether a location is being resolved and sent. */
  readonly locationSharing = input(false);
  /** The Conversation cannot take a send yet; entries that send to the Room are disabled. */
  readonly sendBlocked = input(false);
  /** How this host takes photos and videos; `'none'` withholds both actions. */
  readonly captureMode = input<CaptureMode>('none');
  /** On a phone Format lives in this sheet instead of beside the field. */
  readonly formatInSheet = input(false);
  /** Whether formatting is unavailable right now (composing, sending, recording). */
  readonly formatDisabled = input(false);

  /** Whether the host has a native photo library picker, offered as its own entry. */
  readonly photoLibrary = input(false);

  /** Whether the homeserver can hold a message and send it later; withholds the entry if not. */
  readonly canSchedule = input(false);
  /** Nothing to schedule right now: no text yet, or a reply or attachment in progress. */
  readonly scheduleDisabled = input(false);

  readonly attachFile = output<void>();
  readonly attachPhotos = output<void>();
  readonly createPoll = output<void>();
  readonly shareLocation = output<void>();
  readonly recordVoice = output<void>();
  readonly takePhoto = output<void>();
  readonly recordVideo = output<void>();
  readonly format = output<void>();
  readonly sendLater = output<void>();

  private readonly translate = roomsTranslator('composer');
  /** Read here, not through `*transloco`, which would withhold the `+` from the field's grid. */
  protected readonly copy = computed(() => {
    const t = this.translate();
    return {
      label: t('composer.insert.label'),
      attach: t('composer.insert.attach'),
      attachFile: t('composer.insert.attachFile'),
      cancel: t('composer.insert.cancel'),
      spinnerLabel: t('composer.insert.spinnerLabel'),
    };
  });

  /** One action model feeds both the anchored desktop menu and mobile action sheet. */
  protected readonly insertActions = computed<readonly ComposerInsertAction[]>(
    () => {
      const t = this.translate();
      const actions: ComposerInsertAction[] = [
        {
          text: t('composer.insert.attachFile'),
          icon: 'paperclip',
          testId: 'insert-attach',
          disabled: false,
          transfersFocus: false,
          run: () => this.attachFile.emit(),
        },
      ];
      if (this.photoLibrary()) {
        actions.push({
          text: t('composer.insert.photos'),
          icon: 'image',
          testId: 'insert-photos',
          disabled: false,
          transfersFocus: false,
          run: () => this.attachPhotos.emit(),
        });
      }
      // Capture only stages, like attaching, so an upload in flight or a blocked send does
      // not gate it.
      if (this.captureMode() !== 'none') {
        actions.push(
          {
            text: t('composer.insert.takePhoto'),
            icon: 'camera',
            testId: 'insert-take-photo',
            disabled: false,
            transfersFocus: false,
            run: () => this.takePhoto.emit(),
          },
          {
            text: t('composer.insert.recordVideo'),
            icon: 'video',
            testId: 'insert-record-video',
            disabled: false,
            transfersFocus: false,
            run: () => this.recordVideo.emit(),
          },
        );
      }
      if (this.richActions()) {
        actions.push(
          {
            text: t('composer.insert.poll'),
            icon: 'vote',
            testId: 'insert-poll',
            cardBefore: true,
            disabled: this.sendBlocked(),
            transfersFocus: true,
            run: () => this.createPoll.emit(),
          },
          {
            text: t('composer.insert.location'),
            icon: 'map-pin',
            testId: 'insert-location',
            disabled: this.sendBlocked() || this.locationSharing(),
            transfersFocus: false,
            run: () => this.shareLocation.emit(),
          },
        );
        if (this.voiceSupported() && !this.recording()) {
          actions.push({
            text: t('composer.insert.voice'),
            icon: 'mic',
            testId: 'insert-voice',
            disabled: this.sendBlocked() || this.uploading(),
            transfersFocus: false,
            run: () => this.recordVoice.emit(),
          });
        }
      }
      if (this.canSchedule()) {
        actions.push({
          text: t('composer.insert.sendLater'),
          icon: 'clock',
          testId: 'insert-send-later',
          cardBefore: true,
          disabled: this.sendBlocked() || this.scheduleDisabled(),
          transfersFocus: true,
          run: () => this.sendLater.emit(),
        });
      }
      if (this.formatInSheet()) {
        actions.push({
          text: t('composer.insert.format'),
          icon: 'case-sensitive',
          testId: 'insert-format',
          cardBefore: true,
          submenu: true,
          disabled: this.formatDisabled(),
          transfersFocus: true,
          run: () => this.format.emit(),
        });
      }
      return actions;
    },
  );

  constructor() {
    // A sheet is a snapshot. The composer survives room changes and async capability
    // changes, so never leave stale actions standing over a new context.
    effect(() => {
      this.contextKey();
      this.hasMenu();
      this.editing();
      this.uploading();
      this.richActions();
      this.voiceSupported();
      this.recording();
      this.locationSharing();
      this.captureMode();
      this.photoLibrary();
      this.canSchedule();
      // A capability/context update can remove the focused row. Give focus back to the
      // replacement trigger instead of letting CDK drop it on the document body. The
      // destroy path remains non-restoring because its composer is leaving too.
      untracked(() => this.closeMobileSheet(true));
    });
    this.destroyRef.onDestroy(() => this.closeMobileSheet(false));
  }

  protected openMobileSheet(): void {
    if (this.editing()) return;
    this.closeMobileSheet(false);

    let invocation: OwnedSheet | null = null;
    const buttons: ActionSheetButton[] = this.insertActions().map((action) => ({
      text: action.text,
      icon: action.icon,
      testId: action.testId,
      disabled: action.disabled,
      cardBefore: action.cardBefore,
      submenu: action.submenu,
      handler: () => {
        const current = invocation;
        if (!current) return;
        current.restoreOnDismiss = !action.transfersFocus;
        if (this.ownedSheet === current) {
          this.ownedSheet = null;
          this.mobileSheetOpen.set(false);
        }
        action.run();
      },
    }));
    buttons.push({ text: this.copy().cancel, role: 'cancel' });
    const ref = this.actionSheet.openActions(
      { header: this.copy().label, buttons },
      {
        ariaLabel: this.copy().label,
        // Selection can open the poll dialog. CDK restoring the `+`
        // afterward would steal focus from it, so this invocation owns restoration and
        // applies it only to dismissals and actions that do not launch a focus owner.
        restoreFocus: false,
      },
    );
    const owned: OwnedSheet = {
      ref,
      restoreOnDismiss: true,
    };
    invocation = owned;
    this.ownedSheet = owned;
    this.mobileSheetOpen.set(true);

    ref.closed.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => {
      if (this.ownedSheet === owned) {
        this.ownedSheet = null;
        this.mobileSheetOpen.set(false);
      }
      // `TrnActionListComponent` closes before it runs the handler. Defer this check
      // one microtask so the chosen action can publish its focus-transfer contract.
      queueMicrotask(() => {
        if (owned.restoreOnDismiss) {
          this.focusViableTrigger();
        }
      });
    });
  }

  private closeMobileSheet(restoreOnDismiss: boolean): void {
    const invocation = this.ownedSheet;
    if (!invocation) return;
    invocation.restoreOnDismiss = restoreOnDismiss;
    invocation.ref.close();
  }

  private focusViableTrigger(): void {
    const trigger =
      this.mobileTrigger()?.nativeElement ?? this.plainTrigger()?.nativeElement;
    if (trigger?.isConnected && !trigger.disabled) {
      trigger.focus();
    }
  }
}
