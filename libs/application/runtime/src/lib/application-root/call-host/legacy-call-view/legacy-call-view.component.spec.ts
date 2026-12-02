import { signal } from '@angular/core';
import { provideTrnIcons } from '@trinity/components/foundations';
import type { LegacyCall } from '@trinity/data-access/calls';
import { render, screen } from '@trinity/testing';
import { describe, expect, it, vi } from 'vitest';
import { LegacyCallViewComponent } from './legacy-call-view.component';

function fakeCall(video: boolean) {
  const micMuted = signal(false);
  const remote = { getVideoTracks: () => [{}] } as unknown as MediaStream;
  const call = {
    video,
    state: signal('connected'),
    remoteStream: signal<MediaStream | null>(remote),
    localStream: signal<MediaStream | null>(null),
    micMuted,
    cameraOff: signal(false),
    setMicMuted: vi.fn((muted: boolean) => micMuted.set(muted)),
    setCameraOff: vi.fn(),
    hangUp: vi.fn(),
  };
  return { call: call as unknown as LegacyCall, fake: call, remote };
}

async function build(video: boolean) {
  const { call, fake, remote } = fakeCall(video);
  const result = await render(LegacyCallViewComponent, {
    providers: [provideTrnIcons()],
    inputs: { call, name: 'Alice' },
  });
  return { ...result, fake, remote };
}

describe('LegacyCallViewComponent', () => {
  it('binds the remote stream to the video', async () => {
    const { container, remote } = await build(true);
    const video = (container as HTMLElement).querySelector('video');
    expect(video?.srcObject).toBe(remote);
  });

  it('toggles the microphone', async () => {
    const { fake, fixture } = await build(true);
    screen.getByRole('button', { name: 'Mute microphone' }).click();
    fixture.detectChanges();

    expect(fake.setMicMuted).toHaveBeenCalledWith(true);
    const button = screen.getByRole('button', { name: 'Unmute microphone' });
    expect(button.getAttribute('aria-pressed')).toBe('true');
  });

  it('hides the camera control on a voice call', async () => {
    await build(false);
    expect(
      screen.queryByRole('button', { name: 'Turn camera off' }),
    ).toBeNull();
    expect(screen.getByRole('button', { name: 'Hang up' })).toBeTruthy();
  });
});
