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
import { formattedText } from './formatted-text';
import { ServerAdminError } from './server-admin-error';
import { ServerAdminRequests } from './server-admin-requests.service';
import { visibleName } from './visible-name';

export type ReportKind = 'message' | 'person';

export interface MessageReport {
  readonly id: number;
  /** In milliseconds. */
  readonly receivedAt: number;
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
  /** In milliseconds. */
  readonly receivedAt: number;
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
    }
  | {
      readonly kind: 'media';
      readonly name: string;
      readonly caption: string | null;
      /** See {@link formattedText}. */
      readonly formatted: string | null;
      readonly isEdit: boolean;
    }
  | { readonly kind: 'other'; readonly eventType: string }
  | { readonly kind: 'encrypted' }
  | { readonly kind: 'gone' };

interface RawMessageReport {
  readonly id: number;
  readonly received_ts: number;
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
  readonly received_ts: number;
  readonly target_user_id: string;
  readonly user_id: string;
  readonly reason?: string | null;
}

interface RawEvent {
  readonly type: string;
  /** Written by the sender, so nothing in it can be relied on. */
  readonly content?: Readonly<Record<string, unknown>> | null;
}

const REPORT_PATHS: Record<ReportKind, string> = {
  message: '/v1/event_reports',
  person: '/v1/user_reports',
};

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

  /** `joined`: whether the account is in the room, and so can open the message there. */
  messageReport(
    accountId: string,
    id: number,
  ): Observable<{
    report: MessageReport;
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
    receivedAt: raw.received_ts,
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
    receivedAt: raw.received_ts,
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
  if (event.type === EventType.RoomMessage) {
    const newContent = editedContent(content);
    const isEdit = newContent !== null;
    const message = newContent ?? content;
    const { msgtype, body, filename } = message;
    const formatted = formattedText(message);
    if (MEDIA_TYPES.includes(msgtype)) {
      const name = typeof filename === 'string' ? filename : body;
      // With a filename, the body is the caption.
      const caption = typeof body === 'string' && body !== name ? body : null;
      if (typeof name === 'string') {
        return { kind: 'media', name, caption, formatted, isEdit };
      }
    }
    const text = typeof body === 'string' ? body : '';
    if (text === body || formatted !== null) {
      return { kind: 'text', text, formatted, isEdit };
    }
  }
  return { kind: 'other', eventType: event.type };
}

/** What an edit changes its message to, or null when the event isn't an edit. */
function editedContent(
  content: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> | null {
  const event = new MatrixEvent({ content });
  return event.isRelation(RelationType.Replace) ? newContentOf(event) : null;
}
