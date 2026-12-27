import {
  renderComposer,
  stubObjectUrls,
} from './message-composer.spec-harness';
import { signal } from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { TrnEmojiIndex } from '@trinity/components/controls';
import { FeatureFlagsService } from '@trinity/platform-native';
import { loadMarkdownRenderer } from '@trinity/util/matrix';
import { type ComposerField } from './composer-field';
import {
  MessageComposerComponent,
  type ComposerSubmit,
} from './message-composer.component';

const MEMBERS = [
  {
    userId: '@alice:hs',
    roomDisplayName: 'Alice [dev]',
    roomAvatarMxc: null,
    roomInitial: 'A',
  },
];

type Fixture = ComponentFixture<MessageComposerComponent>;

async function renderRich(
  inputs: Parameters<typeof renderComposer>[0] = {},
  on = true,
) {
  const rendered = await renderComposer({ roomName: 'general', ...inputs }, [
    {
      provide: FeatureFlagsService,
      useValue: { richTextComposer: signal(on) },
    },
  ]);
  // The engine's readiness and the deferred editor each take a turn to land.
  await rendered.fixture.whenStable();
  rendered.fixture.detectChanges();
  await rendered.fixture.whenStable();
  return rendered;
}

const editor = (fixture: Fixture) =>
  (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>(
    '[data-testid=composer-rich-input]',
  );

// The composer keeps its field private; specs reach it as they reach `menus`.
const fieldOf = (fixture: Fixture) =>
  (fixture.componentInstance as unknown as { field: ComposerField }).field;

/** Write `text` at the end, as typing would. */
function typeRich(fixture: Fixture, text: string): void {
  const field = fieldOf(fixture);
  const end = field.text().length;
  field.replaceRange(end, end, text);
  fixture.detectChanges();
}

const press = (fixture: Fixture, init: KeyboardEventInit) => {
  const event = new KeyboardEvent('keydown', {
    bubbles: true,
    cancelable: true,
    ...init,
  });
  editor(fixture)?.dispatchEvent(event);
  fixture.detectChanges();
  return event;
};

describe('MessageComposerComponent — experimental rich text', () => {
  beforeAll(() => {
    // jsdom has no layout, and the editor measures the caret to scroll it into view.
    const noRects = () => [] as unknown as DOMRectList;
    Range.prototype.getClientRects = noRects;
    Element.prototype.getClientRects = noRects;
    Range.prototype.getBoundingClientRect = () => new DOMRect();
    return loadMarkdownRenderer();
  });
  beforeEach(() => stubObjectUrls());

  it('keeps the textarea alone while the switch is off', async () => {
    const { fixture, container } = await renderRich({}, false);

    expect(editor(fixture)).toBeNull();
    expect(
      container
        .querySelector('textarea')
        ?.classList.contains('composer__input--hidden'),
    ).toBe(false);
  });

  it('shows the editor in place of the textarea, named and described like it', async () => {
    const { fixture, container } = await renderRich();
    const textarea = container.querySelector('textarea');
    const rich = editor(fixture);

    expect(textarea?.classList.contains('composer__input--hidden')).toBe(true);
    expect(rich?.getAttribute('role')).toBe('textbox');
    expect(rich?.getAttribute('aria-multiline')).toBe('true');
    expect(rich?.getAttribute('aria-label')).toBe(textarea?.placeholder);
    expect(rich?.getAttribute('aria-label')).toBeTruthy();
    expect(rich?.getAttribute('aria-autocomplete')).toBe('list');
    expect(rich?.getAttribute('contenteditable')).toBe('true');
  });

  it('writes what is typed and formatted as markdown', async () => {
    const { fixture } = await renderRich();
    const cmp = fixture.componentInstance;

    typeRich(fixture, 'say hello');
    fieldOf(fixture).select(4, 9);
    fieldOf(fixture).format('bold');

    expect(cmp.text()).toBe('say **hello**');
    expect(editor(fixture)?.querySelector('strong')?.textContent).toBe('hello');
  });

  it('writes no backslashes into an edit of a message left as typed', async () => {
    const { fixture } = await renderRich({
      editing: true,
      draft: '**x**',
      editSource: { mentions: [], unformatted: '**x**' },
    });

    typeRich(fixture, ' and *y*');

    expect(fixture.componentInstance.text()).toBe('**x** and *y*');
  });

  it('opens a draft without rewriting it, and keeps what an edit did not touch', async () => {
    const draft = '__bold__ and a <b>tag</b>\n\n# Heading\n\n* item\n';
    const { fixture } = await renderRich({ composeDraft: draft });
    const cmp = fixture.componentInstance;
    const drafts: string[] = [];
    cmp.composeDraftChange.subscribe((value) => drafts.push(value));

    expect(cmp.text()).toBe(draft);
    // What rich mode cannot represent is shown as its markdown source.
    expect(
      editor(fixture)?.querySelectorAll('pre[data-raw-markdown]').length,
    ).toBe(2);

    typeRich(fixture, '!');
    expect(cmp.text()).toBe(
      '__bold__ and a <b>tag</b>\n\n# Heading\n\n- item!',
    );
  });

  it('completes a mention at the caret and sends it', async () => {
    const { fixture } = await renderRich({ members: MEMBERS });
    const cmp = fixture.componentInstance;
    const sent: ComposerSubmit[] = [];
    cmp.submitText.subscribe((submit) => sent.push(submit));

    typeRich(fixture, 'hey @al');
    expect(cmp.menus.mentionOpen()).toBe(true);
    const enter = press(fixture, { key: 'Enter' });
    expect(enter.defaultPrevented).toBe(true);
    expect(cmp.menus.mentionOpen()).toBe(false);
    expect(fieldOf(fixture).text()).toBe('hey @Alice [dev] ');

    typeRich(fixture, 'hi');
    press(fixture, { key: 'Enter' });

    // Brackets that are not a link need no backslash, so the body reads as typed.
    expect(sent).toEqual([
      {
        text: 'hey @Alice [dev] hi',
        mentions: [{ userId: '@alice:hs', display: '@Alice [dev]' }],
      },
    ]);
  });

  it('mentions a member whose name holds markdown characters', async () => {
    const { fixture } = await renderRich({
      members: [{ ...MEMBERS[0], roomDisplayName: 'M*A*S*H' }],
    });
    const cmp = fixture.componentInstance;
    const sent: ComposerSubmit[] = [];
    cmp.submitText.subscribe((submit) => sent.push(submit));

    typeRich(fixture, 'hey @M');
    press(fixture, { key: 'Enter' });
    expect(fieldOf(fixture).text()).toBe('hey @M*A*S*H ');
    press(fixture, { key: 'Enter' });

    expect(sent[0]?.mentions).toEqual([
      { userId: '@alice:hs', display: '@M*A*S*H' },
    ]);
  });

  it.each([
    ['the markdown editor', '@_bob_ hello'],
    ['this editor', '@\\_bob_ hello'],
  ])(
    'keeps such a mention in an edit of a message from %s',
    async (_l, body) => {
      const bob = { userId: '@bob:hs', display: '@_bob_' };
      const { fixture } = await renderRich({
        editing: true,
        draft: body,
        editSource: { mentions: [bob], unformatted: null },
      });
      const cmp = fixture.componentInstance;
      const sent: ComposerSubmit[] = [];
      cmp.submitText.subscribe((submit) => sent.push(submit));
      expect(fieldOf(fixture).text()).toBe('@_bob_ hello');
      expect(cmp.text()).toBe(body);

      typeRich(fixture, '!');
      press(fixture, { key: 'Enter' });

      expect(sent[0]?.mentions).toEqual([bob]);
      expect(sent[0]?.text).toMatch(/^@\\?_bob\\?_ hello!$/);
    },
  );

  it('lists the members a name composed with an input method matches', async () => {
    const { fixture } = await renderRich({ members: MEMBERS });
    const cmp = fixture.componentInstance;
    const rich = editor(fixture);

    rich?.dispatchEvent(new CompositionEvent('compositionstart'));
    typeRich(fixture, 'hey @al');
    expect(cmp.menus.mentionOpen()).toBe(false);
    rich?.dispatchEvent(new CompositionEvent('compositionend'));

    expect(cmp.menus.mentionOpen()).toBe(true);
  });

  it('completes a slash command at the start of the message', async () => {
    const { fixture } = await renderRich();
    const cmp = fixture.componentInstance;

    typeRich(fixture, '/shr');
    expect(cmp.menus.slashOpen()).toBe(true);
    press(fixture, { key: 'Tab' });

    // The space after it is in the editor; markdown has none at the end of a line.
    expect(fieldOf(fixture).text()).toBe('/shrug ');
    expect(cmp.text()).toBe('/shrug');
  });

  it('converts a typed emoji shortcode', async () => {
    const { fixture } = await renderRich();
    const cmp = fixture.componentInstance;

    await TestBed.inject(TrnEmojiIndex).load();

    typeRich(fixture, 'party :tada:');

    expect(cmp.text()).toBe('party 🎉');
  });

  it('sends on Enter and leaves Shift+Enter to the editor', async () => {
    const { fixture } = await renderRich();
    const sends: string[] = [];
    fixture.componentInstance.submitText.subscribe(({ text }) =>
      sends.push(text),
    );

    typeRich(fixture, 'one');
    const shifted = press(fixture, { key: 'Enter', shiftKey: true });
    expect(sends).toEqual([]);
    expect(shifted.defaultPrevented).toBe(true);
    typeRich(fixture, 'two');
    press(fixture, { key: 'Enter' });

    expect(sends).toEqual(['one\ntwo']);
  });

  it('starts a new paragraph on a second Shift+Enter, and no empty one', async () => {
    const { fixture } = await renderRich();
    const cmp = fixture.componentInstance;

    typeRich(fixture, 'one');
    press(fixture, { key: 'Enter', shiftKey: true });
    press(fixture, { key: 'Enter', shiftKey: true });
    press(fixture, { key: 'Enter', shiftKey: true });
    expect(editor(fixture)?.querySelectorAll('p').length).toBe(2);
    typeRich(fixture, 'two');

    expect(cmp.text()).toBe('one\n\ntwo');
  });

  it('offers no slash command where one would be sent as text', async () => {
    const { fixture } = await renderRich();
    const cmp = fixture.componentInstance;

    fieldOf(fixture).format('list');
    typeRich(fixture, '/shr');

    expect(cmp.text()).toBe('- /shr');
    expect(cmp.menus.slashOpen()).toBe(false);
  });

  it('adds no backslashes to a command whose text is not markdown', async () => {
    const { fixture } = await renderRich();
    const cmp = fixture.componentInstance;

    typeRich(fixture, '/plain *literally* __x__');
    expect(cmp.text()).toBe('/plain *literally* __x__');
  });

  it('writes the message again when a reply changes what the command means', async () => {
    const { fixture } = await renderRich();
    const cmp = fixture.componentInstance;

    typeRich(fixture, '/plain *a*');
    expect(cmp.text()).toBe('/plain *a*');

    // A reply does not read `/plain`, so the same text is markdown there.
    fixture.componentRef.setInput('replyingTo', 'Alice');
    fixture.detectChanges();
    await fixture.whenStable();
    expect(cmp.text()).toBe('/plain \\*a*');

    fixture.componentRef.setInput('replyingTo', '');
    fixture.detectChanges();
    await fixture.whenStable();
    expect(cmp.text()).toBe('/plain *a*');
  });

  it('keeps typed symbols literal in a command that is markdown', async () => {
    const { fixture } = await renderRich();
    const cmp = fixture.componentInstance;

    typeRich(fixture, '/me *waves*');
    expect(cmp.text()).toBe('/me \\*waves*');
  });

  it('keeps a blank line inside a code block and leaves after two', async () => {
    const { fixture } = await renderRich();
    const cmp = fixture.componentInstance;
    const enter = () => press(fixture, { key: 'Enter', shiftKey: true });

    fieldOf(fixture).format('codeblock');
    typeRich(fixture, 'a');
    enter();
    enter();
    typeRich(fixture, 'b');
    expect(cmp.text()).toBe('```\na\n\nb\n```');

    enter();
    enter();
    enter();
    typeRich(fixture, 'after');
    expect(cmp.text()).toBe('```\na\n\nb\n```\n\nafter');
  });

  it('hands focus to the editor when it replaces a focused textarea', async () => {
    const on = signal(false);
    const { fixture, container } = await renderComposer(
      { roomName: 'general' },
      [{ provide: FeatureFlagsService, useValue: { richTextComposer: on } }],
    );
    await fixture.whenStable();
    container.querySelector('textarea')?.focus();

    on.set(true);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    await fixture.whenStable();

    expect(editor(fixture)).not.toBeNull();
    expect(document.activeElement).toBe(editor(fixture));
  });

  it('undoes and redoes with the keyboard', async () => {
    const { fixture } = await renderRich();
    const cmp = fixture.componentInstance;

    typeRich(fixture, 'kept');
    press(fixture, { key: 'z', ctrlKey: true });
    expect(cmp.text()).toBe('');
    press(fixture, { key: 'y', ctrlKey: true });
    expect(cmp.text()).toBe('kept');
  });

  it('clears after a send and takes the next draft', async () => {
    const { fixture } = await renderRich();
    const cmp = fixture.componentInstance;

    typeRich(fixture, 'first');
    press(fixture, { key: 'Enter' });
    fixture.detectChanges();

    expect(cmp.text()).toBe('');
    expect(fieldOf(fixture).text()).toBe('');
  });
});
