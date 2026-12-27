import type { Observable } from 'rxjs';

export interface RawCallEvent {
  type: string;
  event_id: string;
  room_id: string;
  sender: string;
  origin_server_ts: number;
  content: Record<string, unknown>;
  state_key?: string;
  unsigned?: Record<string, unknown>;
}

export interface CallToDevice {
  type: string;
  sender: string;
  content: Record<string, unknown>;
  encrypted: boolean;
}

export type DelayedEventAction = 'cancel' | 'restart' | 'send';

export interface CallTransport {
  readonly roomId: string;
  readonly userId: string;
  readonly deviceId: string;
  readonly homeserverUrl: string;
  sendEvent(
    type: string,
    content: unknown,
    stateKey?: string,
  ): Promise<{ eventId: string }>;
  sendDelayedEvent(
    delay: { delayMs?: number; parentDelayId?: string },
    type: string,
    content: unknown,
    stateKey?: string,
  ): Promise<{ delayId?: string; eventId?: string }>;
  updateDelayedEvent(
    delayId: string,
    action: DelayedEventAction,
  ): Promise<void>;
  sendStickyEvent(
    durationMs: number,
    type: string,
    content: unknown,
  ): Promise<{ eventId: string }>;
  sendDelayedStickyEvent(
    delay: { delayMs?: number; parentDelayId?: string },
    durationMs: number,
    type: string,
    content: unknown,
  ): Promise<{ delayId?: string; eventId?: string }>;
  sendToDevice(
    type: string,
    encrypted: boolean,
    messages: Record<string, Record<string, unknown>>,
  ): Promise<void>;
  readState(type: string, stateKey?: string): RawCallEvent[];
  /** Newest first; `limit` 0 means no limit. */
  readTimeline(type: string, limit: number): RawCallEvent[];
  readStickyEvents(): RawCallEvent[];
  /** The call memberships, state and sticky, of people who have not left the room. */
  readCallMembers(): RawCallEvent[];
  readRelations(
    eventId: string,
    opts: {
      relType?: string;
      eventType?: string;
      from?: string;
      limit?: number;
      direction?: 'f' | 'b';
    },
  ): Promise<{ chunk: RawCallEvent[]; nextBatch?: string; prevBatch?: string }>;
  openIdToken(): Promise<{
    access_token: string;
    token_type: string;
    matrix_server_name: string;
    expires_in: number;
  }>;
  /** The endpoint's `rtc_transports`; `undefined` when the server lacks the endpoint. */
  advertisedRtcTransports(): Promise<unknown[] | undefined>;
  /** The endpoint's list, else the server name's well-known foci. */
  rtcTransports(): Promise<unknown[]>;
  livekitToken(body: Record<string, unknown>): Promise<{ jwt: string }>;
  delegateLivekitDelayedLeave(body: Record<string, unknown>): Promise<void>;
  /** Decrypted timeline and state events of `roomId`. */
  roomEvents(): Observable<RawCallEvent>;
  /** Emits when the room's sticky events are added, replaced or expire. */
  stickyUpdates(): Observable<void>;
  /** Emits when the room membership of someone with a call membership may have changed. */
  callerUpdates(): Observable<void>;
  /** Decrypted, all types; the runtime filters. */
  toDevice(): Observable<CallToDevice>;
}
