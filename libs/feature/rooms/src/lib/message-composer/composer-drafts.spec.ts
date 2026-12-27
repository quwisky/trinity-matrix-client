import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';
import { type Mention } from '@trinity/util/matrix';
import { ComposerDrafts } from './composer-drafts';

function setup(
  initial: {
    roomId?: string | null;
    text?: string;
    stored?: [string, string];
  } = {},
) {
  const inputs = {
    roomId: signal<string | null>(initial.roomId ?? null),
    accountId: signal<string | null>(null),
    editing: signal(false),
    editTargetId: signal<string | null>(null),
    draft: signal(''),
    composeDraft: signal<string | null>(null),
  };
  const removedAccounts = new Set<string | null>();
  const text = signal(initial.text ?? '');
  const saved = new Map<string, string>(initial.stored ? [initial.stored] : []);
  const mentions = signal<readonly Mention[]>([]);
  const savedMentions = new Map<string, readonly Mention[]>();
  const editMentions = signal<readonly Mention[]>([]);
  const calls: string[] = [];
  const emitted: string[] = [];
  const drafts = TestBed.runInInjectionContext(
    () =>
      new ComposerDrafts({
        ...inputs,
        text,
        mentions,
        editMentions,
        store: {
          get: (id) => saved.get(id) ?? '',
          mentions: (id) => savedMentions.get(id) ?? [],
          set: (id, value, picked) => {
            saved.set(id, value);
            savedMentions.set(id, picked);
          },
        },
        keepsDraftsOf: (accountId) => !removedAccounts.has(accountId),
        emitDraft: (draft) => emitted.push(draft),
        leaveRoom: (prev) => calls.push(`leave:${String(prev)}`),
        leavePreview: () => calls.push('preview'),
        autoGrow: vi.fn(),
        focusAtEnd: vi.fn(),
      }),
  );
  TestBed.tick();
  return {
    ...inputs,
    drafts,
    text,
    mentions,
    saved,
    calls,
    emitted,
    removedAccounts,
  };
}

describe('ComposerDrafts', () => {
  it('loads the stored draft on mount and tells the owner nothing was left', () => {
    const { text, calls } = setup({ roomId: '!a', stored: ['!a', 'stored'] });
    expect(calls).toEqual(['leave:undefined']);
    expect(text()).toBe('stored');
  });

  it('saves the leaving room draft and loads the next one', () => {
    const s = setup({ roomId: '!a' });
    s.saved.set('!b', 'draft B');
    s.text.set('typed in A');
    TestBed.tick();

    s.roomId.set('!b');
    TestBed.tick();

    expect(s.saved.get('!a')).toBe('typed in A');
    expect(s.text()).toBe('draft B');
    expect(s.calls).toContain('leave:!a');
  });

  it('keeps the members picked for a draft with it, apart from an edit', () => {
    const alice = [{ userId: '@alice:hs', display: '@Alice' }];
    const s = setup({ roomId: '!a' });
    s.mentions.set(alice);
    s.text.set('hi @Alice');
    TestBed.tick();

    s.editing.set(true);
    s.editTargetId.set('$m');
    TestBed.tick();
    expect(s.mentions()).toEqual([]);
    s.editing.set(false);
    s.editTargetId.set(null);
    TestBed.tick();
    expect(s.mentions()).toEqual(alice);

    s.roomId.set('!b');
    TestBed.tick();
    expect(s.mentions()).toEqual([]);
    s.roomId.set('!a');
    TestBed.tick();
    expect(s.text()).toBe('hi @Alice');
    expect(s.mentions()).toEqual(alice);
  });

  it('treats the same room under another account as a room change', () => {
    const s = setup({ roomId: '!a' });
    s.calls.length = 0;

    s.accountId.set('@b:hs');
    TestBed.tick();

    expect(s.calls).toEqual(['leave:!a']);
  });

  it('does not save the draft it leaves for an account that is gone from this device', () => {
    const s = setup({ roomId: '!a' });
    s.accountId.set('@gone:hs');
    s.text.set('typed as the removed account');
    TestBed.tick();
    s.removedAccounts.add('@gone:hs');
    s.saved.clear();

    s.accountId.set('@b:hs');
    s.roomId.set('!b');
    TestBed.tick();

    expect([...s.saved]).toEqual([['!b', '']]);
  });

  it('stores nothing typed for an account that is gone from this device', () => {
    const s = setup({ roomId: '!a' });
    s.accountId.set('@gone:hs');
    TestBed.tick();
    s.removedAccounts.add('@gone:hs');
    s.saved.clear();

    s.text.set('typed after the removal');
    TestBed.tick();

    expect([...s.saved]).toEqual([]);
  });

  it('leaves the text alone on a room switch while editing', () => {
    const s = setup({ roomId: '!a' });
    s.editing.set(true);
    s.editTargetId.set('$m');
    s.draft.set('edit body');
    TestBed.tick();

    s.roomId.set('!b');
    TestBed.tick();

    expect(s.text()).toBe('edit body');
    expect(s.saved.get('!a')).toBe(''); // only the mount write; the edit body never lands
  });

  it('prefills on edit start and re-targets, but ignores a body change of the same target', () => {
    const s = setup({ roomId: '!a' });
    s.editing.set(true);
    s.editTargetId.set('$a');
    s.draft.set('body A');
    TestBed.tick();
    expect(s.text()).toBe('body A');

    s.text.set('typed');
    s.draft.set('redacted');
    TestBed.tick();
    expect(s.text()).toBe('typed');

    s.editTargetId.set('$b');
    s.draft.set('body B');
    TestBed.tick();
    expect(s.text()).toBe('body B');
  });

  it('returns to the kept edit, not the original body, after leaving the room and coming back', () => {
    // The Conversation keeps an edit and its draft per room. Like its compose proxy, the
    // managed draft and `editing` follow whichever room is focused.
    const s = setup({ roomId: '!a' });
    s.composeDraft.set('original');
    s.draft.set('original');
    s.editTargetId.set('$m');
    s.editing.set(true);
    TestBed.tick();
    expect(s.text()).toBe('original');
    s.text.set('half-edited');
    TestBed.tick();
    expect(s.emitted.at(-1)).toBe('half-edited');

    s.roomId.set('!b');
    s.editing.set(false);
    s.editTargetId.set(null);
    s.draft.set('');
    s.composeDraft.set('');
    TestBed.tick();
    s.emitted.length = 0;

    s.roomId.set('!a');
    s.composeDraft.set('half-edited');
    s.draft.set('original');
    s.editTargetId.set('$m');
    s.editing.set(true);
    TestBed.tick();

    expect(s.text()).toBe('half-edited');
    expect(s.emitted).not.toContain('original');
  });

  it('restores the compose draft when the edit ends, without saving the edit body', () => {
    const s = setup({ roomId: '!a' });
    s.text.set('compose');
    TestBed.tick();
    s.editing.set(true);
    s.editTargetId.set('$m');
    s.draft.set('edit body');
    TestBed.tick();
    expect(s.saved.get('!a')).toBe('compose');

    s.editing.set(false);
    s.editTargetId.set(null);
    TestBed.tick();
    expect(s.text()).toBe('compose');
  });

  it('emits a managed draft instead of storing it, and mirrors an external change', () => {
    const s = setup({ roomId: '!a' });
    s.composeDraft.set('managed');
    TestBed.tick();
    expect(s.text()).toBe('managed');

    s.text.set('managed plus');
    TestBed.tick();
    expect(s.emitted.at(-1)).toBe('managed plus');
    expect(s.saved.get('!a')).toBe(''); // only the mount write

    s.composeDraft.set('external');
    TestBed.tick();
    expect(s.text()).toBe('external');
  });

  it('reports nothing into the next account when it switches in the task of a send', () => {
    const s = setup({ roomId: '!a' });
    s.composeDraft.set('managed');
    TestBed.tick();
    s.emitted.length = 0;

    s.text.set('typed for @a');
    s.accountId.set('@b:hs');
    s.drafts.reportNow();

    expect(s.emitted).toEqual([]);
  });
});
