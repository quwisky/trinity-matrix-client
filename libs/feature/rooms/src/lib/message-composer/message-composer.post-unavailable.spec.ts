import {
  renderComposer,
  stubObjectUrls,
} from './message-composer.spec-harness';
import {
  ACCOUNT_LOCKED_KEY,
  ACCOUNT_SUSPENDED_KEY,
  POST_UNAVAILABLE_KEY,
  postUnavailableKey,
} from './post-unavailable-copy';
import { MockProvider } from 'ng-mocks';
import { VoiceRecorderService } from '@trinity/platform-native';
import { beforeEach, describe, expect, it, vi } from 'vitest';

describe('MessageComposerComponent — postUnavailableReason', () => {
  beforeEach(() => stubObjectUrls());

  const query = (root: HTMLElement, id: string) =>
    root.querySelector<HTMLElement>(`[data-testid="${id}"]`);

  it('shows the notice and no send controls when posting is unavailable', async () => {
    const { fixture } = await renderComposer({
      postUnavailableReason: POST_UNAVAILABLE_KEY,
    });
    const el = fixture.nativeElement as HTMLElement;

    const notice = query(el, 'composer-post-unavailable');
    expect(notice?.textContent).toContain(
      "You don't have permission to send messages in this room.",
    );
    expect(query(el, 'composer-input')).toBeNull();
    expect(query(el, 'composer-send')).toBeNull();
  });

  it('says a suspended account can read but not send, in place of the send controls', async () => {
    const { fixture } = await renderComposer({
      postUnavailableReason: ACCOUNT_SUSPENDED_KEY,
    });
    const el = fixture.nativeElement as HTMLElement;

    expect(query(el, 'composer-post-unavailable')?.textContent).toContain(
      "Your account is suspended. You can read messages, but you can't send any.",
    );
    expect(query(el, 'composer-input')).toBeNull();
    expect(query(el, 'composer-send')).toBeNull();
  });

  it('puts the suspension of the room’s own account before its permissions', () => {
    const standing = { locked: ['@l:hs'], suspended: ['@a:hs'] };
    expect(postUnavailableKey(standing, '@a:hs', true)).toBe(
      ACCOUNT_SUSPENDED_KEY,
    );
    // A locked account's room can be open while another account is in view.
    expect(postUnavailableKey(standing, '@l:hs', true)).toBe(
      ACCOUNT_LOCKED_KEY,
    );
    expect(postUnavailableKey(standing, '@b:hs', true)).toBeNull();
    expect(postUnavailableKey(standing, '@b:hs', false)).toBe(
      POST_UNAVAILABLE_KEY,
    );
  });

  it('announces the reason through a live region that is already present', async () => {
    const { fixture } = await renderComposer();
    const el = fixture.nativeElement as HTMLElement;
    const region = query(el, 'composer-post-unavailable-status');
    expect(region?.getAttribute('role')).toBe('status');
    expect(region?.textContent?.trim()).toBe('');

    fixture.componentRef.setInput(
      'postUnavailableReason',
      POST_UNAVAILABLE_KEY,
    );
    fixture.detectChanges();

    expect(query(el, 'composer-post-unavailable-status')).toBe(region);
    expect(region?.textContent?.trim()).toBe(
      "You don't have permission to send messages in this room.",
    );
  });

  it('moves focus from the text field to the notice when posting is revoked', async () => {
    const { fixture } = await renderComposer();
    const el = fixture.nativeElement as HTMLElement;
    (query(el, 'composer-input') as HTMLTextAreaElement).focus();

    fixture.componentRef.setInput(
      'postUnavailableReason',
      POST_UNAVAILABLE_KEY,
    );
    fixture.detectChanges();
    await fixture.whenStable();

    expect(document.activeElement).toBe(query(el, 'composer-post-unavailable'));
  });

  it('leaves focus alone when the text field did not have it', async () => {
    const { fixture } = await renderComposer();
    const el = fixture.nativeElement as HTMLElement;
    const outside = document.createElement('button');
    document.body.append(outside);
    outside.focus();

    fixture.componentRef.setInput(
      'postUnavailableReason',
      POST_UNAVAILABLE_KEY,
    );
    fixture.detectChanges();
    await fixture.whenStable();

    expect(document.activeElement).toBe(outside);
    expect(query(el, 'composer-post-unavailable')).not.toBeNull();
    outside.remove();
  });

  it('keeps the typed draft and restores it when posting comes back', async () => {
    const { fixture } = await renderComposer();
    const el = fixture.nativeElement as HTMLElement;
    const input = query(el, 'composer-input') as HTMLTextAreaElement;
    input.value = 'hello';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    fixture.componentRef.setInput(
      'postUnavailableReason',
      POST_UNAVAILABLE_KEY,
    );
    fixture.detectChanges();
    expect(query(el, 'composer-input')).toBeNull();
    fixture.componentInstance.submit();

    fixture.componentRef.setInput('postUnavailableReason', null);
    fixture.detectChanges();
    expect((query(el, 'composer-input') as HTMLTextAreaElement).value).toBe(
      'hello',
    );
  });

  it('sendBlocked alone still shows the text field', async () => {
    const { fixture } = await renderComposer({ sendBlocked: true });
    const el = fixture.nativeElement as HTMLElement;

    expect(query(el, 'composer-input')).not.toBeNull();
    expect(query(el, 'composer-post-unavailable')).toBeNull();
  });

  it('stops an open voice recording when posting becomes unavailable', async () => {
    const cancel = vi.fn();
    const { fixture } = await renderComposer({}, [
      MockProvider(VoiceRecorderService, {
        supported: true,
        start: () => Promise.resolve(),
        cancel,
      }),
    ]);
    const cmp = fixture.componentInstance;
    await cmp.startVoiceRecording();
    expect(cmp['attachments'].recordingVoice()).toBe(true);

    fixture.componentRef.setInput(
      'postUnavailableReason',
      POST_UNAVAILABLE_KEY,
    );
    fixture.detectChanges();

    expect(cancel).toHaveBeenCalled();
    expect(cmp['attachments'].recordingVoice()).toBe(false);
  });

  it('does not start a recording while another composer holds the recorder', async () => {
    const start = vi.fn(() => Promise.resolve());
    const { fixture } = await renderComposer({}, [
      MockProvider(VoiceRecorderService, {
        supported: true,
        busy: true,
        start,
      }),
    ]);
    const cmp = fixture.componentInstance;

    await cmp.startVoiceRecording();

    expect(start).not.toHaveBeenCalled();
    expect(cmp['attachments'].recordingVoice()).toBe(false);
  });

  it('stops a recording whose microphone opened after posting became unavailable', async () => {
    const cancel = vi.fn();
    let grantMic: () => void = () => undefined;
    const { fixture } = await renderComposer({}, [
      MockProvider(VoiceRecorderService, {
        supported: true,
        start: () => new Promise<void>((resolve) => (grantMic = resolve)),
        cancel,
      }),
    ]);
    const cmp = fixture.componentInstance;
    const starting = cmp.startVoiceRecording();
    fixture.componentRef.setInput(
      'postUnavailableReason',
      POST_UNAVAILABLE_KEY,
    );
    fixture.detectChanges();

    grantMic();
    await starting;
    fixture.detectChanges();

    expect(cancel).toHaveBeenCalled();
    expect(cmp['attachments'].recordingVoice()).toBe(false);
  });
});
