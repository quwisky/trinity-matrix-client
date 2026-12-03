import { signal, type Signal } from '@angular/core';
import type {
  CallErrorCode,
  MatrixCall,
} from 'matrix-js-sdk/lib/webrtc/call.js';

export type LegacyCallState =
  'ringing' | 'connecting' | 'connected' | 'ended' | 'failed';

export type LegacyCallEndReason =
  'missed' | 'declined' | 'answered-elsewhere' | 'ended';

// SDK enum string values, spelled out because the webrtc module may only load lazily.
const STATES: Record<string, LegacyCallState> = {
  ringing: 'ringing',
  wait_local_media: 'connecting',
  create_offer: 'connecting',
  invite_sent: 'connecting',
  create_answer: 'connecting',
  connecting: 'connecting',
  connected: 'connected',
  ended: 'ended',
};

const END_REASONS: Record<string, LegacyCallEndReason> = {
  invite_timeout: 'missed',
  user_busy: 'declined',
  answered_elsewhere: 'answered-elsewhere',
};

const CALL_ERROR_USER_HANGUP = 'user_hangup' as CallErrorCode;

/** One SDK call exposed as signals. */
export class LegacyCall {
  private readonly _state = signal<LegacyCallState>('connecting');
  private readonly _remoteStream = signal<MediaStream | null>(null);
  private readonly _localStream = signal<MediaStream | null>(null);
  private readonly _micMuted = signal(false);
  private readonly _cameraOff = signal(false);
  private readonly _endReason = signal<LegacyCallEndReason | null>(null);
  private readonly _video = signal(false);
  // The SDK's typed emitter wants the CallEvent enum, which this file may not import.
  private bus!: {
    on(event: string, listener: (...args: never[]) => void): unknown;
    off(event: string, listener: (...args: never[]) => void): unknown;
  };
  private call!: MatrixCall;
  private errored = false;
  private rejected = false;
  private answered = false;
  private told = false;
  private sdkState = '';

  readonly roomId: string;
  /** From the call's media, so an outgoing video call turns true once its camera is on. */
  readonly video: Signal<boolean> = this._video;
  readonly state: Signal<LegacyCallState> = this._state;
  readonly remoteStream: Signal<MediaStream | null> = this._remoteStream;
  readonly localStream: Signal<MediaStream | null> = this._localStream;
  readonly micMuted: Signal<boolean> = this._micMuted;
  readonly cameraOff: Signal<boolean> = this._cameraOff;
  /** How the call ended, from `call.hangupReason`; null while live. */
  readonly endReason: Signal<LegacyCallEndReason | null> = this._endReason;

  private readonly onState = (state: string) => {
    this.readVideo();
    if (state !== 'ended') this.sdkState = state;
    // After answering, the SDK goes back to ringing to retry without a camera, or when the
    // answer failed to send (onError ends that one).
    if (state === 'ringing' && this.answered) {
      this._state.set('connecting');
      return;
    }
    if (state !== 'ended') {
      this._state.set(STATES[state] ?? 'connecting');
      return;
    }
    this._endReason.set(
      this.rejected || this.declinedByPeer()
        ? 'declined'
        : (END_REASONS[this.call.hangupReason ?? ''] ?? 'ended'),
    );
    this._state.set(this.errored ? 'failed' : 'ended');
    this.detach();
  };
  // Errors after connecting (a failed camera upgrade) don't stop the call.
  private readonly onError = () => {
    if (this._state() !== 'connected') this.errored = true;
    // No camera or mic: the SDK ends the call here without telling the caller.
    this.tellCallerIfUnsent();
    // A failed answer send leaves the SDK call ringing with no timeout.
    if (this.answered && (this.call.state as string) === 'ringing') {
      this.hangUp();
    }
  };
  private readonly onFeeds = () => {
    this.readVideo();
    this.readMute();
    this._remoteStream.set(this.call.remoteUsermediaFeed?.stream ?? null);
    this._localStream.set(this.call.localUsermediaFeed?.stream ?? null);
  };
  // Glare: the SDK answers the peer's call in place of ours and hangs ours up next.
  private readonly onReplaced = (successor: MatrixCall) => {
    this.answered = true;
    this.detach();
    this.attach(successor);
  };

  constructor(call: MatrixCall) {
    this.roomId = call.roomId;
    this.attach(call);
  }

  /** Only a ringing call: one that ended while queued must not open the camera and mic. */
  answer(video: boolean): void {
    if (this._state() !== 'ringing') return;
    this.answered = true;
    this.call.answer(true, video).catch(() => this.hangUp());
  }

  reject(): void {
    this.rejected = true;
    this.call.reject();
  }

  hangUp(): void {
    if (this.told) return;
    if (this.tellCallerIfUnsent()) {
      this.endBeforeMedia();
      return;
    }
    this.call.hangup(CALL_ERROR_USER_HANGUP, false);
  }

  // Before the camera and mic start the SDK can't mute, so show what it reports once done.
  setMicMuted(muted: boolean): void {
    this._micMuted.set(muted);
    this.call
      .setMicrophoneMuted(muted)
      .catch(() => undefined)
      .finally(() => this.readMute());
  }

  setCameraOff(off: boolean): void {
    this._cameraOff.set(off);
    this.call
      .setLocalVideoMuted(off)
      .catch(() => undefined)
      .finally(() => this.readMute());
  }

  private attach(call: MatrixCall): void {
    this.call = call;
    this.bus = call;
    this.sdkState = call.state as string;
    this._state.set(
      this.answered && (call.state as string) === 'ringing'
        ? 'connecting'
        : (STATES[call.state as string] ?? 'connecting'),
    );
    this.onFeeds();
    this.bus.on('state', this.onState);
    this.bus.on('error', this.onError);
    this.bus.on('feeds_changed', this.onFeeds);
    this.bus.on('replaced', this.onReplaced);
  }

  // A reject (or a v0 peer's hangup) of our unanswered call ends it as a remote hangup.
  private declinedByPeer(): boolean {
    return (
      this.sdkState === 'invite_sent' &&
      (this.call.hangupParty as string) === 'remote' &&
      this.call.hangupReason === CALL_ERROR_USER_HANGUP
    );
  }

  // An answer still waiting for the camera and mic: a media failure ends it without telling
  // the caller, and hangUp waits for that media before the SDK's own hangup goes out.
  private tellCallerIfUnsent(): boolean {
    if (
      this.told ||
      !this.answered ||
      (this.call.state as string) !== 'wait_local_media'
    ) {
      return false;
    }
    this.told = true;
    // Both members are private; reject() needs a ringing call. v0 peers only know hangup.
    const type =
      this.call['opponentVersion'] === 0 ? 'm.call.hangup' : 'm.call.reject';
    this.call['sendVoipEvent'](type, {}).catch(() => undefined);
    return true;
  }

  // Ending the SDK call now would let its audio-only retry still answer, and leave the
  // stream it gets running. End it once that media arrives; a media failure ends it.
  private endBeforeMedia(): void {
    this.detach();
    this._endReason.set('ended');
    this._state.set('ended');
    const call = this.call;
    const bus = this.bus;
    // An unheard `error` event would throw inside the SDK before it ends the call.
    const ignore = () => undefined;
    const finish = (state: string) => {
      if (state !== 'create_answer' && state !== 'ended') return;
      bus.off('state', finish);
      bus.off('error', ignore);
      call.hangup(CALL_ERROR_USER_HANGUP, false);
    };
    bus.on('state', finish);
    bus.on('error', ignore);
  }

  private readMute(): void {
    this._micMuted.set(this.call.isMicrophoneMuted());
    this._cameraOff.set(this.call.isLocalVideoMuted());
  }

  private readVideo(): void {
    this._video.set((this.call.type as string) === 'video');
  }

  private detach(): void {
    this.bus.off('state', this.onState);
    this.bus.off('error', this.onError);
    this.bus.off('feeds_changed', this.onFeeds);
    this.bus.off('replaced', this.onReplaced);
  }
}
