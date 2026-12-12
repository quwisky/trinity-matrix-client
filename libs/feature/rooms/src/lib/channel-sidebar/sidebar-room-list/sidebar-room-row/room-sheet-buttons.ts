import type { ActionSheetButton } from '@trinity/components/overlay';
import type { RoomNotifyMode } from '@trinity/data-access/notifications';
import type { RoomSummary } from '@trinity/data-access/room-library';
import type { RoomsTranslate } from '../../../shared/rooms-translator';
import type { SidebarRoomAction } from './sidebar-room-row.component';

export interface RoomSheetContext {
  readonly room: RoomSummary;
  readonly active: boolean;
  readonly mode: RoomNotifyMode | 'mixed';
  readonly canReport: boolean;
  readonly spaceActive: boolean;
  readonly canCurate: boolean;
  readonly curateReason: string | null;
  readonly emit: (action: SidebarRoomAction) => void;
  readonly translate: RoomsTranslate;
}

const NOTIFY_CHOICES = [
  ['all', 'rooms.sidebar.row.sheetNotifyAll', 'bell'],
  ['mentions', 'rooms.sidebar.row.notifyMentions', 'bell-off'],
  ['mute', 'rooms.sidebar.row.notifyMute', 'bell-off'],
] as const;

/** The kebab menu's actions as sheet rows; the Notifications submenu is flattened, minus the mode already set. */
export function roomSheetButtons(c: RoomSheetContext): ActionSheetButton[] {
  const { room, emit, translate } = c;
  const act =
    (kind: Extract<SidebarRoomAction, { room: unknown }>['kind']) => () =>
      emit({ kind, room } as SidebarRoomAction);
  const buttons: ActionSheetButton[] = [
    {
      text: translate(
        room.favourite
          ? 'rooms.sidebar.row.unfavourite'
          : 'rooms.sidebar.row.favourite',
      ),
      icon: 'star',
      testId: 'sheet-room-favourite',
      handler: act('favourite'),
    },
    {
      text: translate(
        room.lowPriority
          ? 'rooms.sidebar.row.restore'
          : 'rooms.sidebar.row.lowPriority',
      ),
      icon: 'arrow-down-wide-narrow',
      testId: 'sheet-room-low-priority',
      handler: act('low-priority'),
    },
  ];
  if (room.hasUnread) {
    buttons.push({
      text: translate('rooms.sidebar.row.markRead'),
      icon: 'check-check',
      testId: 'sheet-room-mark-read',
      handler: act('mark-read'),
    });
  } else if (!c.active) {
    buttons.push({
      text: translate('rooms.sidebar.row.markUnread'),
      icon: 'mail-open',
      testId: 'sheet-room-mark-unread',
      handler: act('mark-unread'),
    });
  }
  const notify = buttons.length;
  for (const [mode, textKey, icon] of NOTIFY_CHOICES) {
    if (mode === c.mode) continue;
    buttons.push({
      text: translate(textKey),
      icon,
      cardBefore: buttons.length === notify,
      testId: `sheet-room-notify-${mode}`,
      handler: () => emit({ kind: 'notify', room, mode }),
    });
  }
  // Removing, reporting and leaving make the last group.
  const leaving = buttons.length;
  // The kebab explains a refusal in a tooltip; a sheet row has no hint, so the reason goes in the label, and a row that cannot say why is left out.
  if (c.spaceActive && (c.canCurate || c.curateReason)) {
    buttons.push({
      text: c.canCurate
        ? translate('rooms.sidebar.row.remove')
        : translate('rooms.sidebar.row.removeRefused', {
            reason: c.curateReason,
          }),
      icon: 'circle-minus',
      variant: 'danger',
      disabled: !c.canCurate,
      separatorBefore: true,
      testId: 'sheet-room-remove',
      handler: act('remove'),
    });
  }
  if (c.canReport) {
    buttons.push({
      text: translate('rooms.sidebar.row.report'),
      icon: 'flag',
      testId: 'sheet-room-report',
      handler: act('report'),
    });
  }
  buttons.push(
    {
      text: translate('rooms.sidebar.row.leave'),
      icon: 'log-out',
      variant: 'danger',
      testId: 'sheet-room-leave',
      handler: act('leave'),
    },
    { text: translate('rooms.sidebar.row.cancel'), role: 'cancel' },
  );
  buttons[leaving] = { ...buttons[leaving], cardBefore: true };
  return buttons;
}
