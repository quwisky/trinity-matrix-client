import { Injectable, inject } from '@angular/core';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { newContentOf } from '@trinity/util/matrix';
import { EventType, MatrixEvent, MsgType, RelationType } from 'matrix-js-sdk';
import { Observable, catchError, defer, forkJoin, map, of } from 'rxjs';
import {
  PAGE_SIZE,
  nextPage,
  type AdminPage,
  type RawNextPage,
} from './admin-page.model';
import { collapseSpace, formattedText } from './formatted-text';
import { ServerAdminError } from './server-admin-error';
import { ServerAdminRequests } from './server-admin-requests.service';
import { visibleName } from './visible-name';

export type ReportKind = 'message' | 'person';

export interface MessageReport {
  readonly id: number;
  /** In milliseconds; null when the server doesn't say. */
  readonly receivedAt: number | null;
  readonly roomId: string;
  readonly eventId: string;
  readonly roomName: string | null;
  /** Null when the server no longer has the message. */
  readonly senderId: string | null;
  readonly reporterId: string;
  readonly reason: string | null;
}

export interface PersonReport {
  readonly id: number;
  /** In milliseconds; null when the server doesn't say. */
  readonly receivedAt: number | null;
  readonly userId: string;
  readonly reporterId: string;
  readonly reason: string | null;
}

/** What can be shown of a reported message without opening the room. */
export type ReportedContent =
  | {
      readonly kind: 'text';
      readonly text: string;
      /** See {@link formattedText}. */
      readonly formatted: string | null;
      /** Whether the reported event is itself an edit; this is then what it changes to. */
      readonly isEdit: boolean;
      /** What an app that doesn't know edits shows instead of an edit, when that differs. */
      readonly outer: string | null;
    }
  | {
      readonly kind: 'media';
      readonly name: string;
      readonly caption: string | null;
      /** See {@link formattedText}. */
      readonly formatted: string | null;
      readonly isEdit: boolean;
      readonly outer: string | null;
    }
  | { readonly kind: 'other'; readonly eventType: string }
  | { readonly kind: 'encrypted' }
  | { readonly kind: 'gone' };

type ReportedMessage = Extract<
  ReportedContent,
  { readonly kind: 'text' | 'media' }
>;

interface RawMessageReport {
  readonly id: number;
  readonly received_ts?: unknown;
  readonly room_id: string;
  readonly event_id: string;
  readonly name?: string | null;
  readonly sender?: string | null;
  readonly user_id: string;
  readonly reason?: string | null;
  /** Only in the answer about one report. */
  readonly event_json?: RawEvent | null;
}

interface RawPersonReport {
  readonly id: number;
  readonly received_ts?: unknown;
  readonly target_user_id: string;
  readonly user_id: string;
  readonly reason?: string | null;
}

interface RawEvent {
  readonly type: string;
  /** Only in a state event. */
  readonly state_key?: string;
  /** Written by the sender, so nothing in it can be relied on. */
  readonly content?: Readonly<Record<string, unknown>> | null;
}

const REPORT_PATHS: Record<ReportKind, string> = {
  message: '/v1/event_reports',
  person: '/v1/user_reports',
};

const EVENT_ID = /^\$\S{1,254}$/;

const MEDIA_TYPES: readonly unknown[] = [
  MsgType.Image,
  MsgType.Video,
  MsgType.Audio,
  MsgType.File,
];

/** The reports a homeserver holds, newest first. Every command is cold. */
@Injectable({ providedIn: 'root' })
export class ServerAdminReportsService {
  private readonly requests = inject(ServerAdminRequests);
  private readonly matrix = inject(MatrixClientService);

  messageReports(
    accountId: string,
    from: string | null,
  ): Observable<AdminPage<MessageReport>> {
    return this.requests
      .get<
        RawNextPage & { readonly event_reports: readonly RawMessageReport[] }
      >(accountId, REPORT_PATHS.message, pageQuery(from))
      .pipe(
        map((page) => ({
          items: page.event_reports.map(toMessageReport),
          next: nextPage(page),
        })),
      );
  }

  personReports(
    accountId: string,
    from: string | null,
  ): Observable<AdminPage<PersonReport>> {
    return this.requests
      .get<RawNextPage & { readonly user_reports: readonly RawPersonReport[] }>(
        accountId,
        REPORT_PATHS.person,
        pageQuery(from),
      )
      .pipe(
        map((page) => ({
          items: page.user_reports.map(toPersonReport),
          next: nextPage(page),
        })),
      );
  }

  /**
   * `messageId` is the message to open: the edited one for an edit, which has no place of its own
   * in a room. `joined`: whether the account is in the room, and so can open the message there.
   */
  messageReport(
    accountId: string,
    id: number,
  ): Observable<{
    report: MessageReport;
    messageId: string;
    content: ReportedContent;
    joined: boolean;
  }> {
    return forkJoin([
      this.requests.get<RawMessageReport>(
        accountId,
        `${REPORT_PATHS.message}/${id}`,
      ),
      this.joinedRooms(accountId),
    ]).pipe(
      map(([raw, joinedRooms]) => ({
        report: toMessageReport(raw),
        messageId: editedMessageId(raw.event_json) ?? raw.event_id,
        content: toReportedContent(raw.event_json),
        joined: joinedRooms.includes(raw.room_id),
      })),
    );
  }

  personReport(accountId: string, id: number): Observable<PersonReport> {
    return this.requests
      .get<RawPersonReport>(accountId, `${REPORT_PATHS.person}/${id}`)
      .pipe(map(toPersonReport));
  }

  /** Delete the report from the server. */
  dismiss(accountId: string, kind: ReportKind, id: number): Observable<void> {
    return this.requests
      .send(accountId, 'DELETE', `${REPORT_PATHS[kind]}/${id}`)
      .pipe(map(() => undefined));
  }

  /**
   * Asked of the server, because a room may not have synced yet. None when it can't say: the
   * report is worth showing without a way into its room.
   */
  private joinedRooms(accountId: string): Observable<readonly string[]> {
    return defer(() => {
      const client = this.matrix.clientFor(accountId);
      if (!client) throw new ServerAdminError('not-signed-in');
      return client.getJoinedRooms();
    }).pipe(
      map(({ joined_rooms }) => joined_rooms),
      catchError(() => of([])),
    );
  }
}

function pageQuery(from: string | null) {
  return { limit: PAGE_SIZE, dir: 'b', ...(from !== null && { from }) };
}

function toMessageReport(raw: RawMessageReport): MessageReport {
  return {
    id: raw.id,
    receivedAt: toTime(raw.received_ts),
    roomId: raw.room_id,
    eventId: raw.event_id,
    roomName: visibleName(raw.name),
    senderId: raw.sender ?? null,
    reporterId: raw.user_id,
    reason: raw.reason || null,
  };
}

function toPersonReport(raw: RawPersonReport): PersonReport {
  return {
    id: raw.id,
    receivedAt: toTime(raw.received_ts),
    userId: raw.target_user_id,
    reporterId: raw.user_id,
    reason: raw.reason || null,
  };
}

function toReportedContent(event?: RawEvent | null): ReportedContent {
  const content = event?.content;
  // The server empties a deleted message only after some days; until then it sends the original.
  if (!content || !Object.keys(content).length) return { kind: 'gone' };
  if (event.type === EventType.RoomMessageEncrypted) {
    return { kind: 'encrypted' };
  }
  const message =
    event.type === EventType.RoomMessage
      ? (readEdit(event) ?? readMessage(content))
      : null;
  return message ?? { kind: 'other', eventType: event.type };
}

/** What an edit changes its message to; null when that can't be read, or this isn't an edit. */
function readEdit(event: RawEvent): ReportedMessage | null {
  const edit = asEdit(event);
  const newContent = edit && newContentOf(edit);
  const message = newContent && readMessage(newContent);
  if (!message) return null;
  const isBlank =
    message.kind === 'text' && !message.text.trim() && !message.formatted;
  return isBlank
    ? null
    : {
        ...message,
        isEdit: true,
        outer: outerText(event.content ?? {}, message),
      };
}

function readMessage(
  message: Readonly<Record<string, unknown>>,
): ReportedMessage | null {
  const { msgtype, body, filename } = message;
  const formatted = formattedText(message);
  const notAnEdit = { isEdit: false, outer: null };
  if (MEDIA_TYPES.includes(msgtype)) {
    const name = typeof filename === 'string' ? filename : body;
    // With a filename, the body is the caption.
    const caption = typeof body === 'string' && body !== name ? body : null;
    if (typeof name === 'string') {
      return { kind: 'media', name, caption, formatted, ...notAnEdit };
    }
  }
  const text = typeof body === 'string' ? body : '';
  return text === body || formatted !== null
    ? { kind: 'text', text, formatted, ...notAnEdit }
    : null;
}

/** The text of an edit's own content, without what `shown` says too, also after the usual `*`. */
function outerText(
  content: Readonly<Record<string, unknown>>,
  shown: ReportedMessage,
): string | null {
  const known = new Set(
    [
      ...(shown.kind === 'media' ? [shown.name, shown.caption] : [shown.text]),
      shown.formatted,
    ].flatMap((text) => {
      const same = collapseSpace(text ?? '');
      return [same, `* ${same}`.trim()];
    }),
  );
  const texts = [content['body'], formattedText(content)].filter(
    (text) =>
      typeof text === 'string' &&
      text.trim() !== '' &&
      !known.has(collapseSpace(text)),
  );
  return texts.join('\n') || null;
}

/** The event when it is an edit, also an encrypted one: its relation is never encrypted. */
function asEdit({ content, state_key }: RawEvent): MatrixEvent | null {
  const event = new MatrixEvent({ content: content ?? {}, state_key });
  return event.isRelation(RelationType.Replace) ? event : null;
}

function editedMessageId(event?: RawEvent | null): string | null {
  const id: unknown = event && asEdit(event)?.getRelation()?.event_id;
  return typeof id === 'string' && EVENT_ID.test(id) ? id : null;
}

/** Null unless it is a time that can be shown. */
function toTime(value: unknown): number | null {
  const isTime =
    typeof value === 'number' &&
    value > 0 &&
    !Number.isNaN(new Date(value).getTime());
  return isTime ? value : null;
}
