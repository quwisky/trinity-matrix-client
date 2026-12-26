import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  output,
  signal,
  untracked,
} from '@angular/core';
import { provideTranslocoScope, TranslocoDirective } from '@jsverse/transloco';
import { WorkspaceNavigationService } from '@trinity/application/workspace';
import { TrnButton } from '@trinity/components/controls';
import { TrnIconComponent } from '@trinity/components/foundations';
import { BannerComponent } from '@trinity/components/generic-content';
import {
  RoomMembersService,
  type MemberSummary,
} from '@trinity/data-access/room-administration';
import { RoomLibraryService } from '@trinity/data-access/room-library';
import { ConversationRuntime } from '@trinity/data-access/timeline';
import { TrustUsersService } from '@trinity/data-access/trust';
import { roomsTranslator } from '../shared/rooms-translator';

interface UnsignedSessions {
  readonly member: MemberSummary;
  readonly deviceIds: readonly string[];
}

const sessionKey = (userId: string, deviceId: string): string =>
  JSON.stringify([userId, deviceId]);

/**
 * Room banner naming whose sessions Trinity keeps message and call keys from: sessions that
 * you, or a member you verified, never signed. Your own come first, as only you can act on them.
 */
@Component({
  selector: 'trn-unsigned-sessions-banner',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [provideTranslocoScope('roomSettings')],
  imports: [TranslocoDirective, BannerComponent, TrnButton, TrnIconComponent],
  templateUrl: './unsigned-sessions-banner.component.html',
})
export class UnsignedSessionsBannerComponent {
  private readonly runtime = inject(ConversationRuntime);
  private readonly workspace = inject(WorkspaceNavigationService);
  private readonly rooms = inject(RoomLibraryService);
  private readonly members = inject(RoomMembersService);
  private readonly trustUsers = inject(TrustUsersService);
  private readonly translate = roomsTranslator('roomSettings');

  /** The sessions the person has hidden, until Trinity restarts. */
  private readonly hidden = signal<ReadonlySet<string>>(new Set());

  /** People of the open encrypted room whose identity this Account verified, itself included. */
  private readonly verified = computed((): readonly MemberSummary[] => {
    const key = this.runtime.focused()?.key;
    if (!key || key.accountId !== this.workspace.activeAccountId()) return [];
    const room = this.rooms.rooms().find((r) => r.id === key.roomId);
    if (!room?.encrypted) return [];
    return [
      ...this.members.membersFor(key.roomId)(),
      ...this.members.invitedFor(key.roomId)(),
    ].filter(
      // untracked: the service may settle its signal synchronously, which a computed forbids.
      ({ userId }) =>
        untracked(() => this.trustUsers.userTrust(userId))() === 'verified',
    );
  });

  /** The room list changes with every message; the same people keep their session lists. */
  private readonly verifiedIds = computed(
    () => this.verified().map(({ userId }) => userId),
    { equal: (a, b) => a.join() === b.join() },
  );

  private readonly unsigned = computed((): readonly UnsignedSessions[] =>
    this.verified().flatMap((member) => {
      const sessions = untracked(() =>
        this.trustUsers.userSessions(member.userId),
      )();
      if (sessions?.kind !== 'checked') return [];
      const deviceIds = sessions.sessions
        .filter((session) => !session.verified)
        .map((session) => session.deviceId)
        .filter((id) => !this.hidden().has(sessionKey(member.userId, id)));
      return deviceIds.length > 0 ? [{ member, deviceIds }] : [];
    }),
  );

  protected readonly own = computed(() =>
    this.unsigned().find(
      ({ member }) => member.userId === this.workspace.activeAccountId(),
    ),
  );
  protected readonly onlyMember = computed(() => {
    const [only, ...others] = this.unsigned();
    return others.length === 0 ? only?.member : undefined;
  });

  protected readonly message = computed(() => {
    const unsigned = this.unsigned();
    const [first] = unsigned;
    if (!first) return '';
    const own = this.own();
    if (own) {
      return this.translate()('roomSettings.unsignedSessions.own', {
        count: own.deviceIds.length,
      });
    }
    return unsigned.length === 1
      ? this.translate()('roomSettings.unsignedSessions.person', {
          name: first.member.roomDisplayName,
          count: first.deviceIds.length,
        })
      : this.translate()('roomSettings.unsignedSessions.people', {
          count: unsigned.length,
        });
  });

  readonly reviewOwnSessions = output<void>();
  readonly viewMember = output<MemberSummary>();

  constructor() {
    effect((onCleanup) => {
      const releases = this.verifiedIds().map((userId) =>
        untracked(() => this.trustUsers.retainUserSessions(userId)),
      );
      onCleanup(() => releases.forEach((release) => release()));
    });
  }

  /** Hide the sessions the message counts: a new one brings the notice back. */
  protected hide(): void {
    const own = this.own();
    const named = (own ? [own] : this.unsigned()).flatMap(
      ({ member, deviceIds }) =>
        deviceIds.map((id) => sessionKey(member.userId, id)),
    );
    this.hidden.update((hidden) => new Set([...hidden, ...named]));
  }
}
