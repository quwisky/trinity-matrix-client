import { signal } from '@angular/core';
import { provideTrnIcons } from '@trinity/components/foundations';
import type { LegacyCall } from '@trinity/data-access/calls';
import { render, screen } from '@trinity/testing';
import { describe, expect, it, vi } from 'vitest';
import { LegacyCallViewComponent } from './legacy-call-view.component';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';

function fakeCall(video: boolean) {
  const micMuted = signal(false);
  const remote = { getVideoTracks: () => [{}] } as unknown as MediaStream;
  const call = {
    video: signal(video),
    state: signal('connected'),
    endReason: signal<string | null>(null),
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
    providers: [provideI18nTesting(), provideTrnIcons()],
    inputs: { call, name: 'Alice' },
  });
  return { ...result, fake, remote };
}

describe('LegacyCallViewComponent', () => {
  it('binds the remote stream to the video', async () => {
    const { container, remote } = await build(true);
    const video = (container as HTMLElement).querySelector<HTMLVideoElement>(
      '.legacy-call__remote',
    );
    expect(video?.srcObject).toBe(remote);
  });

  it('mutes the self-view so the microphone is not played back', async () => {
    const { container } = await build(true);
    const local = (container as HTMLElement).querySelector<HTMLVideoElement>(
      '.legacy-call__local',
    );
    expect(local?.muted).toBe(true);
  });

  it('announces whether the call has connected', async () => {
    const { fake, fixture } = await build(false);
    expect(screen.getByRole('status')).toHaveTextContent('Connected to Alice');

    fake.state.set('connecting');
    fixture.detectChanges();

    expect(screen.getByRole('status')).toHaveTextContent('Connecting to Alice');
  });

  it('says how the call ended', async () => {
    const { fake, fixture } = await build(false);

    fake.state.set('ended');
    fake.endReason.set('missed');
    fixture.detectChanges();

    expect(screen.getByRole('status')).toHaveTextContent('No answer');
    expect(
      screen.getByText('No answer', { selector: 'p[aria-hidden]' }),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Hang up' })).toBeNull();
  });

  it('leaves a failed call to the failure strip', async () => {
    const { fake, fixture } = await build(false);

    fake.state.set('failed');
    fake.endReason.set('ended');
    fixture.detectChanges();

    expect(screen.getByRole('status')).not.toHaveTextContent('Call ended');
  });

  it('asks its host to hang up', async () => {
    const { call, fake } = fakeCall(true);
    const hangUp = vi.fn();
    await render(LegacyCallViewComponent, {
      providers: [provideI18nTesting(), provideTrnIcons()],
      inputs: { call, name: 'Alice' },
      on: { hangUp },
    });
    screen.getByRole('button', { name: 'Hang up' }).click();
    expect(hangUp).toHaveBeenCalled();
    expect(fake.hangUp).not.toHaveBeenCalled();
  });

  it('toggles the microphone', async () => {
    const { fake, fixture } = await build(true);
    screen.getByRole('button', { name: 'Mute microphone' }).click();
    fixture.detectChanges();

    expect(fake.setMicMuted).toHaveBeenCalledWith(true);
    const button = screen.getByRole('button', { name: 'Unmute microphone' });
    expect(button.getAttribute('aria-pressed')).toBe('true');
  });

  it('shows the video and camera control once an outgoing call gains video', async () => {
    const { fake, fixture } = await build(false);
    expect(
      screen.queryByRole('button', { name: 'Turn camera off' }),
    ).toBeNull();

    (fake.video as ReturnType<typeof signal<boolean>>).set(true);
    fixture.detectChanges();

    expect(
      screen.getByRole('button', { name: 'Turn camera off' }),
    ).toBeTruthy();
    expect(
      fixture.nativeElement.querySelector('.legacy-call__remote').hidden,
    ).toBe(false);
  });

  it('hides the camera control on a voice call', async () => {
    await build(false);
    expect(
      screen.queryByRole('button', { name: 'Turn camera off' }),
    ).toBeNull();
    expect(screen.getByRole('button', { name: 'Hang up' })).toBeTruthy();
  });
});
