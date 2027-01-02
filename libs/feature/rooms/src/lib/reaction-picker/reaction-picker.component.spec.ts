import { signal } from '@angular/core';
import { By } from '@angular/platform-browser';
import { TestBed } from '@angular/core/testing';
import { TrnDialogRef } from '@trinity/components/overlay';
import { RecentEmojiService } from '@trinity/data-access/media';
import {
  EmojiSkinTonePreference,
  type EmojiSkinTone,
} from '@trinity/data-access/timeline';
import { fireEvent, render, screen, within } from '@trinity/testing';
import { MockProvider } from 'ng-mocks';
import { Observable, Subject, of } from 'rxjs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ReactionPickerComponent } from './reaction-picker.component';
import {
  TrnEmojiIndex,
  TrnPickerComponent,
} from '@trinity/components/controls';

describe('ReactionPickerComponent', () => {
  // jsdom has no layout, and the emoji grid draws only what its size has room for.
  beforeAll(() => {
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(328);
    vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(300);
  });
  afterAll(() => vi.restoreAllMocks());

  async function setup({
    presentation = 'dialog',
    recent = ['🎉', '👍'],
  }: {
    presentation?: 'dialog' | 'sheet';
    recent?: readonly string[];
  } = {}) {
    const close = vi.fn();
    const record = vi.fn();
    const tone = signal<EmojiSkinTone>(0);
    const rememberTone = vi.fn(() => of({ kind: 'completed' as const }));
    const { fixture } = await render(ReactionPickerComponent, {
      providers: [
        {
          provide: TrnDialogRef,
          useValue: new TrnDialogRef(
            { closed: new Subject(), close },
            presentation,
          ),
        },
        MockProvider(RecentEmojiService, {
          recent: signal(
            recent.map((emoji) => ({ emoji, total: 1 })),
          ).asReadonly(),
          run: () => of(undefined),
          record,
        }),
        MockProvider(EmojiSkinTonePreference, {
          tone: tone.asReadonly(),
          // This device's stored tone, known only once it has been restored.
          restore: () =>
            new Observable((subscriber) => {
              tone.set(3);
              subscriber.complete();
            }),
          remember: rememberTone,
        }),
      ],
    });
    await TestBed.inject(TrnEmojiIndex).load();
    await fixture.whenStable();
    const picker = fixture.debugElement.query(By.directive(TrnPickerComponent))
      .componentInstance as TrnPickerComponent<never>;
    return { fixture, close, record, rememberTone, picker };
  }

  it('names itself with the shared dialog shell heading', async () => {
    await setup();

    expect(
      within(screen.getByTestId('dialog-surface')).getByRole('heading', {
        level: 2,
        name: 'Pick a reaction',
      }),
    ).toBeTruthy();
  });

  it('keeps a Cancel block in a sheet, its one on-screen dismissal', async () => {
    const { close } = await setup({ presentation: 'sheet' });

    screen.getByRole('button', { name: 'Cancel' }).click();
    expect(close).toHaveBeenCalledOnce();
    expect(close.mock.calls[0][0]).toBeUndefined();
  });

  it('closes with the chosen emoji and records it for the account', async () => {
    const { close, record } = await setup();

    fireEvent.click(screen.getByRole('button', { name: 'party popper' }));

    expect(close).toHaveBeenCalledExactlyOnceWith('🎉');
    expect(record).toHaveBeenCalledExactlyOnceWith('🎉');
  });

  it("reacts in this device's skin tone, also when no composer restored it", async () => {
    const { close, record } = await setup({ recent: [] });

    fireEvent.click(screen.getByRole('button', { name: 'thumbs up' }));

    expect(close).toHaveBeenCalledExactlyOnceWith('👍🏽');
    expect(record).toHaveBeenCalledExactlyOnceWith('👍🏽');
  });

  it('remembers a newly chosen skin tone for this device', async () => {
    const { fixture, rememberTone } = await setup();

    fireEvent.click(screen.getByTestId('picker-skin-tone'));
    await fixture.whenStable();
    fireEvent.click(screen.getAllByRole('menuitemradio')[5]);

    expect(rememberTone).toHaveBeenCalledExactlyOnceWith(5);
  });

  it.each([
    ['dialog', 'panel'],
    ['sheet', 'sheet'],
  ] as const)('lays the emoji out for a %s', async (presentation, layout) => {
    const { picker } = await setup({ presentation });

    expect(picker.layout()).toBe(layout);
  });

  it("shows the account's recent emoji first, and no custom emoji", async () => {
    await setup({ recent: ['🎉', 'mxc://hs/wave', '👍'] });

    const [recent] = within(screen.getByTestId('picker-grid')).getAllByRole(
      'group',
    );
    expect(recent).toHaveAccessibleName('Frequently Used');
    expect(
      within(recent)
        .getAllByRole('button')
        .map((button) => button.textContent?.trim()),
    ).toEqual(['🎉', '👍']);
    expect(document.body.textContent).not.toContain('mxc://');
    expect(screen.queryByRole('group', { name: 'Your emoji' })).toBeNull();
  });
});
