import { type Mention } from '@trinity/util/matrix';
import {
  effect,
  untracked,
  type Signal,
  type WritableSignal,
} from '@angular/core';

/** One string per Account and Room (or thread): the same room under two accounts differs. */
export function conversationOf(
  accountId: string | null,
  roomId: string | null,
): string {
  return `${accountId ?? ''}\u0000${roomId ?? ''}`;
}

/** What the drafts need from the composer around them. */
export interface ComposerDraftsPorts {
  readonly roomId: Signal<string | null>;
  /** The same room under another account is another conversation. */
  readonly accountId: Signal<string | null>;
  readonly editing: Signal<boolean>;
  readonly editTargetId: Signal<string | null>;
  /** The body to prefill when an edit starts. */
  readonly draft: Signal<string>;
  /** Conversation-owned draft; null keeps the local per-room store. */
  readonly composeDraft: Signal<string | null>;
  /** The composer's text, which every effect here reads or replaces. */
  readonly text: WritableSignal<string>;
  /** The members picked for {@link text} while the per-room store keeps the draft. */
  readonly mentions: WritableSignal<readonly Mention[]>;
  /** The members the message being edited mentions. */
  readonly editMentions: () => readonly Mention[];
  /** Per-room draft storage. */
  readonly store: {
    get(roomId: string): string;
    mentions(roomId: string): readonly Mention[];
    set(roomId: string, text: string, mentions: readonly Mention[]): void;
  };
  /**
   * Whether an account's text may still be stored. False once the account is gone from this
   * device: its drafts were deleted, and neither typing nor leaving may bring one back.
   */
  readonly keepsDraftsOf: (accountId: string | null) => boolean;
  /** Report a typed change of a Conversation-owned draft. */
  readonly emitDraft: (draft: string) => void;
  /** The room changed: drop what belonged to the old one. `prev` is undefined on mount. */
  readonly leaveRoom: (prev: string | null | undefined) => void;
  /** Close the preview, which the replaced text would otherwise leave stale. */
  readonly leavePreview: () => void;
  /** Re-measure the input after a text write. */
  readonly autoGrow: () => void;
  /** Focus the input with the caret at the end, once an edit's text is in. */
  readonly focusAtEnd: () => void;
}

/**
 * Which text the box holds: the draft for the room it shows, the body of the message being
 * edited, or the Conversation's own draft mirrored in.
 *
 * Four effects, created in this order and in the component's injection context: the room
 * switch, the edit prefill, the persistence and the external mirror. They fire in creation
 * order within one change-detection pass when inputs move together, and the `untracked`
 * reads decide which inputs may re-fire them; reordering either changes what a draft becomes.
 * Typing and an external draft landing in the same pass emit the typed text first and the
 * external draft second (persistence before mirror); mirror-first would emit only the
 * external one. Construct it in the component's constructor.
 */
export class ComposerDrafts {
  private wasEditing = false;
  private wasEditTargetId: string | null = null;
  private wasRoomId: string | null | undefined = undefined;
  private wasAccountId: string | null = null;
  private wasConversation: string | undefined = undefined;
  private reported: string | null = null;

  constructor(private readonly ports: ComposerDraftsPorts) {
    const {
      roomId,
      accountId,
      editing,
      editTargetId,
      draft,
      composeDraft,
      text,
      mentions,
      store,
    } = ports;
    const loadStored = (id: string | null, managedDraft: string | null) => {
      text.set(managedDraft ?? (id != null ? store.get(id) : ''));
      mentions.set(id != null ? store.mentions(id) : []);
    };

    // On a room, thread or account change, drop what belonged to the old one and swap drafts.
    // The composer instance is reused across rooms, so otherwise a half-typed message leaks into
    // the next one.
    effect(() => {
      const id = roomId();
      const conversation = conversationOf(accountId(), id);
      if (conversation !== this.wasConversation) {
        const prev = this.wasRoomId;
        const prevAccountId = this.wasAccountId;
        this.wasRoomId = id;
        this.wasAccountId = accountId();
        this.wasConversation = conversation;
        this.reported = null;
        untracked(() => {
          ports.leaveRoom(prev);
          // Drafts only apply to compose mode; in edit mode `text` is the edit body.
          if (!editing()) {
            const managedDraft = composeDraft();
            // `editing()` can already be false in the pass that ends an edit and switches room
            // together; `wasEditing` (updated by the prefill effect, later in this pass) still
            // says `text` holds the edit body, which is not the old room's draft.
            if (
              managedDraft === null &&
              prev != null &&
              !this.wasEditing &&
              ports.keepsDraftsOf(prevAccountId)
            ) {
              store.set(prev, text(), mentions());
            }
            loadStored(id, managedDraft);
            queueMicrotask(() => ports.autoGrow());
          }
        });
      }
    });

    // Prefill on entering edit mode, or when the edit TARGET changes while still editing. Keyed
    // on editTargetId, not the draft body, and draft() is read untracked, so a mid-edit body
    // change of the same target (redaction, concurrent multi-device edit, a late echo) neither
    // fires this effect nor overwrites the user's in-progress text. Typing never re-fires it
    // (it updates `text`, unread here).
    effect(() => {
      const isEditing = editing();
      const targetId = editTargetId();
      if (
        isEditing &&
        (!this.wasEditing || targetId !== this.wasEditTargetId)
      ) {
        // A managed edit draft starts as the message's body and keeps what was typed since,
        // so returning to a room mid-edit must not start over from the body.
        text.set(untracked(() => composeDraft() ?? draft()));
        mentions.set(untracked(() => ports.editMentions()));
        // The text is replaced wholesale, so an open preview would show stale content, and the
        // focus() below cannot land on a hidden textarea, leaving edit mode unresponsive.
        ports.leavePreview();
        queueMicrotask(() => {
          ports.focusAtEnd();
          ports.autoGrow();
        });
      } else if (!isEditing && this.wasEditing) {
        // Restore the compose draft so an edit interlude doesn't discard a half-typed message.
        const id = untracked(() => roomId());
        const managedDraft = untracked(() => composeDraft());
        loadStored(id, managedDraft);
        ports.leavePreview();
        queueMicrotask(() => ports.autoGrow());
      }
      this.wasEditing = isEditing;
      this.wasEditTargetId = targetId;
    });

    // Persist the compose draft on any text change. Gated to compose mode and the settled
    // conversation so a room switch's load never cross-saves; sending blanks the field.
    effect(() => {
      const value = text();
      const picked = mentions();
      const id = roomId();
      untracked(() => {
        if (id != null && id === this.wasRoomId) {
          if (composeDraft() === null && !editing()) {
            if (ports.keepsDraftsOf(accountId())) store.set(id, value, picked);
          } else if (composeDraft() !== null) {
            this.report(value);
          }
        }
      });
    });

    // A failed or cancelled runtime send restores its durable draft after this component
    // optimistically clears the textarea. Mirrors only external changes: `text` is read
    // untracked, so typing does not trigger it.
    effect(() => {
      const managedDraft = composeDraft();
      const isEditing = editing();
      if (managedDraft === null || isEditing) return;
      untracked(() => {
        if (text() !== managedDraft) {
          text.set(managedDraft);
          queueMicrotask(() => ports.autoGrow());
        }
      });
    });
  }

  /**
   * Report the typed text to the Conversation now. A send can take the draft in the same task
   * as the last keystroke; reported later, that keystroke would put the sent text back.
   */
  reportNow(): void {
    const id = this.ports.roomId();
    if (
      this.ports.composeDraft() !== null &&
      id != null &&
      conversationOf(this.ports.accountId(), id) === this.wasConversation
    ) {
      this.report(this.ports.text());
    }
  }

  private report(value: string): void {
    if (value === this.reported) return;
    this.reported = value;
    this.ports.emitDraft(value);
  }
}
