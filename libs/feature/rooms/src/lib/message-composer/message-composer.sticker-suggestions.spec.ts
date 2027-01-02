import {
  enter,
  png,
  renderComposer,
  stubObjectUrls,
  type,
} from './message-composer.spec-harness';
import { ChangeDetectionStrategy, Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TrnEmojiIndex } from '@trinity/components/controls';
import { TrnSurfaceService } from '@trinity/components/overlay';
import { MediaService, type ImagePack } from '@trinity/data-access/media';
import { MockProvider } from 'ng-mocks';
import { of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const fun: ImagePack = {
  id: '!pack:hs:fun',
  roomId: '!pack:hs',
  stateKey: 'fun',
  name: 'Fun',
  attribution: null,
  scope: { emoticon: null, sticker: 'account' },
  images: [
    {
      shortcode: 'party',
      url: 'mxc://hs/party',
      body: 'Party parrot',
      mimetype: 'image/png',
      width: 32,
      height: 32,
      info: { mimetype: 'image/png', w: 32, h: 32 },
      usage: ['sticker'],
      packId: '!pack:hs:fun',
    },
  ],
};

@Component({
  template: '<p data-testid="dialog-text">Hi</p>',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class DialogComponent {}

const suggestions = () =>
  document.querySelector<HTMLElement>('[data-testid=sticker-suggestions]');
const sticker = () =>
  document.querySelector<HTMLButtonElement>('[aria-label="Party parrot"]');

async function renderFocused(inputs: Parameters<typeof renderComposer>[0]) {
  const rendered = await renderComposer({ stickerPacks: [fun], ...inputs }, [
    MockProvider(MediaService, { resolveMedia: () => of('blob:sticker') }),
  ]);
  await TestBed.inject(TrnEmojiIndex).load();
  const { fixture } = rendered;
  const field = fixture.nativeElement.querySelector(
    'textarea',
  ) as HTMLTextAreaElement;
  field.focus();
  const sent = vi.fn();
  const stickers = vi.fn();
  fixture.componentInstance.submitText.subscribe(sent);
  fixture.componentInstance.stickerSelect.subscribe(stickers);
  return { fixture, cmp: fixture.componentInstance, field, sent, stickers };
}

function press(target: HTMLElement, key: string): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    key,
    bubbles: true,
    cancelable: true,
  });
  target.dispatchEvent(event);
  TestBed.tick();
  return event;
}

describe('MessageComposerComponent — sticker suggestions', () => {
  beforeEach(() => stubObjectUrls());

  it('shows and announces matching stickers for a message of one emoji', async () => {
    const { fixture } = await renderFocused({});
    const status = fixture.nativeElement.querySelector(
      '[data-testid=composer-sticker-status]',
    ) as HTMLElement;
    expect(suggestions()).toBeNull();

    type(fixture, '🎉');
    expect(sticker()).not.toBeNull();
    expect(status.textContent).toBe('Stickers for 🎉');

    type(fixture, '🎉 yes');
    expect(suggestions()).toBeNull();
    expect(status.textContent).toBe('');
  });

  it('still sends the emoji as text on Enter', async () => {
    const { fixture, cmp, sent, stickers } = await renderFocused({});

    type(fixture, '🎉');
    cmp.onEnter(enter());
    TestBed.tick();

    expect(sent).toHaveBeenCalledExactlyOnceWith({ text: '🎉', mentions: [] });
    expect(stickers).not.toHaveBeenCalled();
    expect(suggestions()).toBeNull();
  });

  it('sends a chosen sticker once, empties the message and returns to the field', async () => {
    const { fixture, cmp, field, sent, stickers } = await renderFocused({});
    const typing: boolean[] = [];
    type(fixture, '🎉');
    cmp.typing.subscribe((isTyping) => typing.push(isTyping));
    const chosen = sticker()!;
    chosen.focus();

    chosen.click();
    chosen.click();
    TestBed.tick();
    await fixture.whenStable();

    expect(stickers).toHaveBeenCalledExactlyOnceWith(fun.images[0]);
    expect(sent).not.toHaveBeenCalled();
    expect(cmp.text()).toBe('');
    expect(typing).toEqual([false]);
    expect(suggestions()).toBeNull();
    expect(document.activeElement).toBe(field);
  });

  it('hides them on Escape until the text changes, and cancels nothing else', async () => {
    const { fixture, cmp, field } = await renderFocused({
      replyingTo: 'Alice',
    });
    const cancelled = vi.fn();
    cmp.cancelReply.subscribe(cancelled);
    type(fixture, '🎉');

    const escape = press(field, 'Escape');
    expect(suggestions()).toBeNull();
    expect(cmp.text()).toBe('🎉');
    expect(cancelled).not.toHaveBeenCalled();
    // The page closes its side panel on an Escape nobody took.
    expect(escape.defaultPrevented).toBe(true);

    press(field, 'Escape');
    expect(cancelled).toHaveBeenCalledTimes(1);

    type(fixture, '');
    type(fixture, '🎉');
    expect(suggestions()).not.toBeNull();
  });

  it.each([
    ['room', { roomId: '!b:hs' }],
    ['account', { accountId: '@b:hs' }],
  ])('offers them again for the same emoji in another %s', async (_, other) => {
    // The host's draft, so that the text stays the same.
    const { fixture, field } = await renderFocused({
      roomId: '!a:hs',
      accountId: '@a:hs',
      composeDraft: '🎉',
    });
    type(fixture, '🎉');
    press(field, 'Escape');
    expect(suggestions()).toBeNull();

    for (const [name, value] of Object.entries(other)) {
      fixture.componentRef.setInput(name, value);
    }
    TestBed.tick();

    expect(fixture.componentInstance.text()).toBe('🎉');
    expect(suggestions()).not.toBeNull();
  });

  it('returns to the message with Arrow Down and keeps them open', async () => {
    const { fixture, field } = await renderFocused({});
    type(fixture, '🎉');
    press(field, 'ArrowUp');

    press(sticker()!, 'ArrowDown');
    await fixture.whenStable();

    expect(document.activeElement).toBe(field);
    expect(suggestions()).not.toBeNull();
  });

  it('reaches the stickers with Arrow Up and returns with Escape', async () => {
    const { fixture, field } = await renderFocused({});
    type(fixture, '🎉');

    press(field, 'ArrowUp');
    expect(document.activeElement).toBe(sticker());

    press(sticker()!, 'Escape');
    expect(suggestions()).toBeNull();
    expect(document.activeElement).toBe(field);
  });

  it('takes focus back to the message box when the stickers go away under it', async () => {
    const { fixture, field } = await renderFocused({});
    type(fixture, '🎉');
    press(field, 'ArrowUp');

    fixture.componentRef.setInput('stickerPacks', []);
    TestBed.tick();

    expect(suggestions()).toBeNull();
    expect(document.activeElement).toBe(field);
  });

  it('takes focus back when only the focused sticker goes away, and stays open', async () => {
    const other = { ...fun.images[0], shortcode: 'tada', body: 'Tada' };
    const { fixture, field } = await renderFocused({
      stickerPacks: [{ ...fun, images: [...fun.images, other] }],
    });
    type(fixture, '🎉');
    press(field, 'ArrowUp');
    const card = suggestions();
    expect(document.activeElement).toBe(sticker());

    fixture.componentRef.setInput('stickerPacks', [
      { ...fun, images: [other] },
    ]);
    TestBed.tick();

    expect(sticker()).toBeNull();
    expect(document.activeElement).toBe(field);
    expect(suggestions()).toBe(card);
  });

  it('leaves focus on a sticker that stays when another goes away', async () => {
    const other = { ...fun.images[0], shortcode: 'tada', body: 'Tada' };
    const { fixture, field } = await renderFocused({
      stickerPacks: [{ ...fun, images: [...fun.images, other] }],
    });
    type(fixture, '🎉');
    press(field, 'ArrowUp');

    fixture.componentRef.setInput('stickerPacks', [fun]);
    TestBed.tick();

    expect(document.activeElement).toBe(sticker());
  });

  it('shows them only while the message box or the list has focus', async () => {
    const { fixture, field } = await renderFocused({});
    type(fixture, '🎉');

    field.blur();
    TestBed.tick();
    expect(suggestions()).toBeNull();

    field.focus();
    TestBed.tick();
    expect(suggestions()).not.toBeNull();
  });

  describe('with a dialog opened from a sticker', () => {
    async function openDialog() {
      const rendered = await renderFocused({});
      type(rendered.fixture, '🎉');
      press(rendered.field, 'ArrowUp');
      const opener = sticker()!;
      const dialog = TestBed.inject(TrnSurfaceService).open(DialogComponent);
      // The dialog itself: without layout, jsdom has nothing in it to focus.
      const isInDialog = () =>
        document.activeElement?.contains(
          document.querySelector('[data-testid=dialog-text]'),
        ) && document.activeElement !== document.body;
      await vi.waitFor(() => expect(isInDialog()).toBe(true));
      await rendered.fixture.whenStable();
      return { ...rendered, opener, dialog, isInDialog };
    }

    it('stays for the focus that the dialog gives back', async () => {
      const { fixture, opener, dialog } = await openDialog();
      expect(suggestions()).not.toBeNull();

      dialog.close();
      await fixture.whenStable();

      expect(opener).toHaveFocus();
      expect(suggestions()).not.toBeNull();
    });

    it('closes when focus does not come back', async () => {
      const { fixture, opener, dialog } = await openDialog();
      opener.disabled = true;

      dialog.close();
      await fixture.whenStable();

      expect(suggestions()).toBeNull();
    });

    it('leaves focus in the dialog when the stickers are gone', async () => {
      const { fixture, isInDialog } = await openDialog();

      fixture.componentRef.setInput('stickerPacks', []);
      await fixture.whenStable();

      expect(suggestions()).toBeNull();
      expect(isInDialog()).toBe(true);
    });
  });

  it('gives way to the expression panel', async () => {
    const { fixture, cmp } = await renderFocused({});
    type(fixture, '🎉');

    cmp.pickerOpen.set(true);
    TestBed.tick();

    expect(suggestions()).toBeNull();
  });

  it.each([
    ['sending is blocked', { sendBlocked: true }],
    ['the message is being sent', { textSending: true }],
    ['the room has no stickers', { stickerPacks: [] }],
  ])('shows nothing while %s', async (_, inputs) => {
    const { fixture } = await renderFocused({});
    type(fixture, '🎉');
    expect(suggestions()).not.toBeNull();

    for (const [name, value] of Object.entries(inputs)) {
      fixture.componentRef.setInput(name, value);
    }
    TestBed.tick();

    expect(suggestions()).toBeNull();
  });

  it('shows nothing while the preview stands in for the message box', async () => {
    const { fixture, cmp } = await renderFocused({});
    type(fixture, '🎉');

    cmp.onTogglePreview();
    TestBed.tick();
    await fixture.whenStable();
    const preview = fixture.nativeElement.querySelector(
      '[data-testid=composer-preview]',
    ) as HTMLElement;
    preview.focus();
    TestBed.tick();

    expect(document.activeElement).toBe(preview);
    expect(suggestions()).toBeNull();
  });

  it('offers neither suggestions nor a sticker tab when the packs hold only emoji', async () => {
    const images = fun.images.map((image) => ({
      ...image,
      usage: ['emoticon' as const],
    }));
    const { fixture, cmp } = await renderFocused({
      stickerPacks: [{ ...fun, images }],
    });

    type(fixture, '🎉');
    expect(suggestions()).toBeNull();

    cmp.pickerOpen.set(true);
    TestBed.tick();
    expect(document.querySelector('trn-picker')).not.toBeNull();
    expect(
      document.querySelector('[data-testid=expression-tab-sticker]'),
    ).toBeNull();
  });

  it('shows nothing while editing', async () => {
    const { fixture } = await renderFocused({ editing: true });

    type(fixture, '🎉');

    expect(suggestions()).toBeNull();
  });

  it('shows nothing while the emoji is the caption of a file', async () => {
    const { fixture, cmp } = await renderFocused({});
    cmp.stageFiles([png('a.png')]);

    type(fixture, '🎉');

    expect(suggestions()).toBeNull();
  });
});
