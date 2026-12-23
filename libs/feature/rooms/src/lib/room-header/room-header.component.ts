import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  input,
  model,
  output,
  viewChild,
} from '@angular/core';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import {
  TrnActionAvailability,
  TrnButton,
  TrnInput,
} from '@trinity/components/controls';
import { TrnIconComponent } from '@trinity/components/foundations';
import {
  AvatarComponent,
  TrnTooltip,
} from '@trinity/components/generic-content';
import { PageHeaderComponent } from '@trinity/components/navigation-layout';
import {
  TrnDropdownMenu,
  TrnDropdownMenuItem,
  TrnDropdownMenuSeparator,
  TrnDropdownMenuTrigger,
} from '@trinity/components/overlay';
import { type RoomSummary } from '@trinity/data-access/room-library';
import { type JitsiJoin } from '@trinity/data-access/widgets';
import { type RenderedRoomSurface } from '../rooms/room-surface-lifecycle';
import { RoomCallButtonComponent } from './room-call-button/room-call-button.component';
import { roomsTranslator } from '../shared/rooms-translator';
import { escapeHtml, linkifyMessageText } from '@trinity/util/matrix';
import {
  MatrixLinkDirective,
  type MatrixLinkClick,
} from '../matrix-link/matrix-link.directive';

/** A user intent raised from the room header; the page decides what it does. */
export type RoomHeaderAction =
  | { type: 'back' }
  | { type: 'call'; video: boolean; legacy?: true }
  /** Open the room's Jitsi conference in the browser, at the address the menu showed. */
  | { type: 'jitsi'; url: string }
  | { type: 'threads' }
  | { type: 'pinned' }
  | { type: 'media' }
  | { type: 'members' }
  /** Open the search panel: the icon button, or the inline field gaining text. */
  | { type: 'search' }
  | { type: 'invite' }
  | { type: 'settings' }
  | { type: 'jump-to-date' }
  | { type: 'export' }
  | { type: 'report' }
  | { type: 'system-status' }
  /** Open the Needs attention list, offered instead of System status while it has items. */
  | { type: 'attention' };

/** The identity the shell is acting as, shown only while accounts are mixed. */
export interface RoomHeaderActingAs {
  readonly userId: string;
  readonly name: string;
  readonly initial: string;
  readonly avatarMxc: string | null;
}

/**
 * The open room's toolbar: back, title (avatar, lock, acting-as chip, topic popover), the
 * panel toggles, inline search and the overflow menu. It renders the shell's page header, so
 * the title stays projected into that header's single `<h1>`.
 */
@Component({
  selector: 'trn-room-header',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('rooms')],
  imports: [
    TranslocoDirective,
    NgTemplateOutlet,
    TrnInput,
    MatrixLinkDirective,
    PageHeaderComponent,
    TrnButton,
    TrnActionAvailability,
    TrnDropdownMenu,
    TrnDropdownMenuItem,
    TrnDropdownMenuSeparator,
    TrnDropdownMenuTrigger,
    TrnTooltip,
    TrnIconComponent,
    AvatarComponent,
    RoomCallButtonComponent,
  ],
  templateUrl: './room-header.component.html',
  styleUrl: './room-header.component.scss',
})
export class RoomHeaderComponent {
  private readonly translate = roomsTranslator();
  private readonly searchField =
    viewChild<ElementRef<HTMLInputElement>>('searchField');

  readonly room = input<RoomSummary | null>(null);
  /** A linked room the client has not synced yet: no name, no room actions. */
  readonly loading = input(false);
  /** Below md: the topic is dropped and the back button is shown. */
  readonly compact = input(false);
  /** Unset reads "Back to rooms". */
  readonly backLabel = input<string>();
  readonly actingAs = input<RoomHeaderActingAs | null>(null);
  /** Kind of the surface open in the right-hand slot, for the pressed toggles. */
  readonly surfaceKind = input<RenderedRoomSurface['kind'] | null>(null);
  readonly pinnedCount = input(0);
  readonly invitePermission = input<{
    readonly available: boolean;
    readonly reason: string | null;
  }>({
    available: false,
    reason: null,
  });
  readonly systemStatusProblems = input(false);
  /** Notices waiting in Needs attention; above zero the System status item opens them. */
  readonly attentionCount = input(0);
  protected readonly attentionTitle = computed(() =>
    this.translate()('rooms.attention.title'),
  );
  /** People in the room's call right now; above zero the button offers to join. */
  readonly callParticipants = input(0);
  readonly callAvailable = input(true);
  /** The conference of the room's Jitsi widget, offered beside the room's own call. */
  readonly jitsi = input<JitsiJoin | null>(null);
  /** This room's call is running here, where Element Call has its own controls. */
  readonly inCall = input(false);
  /** Whether this account's server may still take room reports. */
  readonly canReport = input(false);
  /** Shared by the header field and the search panel's own field. */
  readonly searchQuery = model('');

  readonly action = output<RoomHeaderAction>();
  /** A `matrix.to` link in the topic, to route as a message's permalink would be. */
  readonly matrixLink = output<MatrixLinkClick>();

  protected readonly legacyCallAvailable = computed(
    () => this.room()?.memberCount === 2,
  );

  /**
   * The full topic as HTML, linkified as a plain-text message body is: an external link opens
   * in a new tab with no opener, and a `matrix.to` permalink stays in Trinity. Text is escaped
   * first (Angular's sanitiser keeps `target` and `rel`).
   */
  protected readonly topicHtml = computed(() => {
    const topic = this.room()?.topic ?? '';
    return linkifyMessageText(topic) ?? escapeHtml(topic);
  });

  /** Route a topic permalink, and close the topic so it does not linger over the room it opens. */
  protected onTopicLink(click: MatrixLinkClick, popover: HTMLElement): void {
    popover.hidePopover?.();
    this.matrixLink.emit(click);
  }

  focusSearch(): void {
    this.searchField()?.nativeElement.focus();
  }

  protected onSearchInput(value: string): void {
    this.searchQuery.set(value);
    if (value && this.surfaceKind() !== 'search') {
      this.action.emit({ type: 'search' });
    }
  }

  protected clearSearch(event: Event): void {
    const field = event.target as HTMLInputElement;
    // Escape that clears text stops there; in an empty field it reaches the page.
    if (field.value) event.stopPropagation();
    this.searchQuery.set('');
    field.blur();
  }
}
