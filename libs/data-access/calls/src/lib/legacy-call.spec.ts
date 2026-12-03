import { EventEmitter } from 'node:events';
import type { MatrixCall } from 'matrix-js-sdk/lib/webrtc/call.js';
import { describe, expect, it, vi } from 'vitest';
import { LegacyCall } from './legacy-call';

class FakeCall extends EventEmitter {
  roomId = '!r:hs';
  type = 'voice';
  state = 'ringing';
  hangupReason?: string;
  hangupParty?: string;
  direction = 'inbound';
  remoteUsermediaFeed?: { stream: MediaStream };
  localUsermediaFeed?: { stream: MediaStream };
  micMuted = false;
  videoMuted = false;
  answer = vi.fn(async () => undefined);
  reject = vi.fn();
  hangup = vi.fn();
  opponentVersion: number | string = 1;
  sendVoipEvent = vi.fn(async () => undefined);
  setMicrophoneMuted = vi.fn(async (muted: boolean) => (this.micMuted = muted));
  setLocalVideoMuted = vi.fn(async (off: boolean) => (this.videoMuted = off));
  isMicrophoneMuted = () => this.micMuted;
  isLocalVideoMuted = () => this.videoMuted;
}

function setup() {
  const fake = new FakeCall();
  return { fake, call: new LegacyCall(fake as unknown as MatrixCall) };
}

describe('LegacyCall', () => {
  it('maps SDK states', () => {
    const { fake, call } = setup();

    fake.emit('state', 'connecting');
    expect(call.state()).toBe('connecting');
    fake.emit('state', 'connected');
    expect(call.state()).toBe('connected');
  });

  it('marks a call that errored as failed', () => {
    const { fake, call } = setup();

    fake.emit('error', new Error('no media'));
    fake.emit('state', 'ended');

    expect(call.state()).toBe('failed');
    expect(fake.listenerCount('state')).toBe(0);
  });

  it.each([
    ['invite_timeout', 'missed'],
    ['user_busy', 'declined'],
    ['answered_elsewhere', 'answered-elsewhere'],
    ['user_hangup', 'ended'],
  ])('reads the hangup reason %s', (reason, expected) => {
    const { fake, call } = setup();
    expect(call.endReason()).toBeNull();

    fake.hangupReason = reason;
    fake.emit('state', 'ended');

    expect(call.endReason()).toBe(expected);
  });

  it('reports an outgoing call the peer ended before answering as declined', () => {
    const { fake, call } = setup();
    fake.direction = 'outbound';

    fake.emit('state', 'invite_sent');
    // The SDK's reaction to `m.call.reject`, or a v0 peer's hangup.
    fake.hangupReason = 'user_hangup';
    fake.hangupParty = 'remote';
    fake.emit('state', 'ended');

    expect(call.endReason()).toBe('declined');
  });

  it.each(['connecting', 'connected'])(
    'reports an answered call the peer hung up while %s as ended',
    (state) => {
      const { fake, call } = setup();
      fake.direction = 'outbound';

      fake.emit('state', 'invite_sent');
      fake.emit('state', state);
      fake.hangupReason = 'user_hangup';
      fake.hangupParty = 'remote';
      fake.emit('state', 'ended');

      expect(call.endReason()).toBe('ended');
    },
  );

  it('reports a local reject as declined', () => {
    const { fake, call } = setup();

    call.reject();
    fake.hangupReason = 'user_hangup';
    fake.emit('state', 'ended');

    expect(call.endReason()).toBe('declined');
  });

  it('follows feed changes', () => {
    const { fake, call } = setup();
    const remote = {} as MediaStream;
    const local = {} as MediaStream;

    fake.remoteUsermediaFeed = { stream: remote };
    fake.localUsermediaFeed = { stream: local };
    fake.emit('feeds_changed');

    expect(call.remoteStream()).toBe(remote);
    expect(call.localStream()).toBe(local);
  });

  // The SDK's `type` reads the media: an outgoing video call is `voice` until its camera is on.
  it('becomes a video call once the call has video', () => {
    const { fake, call } = setup();
    expect(call.video()).toBe(false);

    fake.type = 'video';
    fake.emit('feeds_changed');

    expect(call.video()).toBe(true);
  });

  it('shows the mic as live when muting fails before local media', async () => {
    const { fake, call } = setup();
    fake.setMicrophoneMuted.mockRejectedValue(new Error('no stream'));

    call.setMicMuted(true);
    await vi.waitFor(() => expect(call.micMuted()).toBe(false));
  });

  it('fails a call whose answer could not be sent', () => {
    const { fake, call } = setup();
    fake.hangup.mockImplementation(() => fake.emit('state', 'ended'));

    call.answer(false);
    fake.emit('state', 'create_answer');
    // The SDK's reaction to a failed `m.call.answer` send.
    fake.state = 'ringing';
    fake.emit('state', 'ringing');
    fake.emit('error', new Error('send failed'));

    expect(fake.hangup).toHaveBeenCalledWith('user_hangup', false);
    expect(call.state()).toBe('failed');
  });

  it('tells the caller when no camera or mic can start for the answer', () => {
    const { fake, call } = setup();

    call.answer(false);
    fake.state = 'wait_local_media';
    fake.emit('state', 'wait_local_media');
    // The SDK's getUserMediaFailed: an error, then a local end it never sends.
    fake.emit('error', new Error('no media'));

    expect(fake.sendVoipEvent).toHaveBeenCalledWith('m.call.reject', {});
  });

  it('tells the caller when hanging up before the camera and mic start', () => {
    const { fake, call } = setup();
    fake.opponentVersion = 0;

    call.answer(false);
    fake.state = 'wait_local_media';
    call.hangUp();
    call.hangUp();

    expect(fake.sendVoipEvent).toHaveBeenCalledOnce();
    expect(fake.sendVoipEvent).toHaveBeenCalledWith('m.call.hangup', {});
    expect(call.state()).toBe('ended');
  });

  it('ends the SDK call only once its media arrives after hanging up early', () => {
    const { fake, call } = setup();

    call.answer(true);
    fake.state = 'wait_local_media';
    call.hangUp();
    // Ending it now would let the SDK's audio-only retry answer after the reject.
    expect(fake.hangup).not.toHaveBeenCalled();
    fake.emit('state', 'ringing');
    fake.emit('state', 'wait_local_media');
    fake.emit('state', 'create_answer');

    expect(fake.hangup).toHaveBeenCalledWith('user_hangup', false);
    expect(call.state()).toBe('ended');
  });

  it('tells the caller once when media fails after hanging up early', () => {
    const { fake, call } = setup();

    call.answer(false);
    fake.state = 'wait_local_media';
    call.hangUp();
    fake.emit('error', new Error('no media'));

    expect(fake.sendVoipEvent).toHaveBeenCalledOnce();
  });

  it('sends nothing extra when hanging up an outgoing call before media', () => {
    const { fake, call } = setup();
    fake.state = 'wait_local_media';

    call.hangUp();

    expect(fake.sendVoipEvent).not.toHaveBeenCalled();
  });

  it('keeps connecting while the SDK retries an answer without the camera', () => {
    const { fake, call } = setup();

    call.answer(true);
    fake.emit('state', 'wait_local_media');
    fake.state = 'ringing';
    fake.emit('state', 'ringing');
    fake.emit('state', 'wait_local_media');

    expect(fake.hangup).not.toHaveBeenCalled();
    expect(call.state()).toBe('connecting');
  });

  it('does not answer a call that is no longer ringing', () => {
    const { fake, call } = setup();
    fake.emit('state', 'ended');

    call.answer(false);

    expect(fake.answer).not.toHaveBeenCalled();
  });

  it('ends a call normally after an error once connected', () => {
    const { fake, call } = setup();

    fake.emit('state', 'connected');
    fake.emit('error', new Error('camera upgrade failed'));
    fake.emit('state', 'ended');

    expect(call.state()).toBe('ended');
  });

  it('forwards controls', async () => {
    const { fake, call } = setup();

    call.setMicMuted(true);
    call.setCameraOff(true);
    call.answer(false);
    call.hangUp();

    expect(fake.setMicrophoneMuted).toHaveBeenCalledWith(true);
    expect(fake.setLocalVideoMuted).toHaveBeenCalledWith(true);
    await vi.waitFor(() => expect(call.micMuted()).toBe(true));
    expect(call.cameraOff()).toBe(true);
    expect(fake.answer).toHaveBeenCalledWith(true, false);
    expect(fake.hangup).toHaveBeenCalledWith('user_hangup', false);
  });

  it('fails a glare call whose automatic answer could not be sent', () => {
    const { fake, call } = setup();
    const successor = new FakeCall();
    successor.hangup.mockImplementation(() => successor.emit('state', 'ended'));

    fake.emit('replaced', successor, fake);
    expect(call.state()).toBe('connecting');
    successor.emit('state', 'ringing');
    successor.emit('error', new Error('send failed'));

    expect(successor.hangup).toHaveBeenCalledWith('user_hangup', false);
    expect(call.state()).toBe('failed');
  });

  it('follows the successor call after glare replaces it', () => {
    const { fake, call } = setup();
    const successor = new FakeCall();
    successor.state = 'create_answer';

    fake.emit('replaced', successor, fake);
    fake.emit('state', 'ended');
    successor.emit('state', 'connected');

    expect(call.state()).toBe('connected');
    expect(call.endReason()).toBeNull();
    call.hangUp();
    expect(successor.hangup).toHaveBeenCalledWith('user_hangup', false);
    expect(fake.hangup).not.toHaveBeenCalled();
    expect(fake.listenerCount('state')).toBe(0);
  });
});
