import {
  computed,
  DestroyRef,
  effect,
  inject,
  signal,
  type Signal,
} from '@angular/core';
import {
  takeUntilDestroyed,
  toObservable,
  toSignal,
} from '@angular/core/rxjs-interop';
import { TrnAlertService, TrnToastService } from '@trinity/components/overlay';
import { CallService } from '@trinity/data-access/calls';
import {
  resolveJitsiJoin,
  WidgetsService,
  type JitsiJoin,
} from '@trinity/data-access/widgets';
import { ExternalBrowserService } from '@trinity/platform-native';
import { filter, of, switchMap, type Observable } from 'rxjs';
import { injectRoomsTranslate } from '../shared/rooms-translator';
import { RootThemeObserver } from '../message-presentation/root-theme';
import { RoomShellNavigationService } from './room-shell-navigation.service';
import { RoomShellStore } from './room-shell-store';
import { RoomShellViewModel } from './room-shell-view-model';
import { type RenderedRoomSurface } from './room-surface-lifecycle';

/** The open room's call as the rooms page shows it: stage, docked card and starting one. */
export class RoomCallView {
  private readonly store = inject(RoomShellStore);
  private readonly translate = injectRoomsTranslate();
  private readonly vm = inject(RoomShellViewModel);
  private readonly nav = inject(RoomShellNavigationService);
  private readonly alert = inject(TrnAlertService);
  private readonly rootTheme = inject(RootThemeObserver);
  private readonly destroyRef = inject(DestroyRef);
  private readonly calls = inject(CallService);
  private readonly widgets = inject(WidgetsService);
  private readonly externalBrowser = inject(ExternalBrowserService);
  private readonly toast = inject(TrnToastService);

  constructor(
    private readonly mobileMasterDetail: Signal<boolean>,
    private readonly shownSurface: Signal<RenderedRoomSurface | null>,
  ) {
    effect((onCleanup) => {
      const room = this.openRoomCall();
      if (!room) return;
      this.widgets.connect(room);
      onCleanup(() => this.widgets.disconnect(room));
    });
  }

  /**
   * This room's call is running here, or a compatible call is saying how it ended; an ending or
   * failed one is not.
   */
  private readonly callLiveInOpenRoom = computed(() => {
    const call = this.calls.activeCall();
    return (
      call?.roomId === this.store.activeRoomId() &&
      (call.state === 'loading' ||
        call.state === 'joined' ||
        (call.kind === 'legacy' && call.state === 'ended'))
    );
  });

  /**
   * The call fills the conversation area only in its own room, while it runs, and not while a
   * panel page is on screen below md, sliding off included: the host's fixed frame would sit on
   * that page, and hiding `.chat-body` mid-slide would cancel the slide's `animationend`.
   */
  readonly callExpanded = computed(
    () =>
      this.callLiveInOpenRoom() &&
      !(this.mobileMasterDetail() && this.shownSurface()),
  );
  readonly inActiveCall = computed(
    () =>
      this.callLiveInOpenRoom() && this.calls.activeCall()?.state !== 'ended',
  );

  /** The docked card, wherever the room list is on screen and the call is not on its stage. */
  readonly callCardShown = computed(() => {
    const state = this.calls.activeCall()?.state;
    if (state !== 'loading' && state !== 'joined' && state !== 'failed')
      return false;
    // Below md the list and the room are separate pages: the stage is off screen on the list.
    return this.mobileMasterDetail()
      ? this.store.pane() !== 'conversation'
      : !this.callExpanded();
  });
  readonly callCardHeight = signal(0);

  /** Ids only, so a summary refreshed by unread or typing does not restart the watches. */
  private readonly openRoomCall = computed(
    () => {
      const room = this.vm.activeRoom();
      return room ? { accountId: room.accountId, roomId: room.id } : null;
    },
    {
      equal: (a, b) => a?.accountId === b?.accountId && a?.roomId === b?.roomId,
    },
  );
  private watchCall<T>(
    watch: (accountId: string, roomId: string) => Observable<T>,
    none: T,
  ): Signal<T> {
    return toSignal(
      toObservable(this.openRoomCall).pipe(
        switchMap((r) => (r ? watch(r.accountId, r.roomId) : of(none))),
      ),
      { initialValue: none },
    );
  }
  readonly callParticipants = this.watchCall(
    (a, r) => this.calls.participants(a, r),
    0,
  );
  readonly callAvailable = this.watchCall(
    (a, r) => this.calls.callAvailable(a, r),
    true,
  );

  /** The open room's Jitsi conference, preferring a widget Trinity can open over one it cannot. */
  readonly jitsiJoin = computed((): JitsiJoin | null => {
    const room = this.openRoomCall();
    if (!room) return null;
    const joins = this.widgets.widgetsFor(room)().map(resolveJitsiJoin);
    return (
      joins.find((join) => join?.kind === 'open') ??
      joins.find((join) => join !== null) ??
      null
    );
  });

  /** One call at a time: a call elsewhere is left only once the user agrees. */
  startCall(video: boolean, legacy?: true): void {
    const room = this.vm.activeRoom();
    if (!room) return;
    const active = this.calls.activeCall();
    const running =
      active &&
      active.state !== 'failed' &&
      active.state !== 'ending' &&
      active.state !== 'ended'
        ? active
        : null;
    // Already in this room's call: the frame is expanded here.
    if (running?.roomId === room.id) return;
    const start = () =>
      legacy
        ? this.calls.startLegacy(room.id, { video, roomName: room.name })
        : this.calls.start(room.id, {
            video,
            dm: !!room.directUserId,
            roomName: room.name,
            theme: this.rootTheme.key().startsWith('dark') ? 'dark' : 'light',
          });
    if (!running) return start();
    const callRoom =
      this.nav.knownRooms().find((known) => known.id === running.roomId)
        ?.name ?? this.translate('rooms.shell.anotherRoom');
    this.alert
      .confirm$({
        header: this.translate('rooms.shell.leaveCall', {
          room: callRoom,
        }),
        confirmText: this.translate('rooms.shell.leave'),
        cancelText: this.translate('rooms.shell.cancel'),
        variant: 'danger',
      })
      .pipe(filter(Boolean), takeUntilDestroyed(this.destroyRef))
      .subscribe(start);
  }

  /**
   * Opens the address the menu showed, not the widget as it is now: the room can change it
   * between the two. Jitsi runs outside Trinity, so it does not count as the one call here.
   */
  joinJitsi(url: string): void {
    this.externalBrowser
      .open(url)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((opened) => {
        if (!opened) {
          this.toast.show(this.translate('rooms.shell.jitsiFailed'), {
            duration: 4000,
            variant: 'danger',
          });
        }
      });
  }
}
