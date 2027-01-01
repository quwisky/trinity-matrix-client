import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  Injector,
  input,
  linkedSignal,
  output,
  signal,
  type Signal,
  untracked,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { provideTranslocoScope } from '@jsverse/transloco';
import { catchError, map, of } from 'rxjs';
import { TrnButton, TrnIconButton } from '@trinity/components/controls';
import {
  BannerComponent,
  TrnSpinnerComponent,
  TrnTooltip,
} from '@trinity/components/generic-content';
import {
  DraftStoreService,
  FeatureFlagsService,
  KeyboardShortcutsService,
  isMobileOs,
  type CaptureKind,
  TrackFileChooserDirective,
} from '@trinity/platform-native';
import { type GifResult } from '@trinity/data-access/gif';
import type { ImagePack, ImagePackImage } from '@trinity/data-access/media';
import {
  SHORTCODE_JOINER,
  type Mention,
  parseSlashAction,
  isLeftAsTyped,
  slashArgumentIsLiteral,
  type SlashCommandContext,
  whenMarkdownReady,
} from '@trinity/util/matrix';
import { ComposerFormatMenuComponent } from './composer-format-menu/composer-format-menu.component';
import { ComposerAttachmentStripComponent } from './composer-attachment-strip/composer-attachment-strip.component';
import { ComposerInsertMenuComponent } from './composer-insert-menu/composer-insert-menu.component';
import { ComposerSuggestionsComponent } from './composer-suggestions/composer-suggestions.component';
import { StickerSuggestionsComponent } from './sticker-suggestions/sticker-suggestions.component';
import { stickerMatches } from './sticker-suggestions/sticker-matches';
import { ComposerBannerComponent } from './composer-banner/composer-banner.component';
import { ComposerVoiceBarComponent } from './composer-voice-bar/composer-voice-bar.component';
import { MatrixHtmlDirective } from '../message-presentation/matrix-html.directive';
import { ComposerAttachmentsService } from './composer-attachments.service';
import { SharedFilesInbox } from '../share-target/shared-files-inbox';
import {
  type BatchProgress,
  type MediaBatch,
} from '../shared/send-media-batch';
import { ComposerTextField } from './composer-text-field';
import { type KeepCaption, ComposerBatchSender } from './composer-batch-sender';
import { ComposerAutocompletes } from './composer-autocompletes';
import { ComposerDrafts, conversationOf } from './composer-drafts';
import { ComposerSlashActions } from './composer-slash-actions';
import { ComposerFormatting } from './composer-formatting';
import { type ComposerField } from './composer-field';
import {
  ComposerRichEditorComponent,
  type RichTextChange,
} from './rich-text/composer-rich-editor.component';
import { composerPreview } from './composer-preview';
import { roomsTranslator } from '../shared/rooms-translator';
import { TrnIconComponent } from '@trinity/components/foundations';
import {
  TrnAnchoredOverlayDirective,
  TrnSurfaceService,
  type TrnDialogRef,
  TrnToastService,
} from '@trinity/components/overlay';
import { TrnEmojiIndex } from '@trinity/components/controls';
import {
  type MentionMember,
  type PickedMentions,
} from './mention-autocomplete';
import { ExpressionPickerComponent } from '../expression-picker/expression-picker.component';
import {
  ExpressionSheetComponent,
  type ExpressionSheetBridge,
} from '../expression-picker/expression-sheet.component';
import {
  ComposerExpressionTabPreference,
  ConversationRuntime,
  EmojiSkinTonePreference,
  appendDraft,
  conversationDraftKey,
  mergeMentions,
  type EditSource,
} from '@trinity/data-access/timeline';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { WorkspaceApplicationSurfaceService } from '@trinity/application/workspace';
import { isImeKeydown } from '@trinity/util/ui';

/** A room member offered by the @-mention autocomplete; the shape of the `members` input. */
export type { MentionMember };

/** What the composer emits on submit: the message text plus any @-mentioned users. */
export interface ComposerSubmit {
  text: string;
  mentions: Mention[];
}

/** Instance counter behind {@link MessageComposerComponent.pickerId}. */
let nextPickerId = 0;

/**
 * Composer: Enter sends and Shift+Enter inserts a newline; on a phone or tablet Enter inserts a
 * newline and only the send button sends. It owns the textarea: its value, its caret, the draft
 * behind it and what a submit makes of them. The autocompletes and every non-text attachment
 * ({@link ComposerAttachmentsService}) live beside it.
 */
@Component({
  selector: 'trn-message-composer',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    TrackFileChooserDirective,
    BannerComponent,
    ComposerBannerComponent,
    ComposerVoiceBarComponent,
    MatrixHtmlDirective,
    TrnButton,
    TrnIconButton,
    TrnIconComponent,
    TrnTooltip,
    TrnSpinnerComponent,
    ExpressionPickerComponent,
    ComposerFormatMenuComponent,
    ComposerAttachmentStripComponent,
    ComposerInsertMenuComponent,
    ComposerSuggestionsComponent,
    StickerSuggestionsComponent,
    ComposerRichEditorComponent,
    TrnAnchoredOverlayDirective,
  ],
  // Per composer instance, not per app: the room and thread composers are alive at once and
  // each needs its own staged file, GIF grid and recording.
  providers: [ComposerAttachmentsService, provideTranslocoScope('composer')],
  // Escape is handled at the host, not on the textarea, because what it dismisses can be open
  // without the textarea holding focus (the expression panel's own trigger, for one). The panel
  // renders in the overlay container, outside this host, and asks to be dismissed through its
  // own output. Bound once: a second binding on the textarea would close two things per press.
  // An input method's own Escape never gets here: see `provideImeKeydownGuard`.
  host: { '(keydown.escape)': 'onEscape($event)' },
  templateUrl: './message-composer.component.html',
  styleUrl: './message-composer.component.scss',
})
export class MessageComposerComponent {
  private readonly applicationSurfaces = inject(
    WorkspaceApplicationSurfaceService,
  );
  private readonly destroyRef = inject(DestroyRef);
  private readonly expressionTab = inject(ComposerExpressionTabPreference);
  private readonly emojiSkinTone = inject(EmojiSkinTonePreference);
  /**
   * The expression panel's id. Unique per instance because the room's and the thread panel's
   * composers are routinely alive at once; a shared id would leave the trigger's
   * `aria-controls` resolving to whichever panel the document reached first.
   */
  protected readonly pickerId = `composer-expressions-${nextPickerId++}`;

  readonly roomName = input('');
  /** Idle placeholder override (e.g. the thread composer); defaults to "Message #room". */
  readonly placeholder = input('');
  readonly editing = input(false);
  readonly draft = input('');
  /** What the message being edited mentions, and whether it was left as typed. */
  readonly editSource = input<EditSource | null>(null);
  /**
   * Conversation-owned compose draft. Null keeps the legacy thread-local persistence path
   * until thread state moves behind its Conversation child.
   */
  readonly composeDraft = input<string | null>(null);
  /**
   * Read the draft from the focused Conversation here instead of through `composeDraft`, so
   * the host's template does not re-evaluate on every keystroke.
   */
  readonly conversationDraft = input(false);
  /** A Conversation-owned text attempt is still resolving through the SDK. */
  readonly textSending = input(false);
  /** The Conversation is not ready to send (loading or failed); typing and drafts stay live. */
  readonly sendBlocked = input(false);
  /**
   * The translation key of why the user may not post here; while set, a notice replaces every
   * composing control.
   */
  readonly postUnavailableReason = input<string | null>(null);
  /**
   * Id of the message being edited (null when not editing). The prefill keys on this, not on
   * {@link draft}, so re-targeting refreshes the field while a mid-edit body change of the
   * *same* target (redaction, a concurrent multi-device edit, a late echo) never clobbers
   * in-progress text.
   */
  readonly editTargetId = input<string | null>(null);
  /**
   * Active room/thread id. A change discards any staged (unsent) attachment: the composer
   * instance is reused across rooms, so it must not leak.
   */
  readonly roomId = input<string | null>(null);
  /** Account identity distinguishes two Conversations in the same Matrix Room. */
  readonly accountId = input<string | null>(null);
  /** The Room that slash commands act on, when {@link roomId} is a draft key instead. */
  readonly commandRoomId = input<string | null>(null);
  /** Sender name of the message being replied to, or '' when not replying. */
  readonly replyingTo = input('');
  /** Room members, for the @-mention autocomplete (empty disables mentions). */
  readonly members = input<readonly MentionMember[]>([]);
  /**
   * Whether to offer the room-scoped rich actions (poll, location, voice). They act on the
   * *active room* via their own services and can't be routed into a thread, so the thread
   * composer sets this false.
   */
  readonly richActions = input(true);
  /** MSC2545 packs available to this room. Empty in thread composers. */
  readonly stickerPacks = input<readonly ImagePack[]>([]);
  /** Upload fraction in [0, 1] while an attachment uploads, else null (idle). */
  readonly uploadProgress = input<BatchProgress | null>(null);
  readonly submitText = output<ComposerSubmit>();
  /** `/myroomavatar`: show where the person picks their picture for this room. */
  readonly openOwnRoomProfile = output<void>();
  /** Whether the homeserver can hold a message and send it later. */
  readonly canSchedule = input(false);
  /** Send-later was chosen for this text. The draft stays until its host says it is scheduled. */
  readonly scheduleText = output<ComposerSubmit>();
  readonly composeDraftChange = output<string>();
  /**
   * A batch caption, to be posted as its own message.
   *
   * Separate from {@link submitText}, which is routed by the composer's CURRENT edit/reply
   * state: this text was written before an upload that can take minutes, by when the user may
   * be editing something else, and routing it then would apply the caption as that edit.
   */
  readonly submitBatchCaption = output<ComposerSubmit>();
  /**
   * Send these files, in this order, as N events, with an optional caption.
   *
   * `onOutcomes` rather than a return value because an `output` cannot have one, and the
   * composer has to learn which items failed: those stay staged so they can be retried.
   *
   * The host MUST call it when the batch settles; it also releases the one-at-a-time send
   * latch. Deriving that from `uploadProgress` cannot work: a send can finish before the host's
   * progress is observable, and a signal input, written only at change detection and skipped
   * when the value is `Object.is`-equal, never sees it move.
   */
  readonly submitMedia = output<MediaBatch>();
  readonly cancelEdit = output<void>();
  readonly cancelReply = output<void>();
  readonly editLast = output<void>();
  /**
   * The user typed something (or cleared the field): `true` while there is text to send,
   * `false` once the field is empty. The host debounces it into a Matrix typing notification.
   */
  readonly typing = output<boolean>();
  readonly stickerSelect = output<ImagePackImage>();

  readonly text = signal('');
  /** The members picked for {@link text} when no Conversation owns its draft. */
  private readonly localMentions = signal<readonly Mention[]>([]);
  protected readonly pickedMentions: PickedMentions = {
    get: () => this.managedCompose()?.mentions() ?? this.localMentions(),
    set: (mentions) => {
      const compose = this.managedCompose();
      if (compose) compose.setMentions(mentions);
      else this.localMentions.set(mentions);
    },
  };

  private readonly translate = roomsTranslator('composer');
  private readonly toast = inject(TrnToastService);
  /**
   * The template's text. Read here rather than through a root `*transloco`, which would
   * withhold the textarea, and with it focus and the measured height, until the scope loads.
   */
  protected readonly copy = computed(() => {
    const t = this.translate();
    const unavailable = this.postUnavailableReason();
    return {
      postUnavailable: unavailable ? t(unavailable) : '',
      sendingGif: t('composer.editor.sendingGif'),
      spinnerLabel: t('composer.editor.spinnerLabel'),
      openSettings: t('composer.editor.openSettings'),
      dismiss: t('composer.editor.dismiss'),
      preview: t('composer.editor.preview'),
      captionPlaceholder: t('composer.editor.captionPlaceholder'),
      editPlaceholder: t('composer.editor.editPlaceholder'),
      messagePlaceholder: t('composer.editor.messagePlaceholder', {
        room: this.roomName(),
      }),
      expressions: t('composer.editor.expressions'),
      send: t('composer.editor.send'),
      sendMessage: t('composer.editor.sendMessage'),
    };
  });

  protected readonly inputPlaceholder = computed(() =>
    this.attachments.hasStaged()
      ? this.copy().captionPlaceholder
      : this.editing()
        ? this.copy().editPlaceholder
        : this.placeholder() || this.copy().messagePlaceholder,
  );

  /** Whether the markdown engine has loaded; a failed load leaves the preview empty. */
  private readonly markdownReady = toSignal(
    whenMarkdownReady().pipe(
      map(() => true),
      catchError(() => of(false)),
    ),
    { initialValue: false },
  );

  /** Whether this edits a message left as typed: its new text is not read as markdown either. */
  private readonly editsAsTyped = computed(
    () =>
      this.editing() &&
      this.markdownReady() &&
      isLeftAsTyped(
        this.editSource()?.unformatted ?? null,
        this.editSource()?.mentions,
      ),
  );

  /** Whether the preview is showing in place of the input. */
  readonly previewing = signal(false);

  /** The message as it will arrive; see {@link composerPreview}. */
  readonly preview = computed(() =>
    this.markdownReady()
      ? composerPreview(
          this.text(),
          untracked(() => this.menus.activeMentions()),
          this.commandContext(),
          this.editsAsTyped(),
        )
      : { html: '', rich: false },
  );

  /**
   * Every way something other than typed text gets into the message: a picked, pasted or
   * dropped file, a GIF, a poll, a location, a voice clip. The template binds its signals as
   * `attachments.x`; its methods are wrapped below where they need composer state.
   */
  protected readonly attachments = inject(ComposerAttachmentsService);
  private readonly shares = inject(SharedFilesInbox);

  /** Whether the expression panel (GIFs, stickers and emoji) is open. */
  readonly pickerOpen = signal(false);
  /** Whether the open panel is a bottom sheet rather than anchored; decided at each open. */
  protected readonly pickerSheet = signal(false);
  /** An edit cannot become a GIF or a sticker, so editing offers Emoji alone. */
  protected readonly panelGifEnabled = computed(
    () => this.attachments.gifEnabled() && !this.editing(),
  );
  protected readonly panelStickerEnabled = computed(
    () => this.stickerEnabled() && !this.editing(),
  );
  readonly stickerEnabled = computed(() =>
    this.stickerPacks().some((pack) =>
      pack.images.some((image) => image.usage.includes('sticker')),
    ),
  );
  /**
   * Whether the `+` opens the insert tray rather than the file picker directly. With only one
   * insert action to offer (the thread composer) a one-item menu is friction, so `+` stays a
   * plain attach button; it becomes a tray when this host can capture, which gives the thread
   * composer the tray on phones, or can send later. GIFs and stickers live in the expression
   * panel, not here.
   */
  readonly hasInsertMenu = computed(
    () =>
      this.richActions() ||
      this.attachments.captureMode !== 'none' ||
      this.canSchedule(),
  );
  /**
   * The three autocomplete menus: `:shortcode`, `@mention` and `/command`.
   *
   * Each engine owns its own trigger and list; the façade owns the caret handover and the
   * order the three are consulted in.
   *
   * PUBLIC rather than `protected` because specs assert on `menus.emojiOpen()`,
   * `menus.slashMatches()` and the rest, which read exactly what the menus decided; going
   * through the DOM would assert something weaker. `text`, `previewing`, `pickerOpen`,
   * `submit()` and most key handlers are public for the same reason.
   */
  readonly menus: ComposerAutocompletes;
  /** Staging → outgoing batches, and what comes back. */
  private readonly batches: ComposerBatchSender;
  /** The name of the file the progress bar is describing, or null when idle. */
  readonly uploadLabel: Signal<string | null>;
  /** Upload progress belonging to this room/thread, excluding a previous context's batch. */
  protected readonly contextUploadProgress: Signal<BatchProgress | null>;
  /** Whether a media send would be accepted right now (the send button says so). */
  protected readonly canSendMedia: Signal<boolean>;
  /** The suggestion list the input controls, or null while none is open. */
  protected readonly activeListId = computed(() =>
    this.menus.mentionOpen()
      ? 'mention-suggestions'
      : this.menus.emojiOpen()
        ? 'emoji-suggestions'
        : this.menus.slashOpen()
          ? 'slash-suggestions'
          : null,
  );
  /** The highlighted suggestion option, which the input exposes as its active descendant. */
  protected readonly activeOptionId = computed(() =>
    this.menus.mentionOpen()
      ? 'mention-suggestion-' + this.menus.mentionActiveIndex()
      : this.menus.emojiOpen()
        ? 'emoji-suggestion-' + this.menus.emojiActiveIndex()
        : this.menus.slashOpen()
          ? 'slash-suggestion-' + this.menus.slashActiveIndex()
          : null,
  );
  private readonly cannotSend = computed(
    () => this.sendBlocked() || !!this.postUnavailableReason(),
  );
  /** Whether the send button would be accepted: something to send and nothing in the way. */
  protected readonly canSubmit = computed(
    () =>
      !this.cannotSend() &&
      !this.textSending() &&
      (!!this.text().trim() || this.attachments.hasStaged()) &&
      (this.editing() || !this.attachments.hasStaged() || this.canSendMedia()),
  );
  /** Whether the field or the sticker suggestions above it hold focus. */
  protected readonly focusWithin = signal(false);
  private readonly stickersHidden = linkedSignal({
    source: this.text,
    computation: () => false,
  });
  /** Stickers to send instead of a new message that is one emoji. */
  protected readonly suggestedStickers = computed(() =>
    this.canSubmit() &&
    !this.editing() &&
    !this.attachments.hasStaged() &&
    !this.stickersHidden()
      ? stickerMatches(this.text(), this.stickerPacks(), this.emojiIndex)
      : [],
  );
  protected readonly stickersOpen = computed(
    () =>
      this.focusWithin() &&
      !this.pickerOpen() &&
      this.suggestedStickers().length > 0,
  );
  protected readonly stickerNotice = computed(() =>
    this.stickersOpen()
      ? this.translate()('composer.sticker.suggestions', {
          emoji: this.text().trim(),
        })
      : '',
  );
  /** Send later takes a new text message or reply only: no edit or attachment. */
  protected readonly canSendLater = computed(
    () =>
      this.canSubmit() &&
      !this.editing() &&
      !this.attachments.hasStaged() &&
      // A command that acts on the room has nothing to schedule.
      !parseSlashAction(this.text().trim()),
  );
  /**
   * Which leading slash commands are READ on the way out.
   *
   * One computed read by BOTH {@link preview} and the slash menu (through the `commandContext`
   * port), so they cannot disagree: a preview refusing to conceal a `/spoiler` while a menu
   * offers to complete one. `send` and `sendThreadMessage` run `slashCommandContent`; a reply
   * applies only the text-art commands (`replyTextArt`); an edit and a caption read none.
   */
  private readonly commandContext = computed<SlashCommandContext>(() =>
    this.editing() || this.attachments.hasStaged()
      ? 'none'
      : this.replyingTo()
        ? 'reply'
        : 'message',
  );

  private readonly textarea = viewChild<ElementRef<HTMLTextAreaElement>>('ta');
  private readonly previewPanel =
    viewChild<ElementRef<HTMLElement>>('previewPanel');
  private readonly textField: ComposerTextField;
  /** The experimental rich editor, once its lazy chunk has loaded and it is mounted. */
  private readonly rich = viewChild<ComposerRichEditorComponent>('rich');
  /**
   * The rich editor needs the markdown engine to read a draft, so the textarea serves until
   * both the setting and the engine are there.
   */
  protected readonly richMode = computed(
    () => this.flags.richTextComposer() && this.markdownReady(),
  );
  protected readonly richActive = computed(() => !!this.rich());
  /** For the rich editor: whether a message's text is not read as markdown. */
  protected readonly sentAsTyped = computed(() => {
    const context = this.commandContext();
    if (this.editsAsTyped()) return () => true;
    return (message: string) => slashArgumentIsLiteral(message, context);
  });
  /**
   * Caret reads, splices, formatting and focus: whichever field is showing. Untracked: an
   * effect that edits through it must not re-run because the editor mounted.
   */
  private get field(): ComposerField {
    return untracked(this.rich)?.field ?? this.textField;
  }
  private readonly composerDrafts: ComposerDrafts;
  private readonly slashActions: ComposerSlashActions;
  private readonly fileInput =
    viewChild<ElementRef<HTMLInputElement>>('fileInput');
  private readonly photoCaptureInput =
    viewChild<ElementRef<HTMLInputElement>>('photoCaptureInput');
  private readonly videoCaptureInput =
    viewChild<ElementRef<HTMLInputElement>>('videoCaptureInput');
  private readonly voiceBar = viewChild(ComposerVoiceBarComponent);
  private readonly unavailableNotice =
    viewChild<ElementRef<HTMLElement>>('unavailableNotice');
  private readonly stickerSuggestions = viewChild(StickerSuggestionsComponent);
  private readonly pickerTrigger =
    viewChild<ElementRef<HTMLButtonElement>>('pickerTrigger');
  private readonly surfaces = inject(TrnSurfaceService);
  /** The open expression sheet, while there is one. */
  private pickerSheetRef: TrnDialogRef | null = null;
  private readonly injector = inject(Injector);
  private readonly emojiIndex = inject(TrnEmojiIndex);

  private readonly drafts = inject(DraftStoreService);
  private readonly matrix = inject(MatrixClientService);
  private readonly runtime = inject(ConversationRuntime, { optional: true });
  /** The focused Conversation's compose, when it owns this composer's draft. */
  private readonly managedCompose = computed(() =>
    this.conversationDraft() ? (this.runtime?.compose ?? null) : null,
  );
  private readonly managedDraft = computed(() =>
    this.conversationDraft()
      ? (this.managedCompose()?.draft() ?? null)
      : this.composeDraft(),
  );
  protected readonly formatting: ComposerFormatting;
  protected readonly composing = signal(false);
  protected readonly formatContext = computed(() => ({
    accountId: this.accountId(),
    roomId: this.roomId(),
    editing: this.editing(),
    editTargetId: this.editTargetId(),
  }));
  private readonly formatMenu = viewChild(ComposerFormatMenuComponent);
  /**
   * Phones fold Format into the insert sheet so the text keeps its width. Editing disables the
   * `+`, and a thread composer has no sheet, so those keep the Aa button.
   */
  protected readonly formatInSheet = computed(
    () => isMobileOs() && this.hasInsertMenu() && !this.editing(),
  );
  protected readonly formatDisabled = computed(
    () =>
      this.composing() ||
      this.textSending() ||
      this.contextUploadProgress() !== null ||
      this.attachments.recordingVoice(),
  );
  /** Send is disabled only because there is nothing to send, so a phone can hide it. */
  protected readonly sendIdle = computed(
    () =>
      !this.canSubmit() &&
      !this.cannotSend() &&
      !this.textSending() &&
      !this.justSent(),
  );
  /**
   * Send lingers, disabled, for a moment after a send: a quick second tap lands on it and does
   * nothing, instead of on the emoji button that would slide into its place.
   */
  private readonly justSent = signal(false);
  private justSentTimer: ReturnType<typeof setTimeout> | undefined;
  private markSent(): void {
    clearTimeout(this.justSentTimer);
    this.justSent.set(true);
    this.justSentTimer = setTimeout(() => this.justSent.set(false), 1000);
  }
  /**
   * Where a caption goes if its conversation is left before its upload settles. Resolved when
   * it settles, by Account and Room: the handle open at Send may since have been retired and
   * replaced, and the Account signed out, its drafts cleared.
   */
  private captionDraft(): KeepCaption | null {
    const roomId = this.roomId();
    const accountId = this.accountId();
    if (roomId == null) return null;
    if (!this.conversationDraft()) {
      return (caption, mentions) => {
        if (this.matrix.keepsDraftsOf(accountId)) {
          this.drafts.set(
            roomId,
            appendDraft(this.drafts.get(roomId), caption),
            mergeMentions(this.drafts.mentions(roomId), mentions),
          );
        }
      };
    }
    if (accountId == null) return null;
    return (caption, mentions) => {
      if (this.matrix.keepsDraftsOf(accountId)) {
        this.runtime?.keepDraft({ accountId, roomId }, caption, mentions);
      }
    };
  }
  /** Stored beside this conversation's draft: a reload drops the files, not what was written. */
  private holdCaption(
    caption: string,
    mentions: readonly Mention[],
  ): (wasSent: boolean) => void {
    const key = this.draftKey();
    return key !== null && this.matrix.keepsDraftsOf(this.accountId())
      ? this.drafts.holdCaption(key, caption, mentions)
      : () => undefined;
  }
  /** The stored key of this conversation's draft. */
  private draftKey(): string | null {
    const roomId = this.roomId();
    const accountId = this.accountId();
    return this.conversationDraft() && accountId != null && roomId != null
      ? conversationDraftKey({ accountId, roomId })
      : roomId;
  }
  private unsentFileNote(): () => void {
    const key = this.draftKey();
    const accountId = this.accountId();
    return () => {
      if (key !== null && this.matrix.keepsDraftsOf(accountId)) {
        this.drafts.noteUnsentFile(key);
      }
    };
  }
  protected readonly readActiveFormats = () => this.field.activeFormats();
  protected openFormatSheet(): void {
    this.formatMenu()?.openMobileSheet();
  }
  /** Resolves the user's (rebindable) formatting chords — see {@link onKeydown}. */
  private readonly shortcuts = inject(KeyboardShortcutsService);
  private readonly flags = inject(FeatureFlagsService);
  private wasReplying = false;

  constructor() {
    // The rich editor loads after the markdown box is already usable. Whoever is typing there
    // when it takes over keeps typing: at the same offset, which is the same place in a draft
    // without formatting and close to it otherwise.
    effect(() => {
      const field = this.rich()?.field;
      untracked(() => {
        if (!field || !this.textField.hasFocus()) return;
        const { start, end } = this.textField.selection();
        const atEnd = start === this.text().length;
        field.focus();
        if (!atEnd) field.select(start, end);
      });
    });
    // Warm the lazy emoji index so a quickly typed `:shortcode:` still converts.
    void this.emojiIndex.load();
    // Read the panel's last-used tab before anyone can open it, so it opens there rather than
    // switching under the pointer. A failed read leaves Emoji, the default.
    this.expressionTab
      .restore()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe();
    this.emojiSkinTone
      .restore()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe();
    this.textField = new ComposerTextField(
      this.textarea,
      this.text,
      this.injector,
    );
    this.menus = new ComposerAutocompletes(this.emojiIndex, this.members, {
      field: () => this.field,
      insertAtCursor: (text) => this.insertEmoji(text),
      commandContext: this.commandContext,
      skinTone: this.emojiSkinTone.tone,
      mentions: this.pickedMentions,
    });
    this.batches = new ComposerBatchSender({
      uploadProgress: this.uploadProgress,
      blocked: this.cannotSend,
      editing: this.editing,
      conversation: computed(() =>
        conversationOf(this.accountId(), this.roomId()),
      ),
      text: this.text,
      mentions: this.pickedMentions,
      send: (event) => this.submitMedia.emit(event),
      sendCaption: (event) => this.submitBatchCaption.emit(event),
      removeStaged: (id) => this.attachments.removeStaged(id),
      markFailed: (ids) => this.attachments.markFailed(ids),
      captionDraft: () => this.captionDraft(),
      holdCaption: (caption, mentions) => this.holdCaption(caption, mentions),
      unsentFileNote: () => this.unsentFileNote(),
      regrow: () => this.field.regrowAfterRender(),
    });
    this.uploadLabel = this.batches.uploadLabel;
    this.contextUploadProgress = this.batches.uploadProgress;
    this.canSendMedia = this.batches.canSend;

    // Before anything else: the attachment workflows call back through this, and the
    // room-change effect below can already ask them to drop a staged file.
    this.attachments.connect({
      roomId: this.roomId,
      accountId: this.accountId,
      editing: this.editing,
      uploadProgress: this.contextUploadProgress,
      sendMedia: (attachment, caption) => {
        this.batches.dispatch(
          [
            {
              id: attachment.id,
              file: attachment.file,
              media: attachment.media,
            },
          ],
          caption,
          [],
        );
      },
      endReply: () => {
        if (this.replyingTo()) {
          this.cancelReply.emit();
        }
      },
      focusInput: () => queueMicrotask(() => this.field.focus()),
      keepVoiceBarFocus: () => {
        if (this.voiceBar()?.hasFocus()) {
          this.field.focusAfterRender();
        }
      },
      leavePreview: () => this.previewing.set(false),
      closePicker: () => this.pickerOpen.set(false),
      openFileDialog: () => this.fileInput()?.nativeElement.click(),
      openCaptureInput: (kind) =>
        (kind === 'photo'
          ? this.photoCaptureInput()
          : this.videoCaptureInput()
        )?.nativeElement.click(),
    });

    this.slashActions = new ComposerSlashActions({
      accountId: this.accountId,
      roomId: computed(() => this.commandRoomId() ?? this.roomId()),
      openOwnRoomProfile: () => this.openOwnRoomProfile.emit(),
      done: (text) => this.clearSent(text),
    });

    this.composerDrafts = new ComposerDrafts({
      roomId: this.roomId,
      accountId: this.accountId,
      editing: this.editing,
      editTargetId: this.editTargetId,
      draft: this.draft,
      composeDraft: this.managedDraft,
      text: this.text,
      mentions: this.localMentions,
      editMentions: () => this.editSource()?.mentions ?? [],
      store: this.drafts,
      keepsDraftsOf: (accountId) => this.matrix.keepsDraftsOf(accountId),
      emitDraft: (draft) => this.composeDraftChange.emit(draft),
      leaveRoom: (prev) => {
        this.clearStaged();
        if (prev !== undefined) {
          this.batches.release();
        }
        // A recording belongs to the room it was started in: cancel it on a room/thread switch
        // so the mic doesn't stay open and a later Send can't post the clip to the wrong room.
        if (this.attachments.recordingVoice()) {
          this.cancelVoiceRecording();
        }
        // Safe before `formatting` is assigned below: effects first run after construction.
        this.formatting.clearSelection();
        this.previewing.set(false); // the new room opens ready to write, not to read
      },
      leavePreview: () => this.previewing.set(false),
      autoGrow: () => this.field.autoGrow(),
      focusAtEnd: () => {
        const end = this.field.text().length;
        this.field.focus();
        this.field.select(end, end);
      },
    });

    effect(() => {
      const key = this.draftKey();
      const unsent = this.translate()('composer.attachments.unsent');
      // Empty until the translations have loaded.
      if (key === null || !unsent) return;
      untracked(() => {
        if (this.drafts.takeUnsentFile(key)) {
          this.toast.show(unsent, { duration: 0, variant: 'warning' });
        }
      });
    });

    // Files another app shared into this conversation: staged here, where the room the
    // attachments belong to is this composer's own. A thread's composer takes none. Declared
    // after the drafts' room-change cleanup, which clears staged files and must run first.
    effect(() => {
      const accountId = this.accountId();
      const roomId = this.roomId();
      if (
        !this.conversationDraft() ||
        // An edit takes no attachments: the files wait until it ends.
        this.editing() ||
        !accountId ||
        !roomId ||
        this.shares.waiting().length === 0
      ) {
        return;
      }
      untracked(() => {
        const files = this.shares.take(accountId, roomId);
        if (files) this.stageFiles(files);
      });
    });

    this.formatting = new ComposerFormatting(
      {
        field: () => this.field,
        previewing: this.previewing,
        composing: this.composing,
        editing: this.editing,
        context: this.formatContext,
        previewPanel: this.previewPanel,
        shortcuts: this.shortcuts,
        syncMenus: () => this.menus.sync(),
        typing: (hasText) => this.typing.emit(hasText),
      },
      this.injector,
    );

    // The sheet follows `pickerOpen` like the anchored panel, so every path that closes the
    // panel (a pick, a send, a room switch, Escape) closes the sheet too.
    effect(() => {
      const sheetOpen = this.pickerOpen() && this.pickerSheet();
      untracked(() =>
        sheetOpen ? this.openPickerSheet() : this.closePickerSheet(),
      );
    });
    this.destroyRef.onDestroy(() => {
      clearTimeout(this.justSentTimer);
      this.closePickerSheet();
      this.batches.close();
    });

    // The voice bar is gone while the notice shows, so nothing could stop an open mic.
    effect(() => {
      if (this.postUnavailableReason() && this.attachments.recordingVoice()) {
        untracked(() => this.cancelVoiceRecording());
      }
    });

    // Removing the focused text field would drop focus to <body>.
    effect(() => {
      if (!this.postUnavailableReason()) return;
      if (untracked(() => this.field.hasFocus())) {
        afterNextRender(() => this.unavailableNotice()?.nativeElement.focus(), {
          injector: this.injector,
        });
      }
    });

    // Highlight the first suggestion whenever either result set changes.
    effect(() => {
      this.menus.emojiMatches();
      this.menus.emojiActiveIndex.set(0);
    });
    effect(() => {
      this.menus.mentionMatches();
      this.menus.mentionActiveIndex.set(0);
    });
    // Focus the input when a reply is started.
    effect(() => {
      const replying = !!this.replyingTo();
      if (replying && !this.wasReplying) {
        // A preview hides the textarea, so the focus() below would land on nothing and
        // leave the composer swallowing every keystroke of the reply being typed.
        this.previewing.set(false);
        queueMicrotask(() => this.field.focus());
      }
      this.wasReplying = replying;
    });
  }

  onInput(event: Event): void {
    const value = (event.target as HTMLTextAreaElement).value;
    this.text.set(value);
    this.field.autoGrow();
    // Send mounting on the first character narrows the column, so measure again once it has.
    this.field.regrowAfterRender();
    // The host throttles the "start"s, so emitting on every keystroke is fine.
    this.typing.emit(value.trim().length > 0);
    // Don't touch the menu mid-IME-composition: the in-progress reading is transient ASCII that
    // would mis-trigger `:shortcode` matching, and rewriting the value/caret during composition
    // drops characters.
    const input = event as InputEvent;
    if (!input.isComposing) {
      this.menus.sync(!input.inputType?.startsWith('history'));
    }
  }

  onKeydown(event: Event): void {
    this.formatting.onKeydown(event);
  }

  /** The rich editor's counterpart of {@link onInput}. */
  protected onRichInput(change: RichTextChange): void {
    this.text.set(change.markdown);
    this.typing.emit(change.markdown.trim().length > 0);
    if (!change.composing) {
      this.menus.sync(!change.history);
    }
  }

  /**
   * The menus skip the inputs of a composition, and Chromium marks even the one that commits it
   * as composing, so they catch up here. Not when leaving the field ended it: that closed them.
   */
  protected onCompositionEnd(): void {
    this.composing.set(false);
    if (this.field.hasFocus()) this.menus.sync();
  }

  /**
   * A key in the rich editor, before the editor acts on it: the same handlers, in the same
   * order, as the textarea's key bindings. What none of them cancels is the editor's.
   */
  protected onRichKeydown(event: KeyboardEvent): void {
    this.onKeydown(event);
    const modified =
      event.shiftKey || event.ctrlKey || event.altKey || event.metaKey;
    if (event.defaultPrevented || modified) return;
    if (event.key === 'Enter') this.onEnter(event);
    else if (event.key === 'ArrowUp') this.onArrowUp(event);
    else if (event.key === 'ArrowDown') this.onArrowDown(event);
    else if (event.key === 'Tab') this.onTab(event);
  }

  insertQuote(block: string): void {
    this.formatting.insertQuote(block);
  }

  /** Mention `member` at the caret, as if picked from the `@` menu. */
  insertMention(member: MentionMember): void {
    this.menus.insertMention(member);
  }

  /** Put focus in the text field. */
  focus(): void {
    queueMicrotask(() => this.field.focus());
  }

  onTogglePreview(): void {
    this.formatting.onTogglePreview();
  }

  onEnter(event: Event): void {
    const keyEvent = event as KeyboardEvent;
    // An Enter that confirms an IME candidate must reach neither send nor accept: let the
    // composition commit normally.
    if (isImeKeydown(keyEvent)) {
      return;
    }
    if (this.menus.acceptHighlighted()) {
      keyEvent.preventDefault();
      return;
    }
    // Shift+Enter, or any Enter on a phone keyboard → newline (default textarea behavior).
    if (keyEvent.shiftKey || isMobileOs()) {
      return;
    }
    keyEvent.preventDefault();
    this.submit();
  }

  /** Tab accepts the highlighted suggestion when a menu is open. */
  onTab(event: Event): void {
    if (this.menus.acceptHighlighted()) {
      event.preventDefault();
    }
  }

  /** Arrow Down moves the highlight when a menu is open. */
  onArrowDown(event: Event): void {
    if (this.menus.moveHighlight(1)) {
      event.preventDefault();
    }
  }

  /** Closing the field hides any open menu; a menu click keeps focus (see template). */
  onBlur(): void {
    this.menus.closeAll();
  }

  /**
   * Send on Enter / the send button: a staged attachment (with the text as its caption) takes
   * precedence, else the plain text message.
   */
  submit(): void {
    if (this.cannotSend()) return;
    // A command that acts on the room is never sent as a message, a reply or a caption: it
    // runs, and a reply or staged files stay as they were. An edit keeps its text literal.
    if (!this.editing() && this.runSlashAction()) return;
    // Never mixes with an edit (attach is disabled while editing), so edit mode ignores staging.
    const batch = this.editing() ? [] : this.attachments.staged();
    if (batch.length) {
      // Emptied BEFORE the dispatch, not after. A send can settle synchronously (a 0-byte file
      // never reaches the network) and the sender gives the caption back when nothing carried it,
      // so clearing afterwards would wipe what it had just restored.
      const taken = this.takeText();
      // One batch at a time; the check lives in the sender, so every route to a send is covered.
      // Nothing below runs when it refuses: a blocked send must not clear the composer.
      if (
        !this.batches.dispatch(
          batch.map(({ id, file, media }) => ({ id, file, media })),
          taken.text.trim(),
          taken.mentions,
        )
      ) {
        taken.putBack(); // refused, so nothing went out and nothing was cleared
        return;
      }
      // A media send carries no reply relation, so end any active reply, else the banner
      // lingers and the next plain message silently replies to a now-stale target.
      if (this.replyingTo()) {
        this.cancelReply.emit();
      }
      // The staged rows stay until their outcomes arrive: failed ones must remain to be retried.
      this.resetMenus();
      this.field.regrowAfterRender();
      this.markSent();
      return;
    }
    if (this.textSending()) return;
    const value = this.text().trim();
    if (!value) {
      return;
    }
    this.composerDrafts.reportNow();
    this.submitText.emit({
      text: value,
      mentions: this.menus.activeMentions(),
    });
    this.typing.emit(false); // a sent message ends the typing notification
    this.markSent();
    this.resetMenus();
    // The saved Aa selection must not be applied to a later draft.
    this.formatting.clearSelection();
    // An edit keeps its picks as it keeps its text, until it is saved; a Conversation clears
    // the picks of the draft it owns itself.
    if (!this.editing()) this.localMentions.set([]);
    if (!this.editing() && this.managedDraft() === null) {
      // Conversation-owned text clears from the authoritative input signal; the legacy thread
      // composer owns its local draft and clears it here.
      this.text.set('');
      this.field.regrowAfterRender();
    }
  }

  private runSlashAction(): boolean {
    if (!this.slashActions.run(this.text().trim())) return false;
    this.typing.emit(false); // nothing is being written to the room any more
    this.resetMenus();
    // The saved Aa selection must not be applied to a later draft.
    this.formatting.clearSelection();
    return true;
  }

  /**
   * Empty the box of text that went out another way (a command that ran, a message its host
   * scheduled), unless something else has been typed since.
   */
  clearSent(text: string): void {
    if (this.text().trim() !== text) return;
    this.pickedMentions.set([]);
    this.text.set('');
    this.composerDrafts.reportNow();
    this.field.regrowAfterRender();
  }

  sendLater(): void {
    if (!this.canSchedule() || !this.canSendLater()) return;
    this.scheduleText.emit({
      text: this.text().trim(),
      mentions: this.menus.activeMentions(),
    });
  }

  /** Empty the box for a send, with a way to put back what it held if the send is refused. */
  private takeText(): {
    text: string;
    mentions: readonly Mention[];
    putBack: () => void;
  } {
    const text = this.text();
    // Read BEFORE the box is emptied: they are matched against the current text.
    const mentions = this.menus.activeMentions();
    this.pickedMentions.set([]);
    this.text.set('');
    const putBack = (): void => {
      this.pickedMentions.set(mentions);
      this.text.set(text);
    };
    return { text, mentions, putBack };
  }

  /** Close the autocomplete menus, the picker and the preview. */
  private resetMenus(): void {
    this.menus.closeAll();
    // A GIF grid left open across a send is a route to two uploads at once: its items call
    // `sendMedia` directly and are not disabled while an upload runs. The sender refuses it
    // either way; closing the panel means the user does not lose a chosen GIF to that refusal.
    this.pickerOpen.set(false);
    // Leaving the preview on is a trap: it hides the textarea, so a composer that lands in
    // preview mode after a send or a room switch looks like an empty box that swallows typing.
    this.previewing.set(false);
  }

  /** Insert what the emoji picker chose: a character, or a custom emoji's `:shortcode:`. */
  onPickerSelect(text: string): void {
    this.insertEmoji(text, text.startsWith(':'));
  }

  /** Open the create-poll dialog (starts a poll in the active room on confirm). */
  openPollDialog(): void {
    if (this.cannotSend()) return;
    this.attachments.openPollDialog();
  }

  /** Share the device's current location to the active room. */
  shareLocation(): void {
    if (this.cannotSend()) return;
    this.attachments.shareLocation();
  }

  /**
   * A press on the field's own padding is a press on the input it draws.
   *
   * The box belongs to the field, which is bigger than the textarea: with `align-items: end`
   * the buttons sit at the bottom, so a grown input leaves empty field above them that shares
   * the input's background and reads as part of it.
   *
   * `target === currentTarget` keeps this from stealing presses aimed at the buttons inside
   * the field: only a press that landed on the field ITSELF is forwarded.
   */
  protected onFieldPress(event: Event): void {
    if (event.target !== event.currentTarget) {
      return;
    }
    // `preventDefault` is not optional: a press's DEFAULT action sets focus and runs after this
    // handler, so focusing here and letting the default through moves focus straight back off
    // the textarea. The suggestion options cancel their `mousedown` for the same reason.
    event.preventDefault();
    this.field.focus();
  }

  /**
   * Open or close the expression panel (GIFs, stickers and emoji): a bottom sheet where the
   * app prefers sheets (a phone, a tablet or a narrow window), the anchored panel otherwise.
   */
  togglePicker(): void {
    if (!this.pickerOpen()) {
      this.pickerSheet.set(this.surfaces.prefersSheet());
    }
    this.pickerOpen.update((open) => !open);
  }

  private openPickerSheet(): void {
    if (this.pickerSheetRef) {
      return;
    }
    const bridge: ExpressionSheetBridge = {
      panelId: this.pickerId,
      gifEnabled: this.panelGifEnabled,
      stickerEnabled: this.panelStickerEnabled,
      stickerPacks: this.stickerPacks,
      gifBusy: this.attachments.gifDownloading,
      emojiPick: (text) => this.onPickerSelect(text),
      gifSelect: (gif) => this.onGifSelect(gif),
      stickerSelect: (sticker) => this.onStickerSelect(sticker),
      manage: () => this.manageImagePacks(),
      dismiss: () => this.closePicker(),
    };
    const ref = this.surfaces.open(ExpressionSheetComponent, {
      ariaLabel: this.copy().expressions,
      // The panel puts focus on its content itself and the pickers move it on into their search
      // fields; the dialog's own autofocus would run after them and take it back.
      autoFocus: false,
      inputs: { bridge },
    });
    this.pickerSheetRef = ref;
    ref.closed.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => {
      if (this.pickerSheetRef === ref) {
        // Closed by the person (handle, backdrop or Escape): the panel is shut.
        this.pickerSheetRef = null;
        this.pickerOpen.set(false);
      }
    });
  }

  private closePickerSheet(): void {
    const ref = this.pickerSheetRef;
    this.pickerSheetRef = null;
    ref?.close();
  }

  onStickerSelect(sticker: ImagePackImage): void {
    if (this.cannotSend() || this.editing()) return;
    this.pickerOpen.set(false);
    this.stickerSelect.emit(sticker);
    queueMicrotask(() => this.field.focus());
  }

  protected sendSuggestedSticker(sticker: ImagePackImage): void {
    // A second press can land before the sent one's suggestions are gone.
    if (!this.suggestedStickers().length) return;
    this.onStickerSelect(sticker);
    this.clearSent(this.text().trim());
    this.typing.emit(false);
  }

  /** Until the text changes. */
  protected hideStickers(): void {
    this.stickersHidden.set(true);
    this.field.focus();
  }

  /**
   * The panel asked to be dismissed (Escape inside it). From the anchored panel the caret goes
   * back to the input; a sheet hands focus back to the button that opened it, as sheets do.
   */
  closePicker(): void {
    const sheet = this.pickerSheet();
    this.pickerOpen.set(false);
    queueMicrotask(() =>
      sheet ? this.pickerTrigger()?.nativeElement.focus() : this.field.focus(),
    );
  }

  manageImagePacks(): void {
    this.pickerOpen.set(false);
    this.applicationSurfaces
      .open({
        surface: { kind: 'settings', section: 'stickers' },
        context: {
          sourceRoomId: this.roomId() ?? undefined,
          restoreFocus: () => this.field.focus(),
        },
      })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe();
  }

  /** Begin recording a voice message; toasts and resets if the mic is unavailable. */
  async startVoiceRecording(): Promise<void> {
    await this.attachments.startVoiceRecording();
    if (this.attachments.recordingVoice()) {
      afterNextRender(() => this.voiceBar()?.focusCancel(), {
        injector: this.injector,
      });
    }
  }

  /** Stop recording and send the clip as a voice message. */
  stopVoiceRecording(): void {
    if (this.cannotSend()) return;
    const wasRecording = this.attachments.recordingVoice();
    this.attachments.stopVoiceRecording();
    if (wasRecording) {
      this.field.focusAfterRender();
    }
  }

  /** Abort the recording, discarding the clip. */
  cancelVoiceRecording(): void {
    const wasRecording = this.attachments.recordingVoice();
    this.attachments.cancelVoiceRecording();
    if (wasRecording) {
      this.field.focusAfterRender();
    }
  }

  /**
   * A GIF was chosen → download it and send it through the media path; the panel closes once
   * it arrives. Refused while editing, while the Conversation cannot send or while another
   * upload runs.
   */
  onGifSelect(gif: GifResult): void {
    if (
      this.cannotSend() ||
      this.editing() ||
      this.contextUploadProgress() !== null
    ) {
      return;
    }
    this.attachments.gifSelected(gif);
  }

  /** Attach a file, from the insert menu or the plain attach button. */
  onAttach(): void {
    this.attachments.attach();
  }

  /** Photos, from the insert menu. */
  onAttachPhotos(): void {
    this.attachments.attachPhotos();
  }

  /** Hidden file input change → stage the picked file, then reset for re-picking. */
  onFilePicked(event: Event): void {
    this.attachments.filePicked(event);
  }

  /** Take photo, from the insert menu. */
  onTakePhoto(): void {
    this.attachments.capture('photo');
  }

  /** Record video, from the insert menu. */
  onRecordVideo(): void {
    this.attachments.capture('video');
  }

  /** A mobile-web capture input changed → stage what the camera produced. */
  onCaptureInput(event: Event, kind: CaptureKind): void {
    this.attachments.captureInputPicked(event, kind);
  }

  /**
   * Re-send one failed file on its own, leaving the rest of the batch staged. Pressing send
   * again would retry *everything* staged, which is wrong when only one failed and the others
   * are files the user has since added.
   */
  protected retryStaged(id: string): void {
    const attachment = this.attachments
      .staged()
      .find((candidate) => candidate.id === id);
    if (!attachment) {
      return;
    }
    // The one-at-a-time check is repeated here because the failed flag is cleared BEFORE
    // dispatching; a refusal would otherwise leave the row looking like it had been sent.
    if (!this.canSendMedia()) {
      return;
    }
    // So the row reads as uploading rather than still-failed. Only this one: the others have
    // not been retried.
    this.attachments.clearFailed([id]);
    // Clearing the flag unmounts the row's retry button, which has focus, and would strand a
    // keyboard user at the top of the page. Same remedy as `removeStaged`.
    queueMicrotask(() => this.field.focus());
    // A retry is a send: it takes the caption in the box and clears it as `submit()` does,
    // before dispatching and for the same reason. The text of an open edit is no caption.
    const taken = this.editing() ? null : this.takeText();
    if (
      !this.batches.dispatch(
        [
          {
            id: attachment.id,
            file: attachment.file,
            media: attachment.media,
          },
        ],
        taken?.text.trim() ?? '',
        taken?.mentions ?? [],
      )
    ) {
      taken?.putBack();
    }
  }

  /** Take a file out of the strip (its × button), and out of the batch if it is going out. */
  removeStaged(id: string): void {
    this.batches.withdraw(id);
    this.attachments.removeStaged(id);
    // The focused × is about to be destroyed, which drops focus to <body> and strands a keyboard
    // user at the top of the page. Queued, like the staging path's own focus call: the row is in
    // the DOM until change detection runs.
    queueMicrotask(() => this.field.focus());
  }

  /**
   * Stage files that came from outside the composer, such as a drop on the conversation.
   *
   * Public because the message list owns the drop target; the refusal rules stay here so a drop
   * cannot bypass what a paste respects.
   */
  stageFiles(files: readonly File[]): void {
    this.attachments.stageExternal(files);
  }

  /** Drop every staged attachment. */
  clearStaged(): void {
    this.attachments.clearStaged();
  }

  /** Paste an image from the clipboard → stage it as an attachment. */
  onPaste(event: ClipboardEvent): void {
    this.attachments.paste(event);
  }

  onEscape(event?: Event): void {
    if (this.menus.closeTopmost()) {
      return;
    }
    if (this.stickersOpen()) {
      // Marked as handled, or the page would also close what is open beside the conversation.
      event?.preventDefault();
      this.hideStickers();
      return;
    }
    if (this.pickerOpen()) {
      this.pickerOpen.set(false);
      return;
    }
    // Not while a batch is going out: those rows are what its outcomes report on, and clearing
    // them leaves a failure nowhere to land, so the toast would promise files "still in the
    // composer" that are not.
    if (this.attachments.hasStaged() && !this.batches.inFlight()) {
      this.clearStaged();
      return;
    }
    if (this.replyingTo()) {
      this.cancelReply.emit();
      return;
    }
    if (this.editing()) {
      this.cancelEdit.emit();
    }
  }

  /**
   * Insert an emoji at the cursor (or append), then keep the textarea focused. A `:shortcode:`
   * is spaced off a touching word, which would otherwise keep it text on send.
   */
  insertEmoji(text: string, shortcode = false): void {
    const value = this.field.text();
    const { start, end } = this.field.selection();
    const pad = (char: string | undefined) =>
      shortcode && SHORTCODE_JOINER.test(char ?? '') ? ' ' : '';
    const emoji = pad(value[start - 1]) + text + pad(value[end]);
    this.field.replaceRange(start, end, emoji);
    this.pickerOpen.set(false);
  }

  onArrowUp(event: Event): void {
    if (this.menus.moveHighlight(-1)) {
      event.preventDefault();
      return;
    }
    if (this.stickersOpen()) {
      event.preventDefault();
      this.stickerSuggestions()?.focusFirst();
      return;
    }
    // Empty composer + Up arrow edits the last message; otherwise (editing, typed text, or a
    // staged attachment) the arrow moves the cursor.
    if (
      this.editing() ||
      this.text().length > 0 ||
      this.attachments.hasStaged()
    ) {
      return;
    }
    event.preventDefault();
    this.editLast.emit();
  }
}
