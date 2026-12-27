import { signal, type Signal } from '@angular/core';
import { type Mention } from '@trinity/util/matrix';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MentionAutocomplete,
  type MentionMember,
} from './mention-autocomplete';

const member = (name: string, userId = `@${name}:x`): MentionMember => ({
  userId,
  roomDisplayName: name,
  roomAvatarMxc: null,
  roomInitial: name[0],
});

function autocomplete(members: Signal<readonly MentionMember[]>) {
  const picked = signal<readonly Mention[]>([]);
  return new MentionAutocomplete(members, {
    get: picked,
    set: (mentions) => picked.set(mentions),
  });
}

describe('MentionAutocomplete matches', () => {
  afterEach(() => vi.restoreAllMocks());

  it('lowercases the member names once per member list, not per keystroke', () => {
    const members = signal([member('Alice'), member('Bob'), member('Carol')]);
    const mentions = autocomplete(members);
    const lower = vi.spyOn(String.prototype, 'toLowerCase');
    mentions.query.set('a');
    mentions.matches();
    const first = lower.mock.calls.length;
    mentions.query.set('al');
    mentions.matches();
    mentions.query.set('ali');
    mentions.matches();
    // Only the query itself is lowercased on later keystrokes.
    expect(lower.mock.calls.length - first).toBe(2);
  });

  it('puts prefix matches first, keeps list order otherwise, and caps at 8', () => {
    const members = signal([
      member('xa'),
      member('ab'),
      member('xxa'),
      ...Array.from({ length: 10 }, (_, i) => member(`a${i}`)),
    ]);
    const mentions = autocomplete(members);
    mentions.query.set('A');
    expect(mentions.matches().map((m) => m.roomDisplayName)).toEqual([
      'ab',
      'a0',
      'a1',
      'a2',
      'a3',
      'a4',
      'a5',
      'a6',
    ]);
    mentions.query.set('x');
    expect(mentions.matches().map((m) => m.roomDisplayName)).toEqual([
      'xa',
      'xxa',
      'ab',
      'a0',
      'a1',
      'a2',
      'a3',
      'a4',
    ]);
  });
});

describe('MentionAutocomplete active mentions', () => {
  /** Type `@query` after `text` and accept the member at `index`. */
  const pick = (
    mentions: MentionAutocomplete,
    text: string,
    query: string,
    index = 0,
  ): string => {
    const typed = `${text}@${query}`;
    mentions.sync(typed, typed.length);
    const splice = mentions.accept(typed, typed.length, index);
    if (!splice) throw new Error(`no member matches ${query}`);
    return typed.slice(0, splice.start) + splice.insert;
  };

  it('records a member chosen from outside the menu and answers with the text to insert', () => {
    const mentions = autocomplete(signal([]));

    const insert = mentions.choose(member('Bob', '@bob:x'));

    expect(insert).toBe('@Bob ');
    expect(mentions.active(`hi ${insert}`)).toEqual([
      { userId: '@bob:x', display: '@Bob' },
    ]);
  });

  it('targets the member picked last when two share a display name', () => {
    const mentions = autocomplete(
      signal([member('Alice', '@a1:x'), member('Alice', '@a2:x')]),
    );
    pick(mentions, '', 'Ali', 0); // @a1, then deleted
    const text = pick(mentions, '', 'Ali', 1); // @a2

    expect(mentions.active(text)).toEqual([
      { userId: '@a2:x', display: '@Alice' },
    ]);
  });

  it('does not find a deleted shorter name inside a longer one', () => {
    const mentions = autocomplete(
      signal([member('Al', '@al:x'), member('Alice', '@alice:x')]),
    );
    pick(mentions, '', 'Al', 0); // Al, then deleted
    const text = pick(mentions, '', 'Ali'); // Alice

    expect(mentions.active(text)).toEqual([
      { userId: '@alice:x', display: '@Alice' },
    ]);
  });

  it('keeps both a shorter and a longer name that are both in the text', () => {
    const mentions = autocomplete(
      signal([member('Al', '@al:x'), member('Alice', '@alice:x')]),
    );
    const text = pick(mentions, pick(mentions, '', 'Ali'), 'Al', 0);

    expect(text).toBe('@Alice @Al ');
    expect(mentions.active(`${text.trimEnd()}, hi`)).toEqual([
      { userId: '@alice:x', display: '@Alice' },
      { userId: '@al:x', display: '@Al' },
    ]);
  });

  it('keeps a name and a longer name that starts with it, and drops the shorter once deleted', () => {
    const mentions = autocomplete(
      signal([member('Jo Smith', '@js:x'), member('Jo', '@jo:x')]),
    );
    const text = pick(mentions, pick(mentions, '', 'Jo', 0), 'Jo', 1);

    expect(text).toBe('@Jo Smith @Jo ');
    expect(mentions.active(text).map((m) => m.userId)).toEqual([
      '@js:x',
      '@jo:x',
    ]);
    expect(mentions.active('@Jo Smith ').map((m) => m.userId)).toEqual([
      '@js:x',
    ]);
  });

  it('drops a deleted name that a hyphenated name starts with', () => {
    const mentions = autocomplete(
      signal([member('Al', '@al:x'), member('Al-Rashid', '@alr:x')]),
    );
    pick(mentions, '', 'Al', 0); // Al, then deleted
    const text = pick(mentions, '', 'Al-');

    expect(mentions.active(text).map((m) => m.userId)).toEqual(['@alr:x']);
  });

  it('keeps a mention inside markdown emphasis', () => {
    const mentions = autocomplete(signal([member('Alice')]));
    const text = pick(mentions, '_thanks ', 'Ali');

    expect(mentions.active(`${text.trimEnd()}_`)).toHaveLength(1);
  });

  it('keeps a mention followed directly by more letters, as CJK writes it', () => {
    const mentions = autocomplete(signal([member('太郎')]));
    const text = pick(mentions, '', '太');

    expect(mentions.active(`${text.trimEnd()}さん`)).toHaveLength(1);
  });

  it('lists a member picked twice once', () => {
    const mentions = autocomplete(signal([member('Alice', '@a1:x')]));
    const text = pick(mentions, pick(mentions, '', 'Ali'), 'Ali');

    expect(mentions.active(text)).toEqual([
      { userId: '@a1:x', display: '@Alice' },
    ]);
  });
});
