import { signal } from '@angular/core';
import { fireEvent, render, screen } from '@trinity/testing';
import { describe, expect, it, vi } from 'vitest';
import { AddToMyEmojiService } from '../add-to-my-emoji.service';
import { AddImagesTileComponent } from './add-images-tile.component';

describe('AddImagesTileComponent', () => {
  it('opens the file chooser, then adds what was chosen', async () => {
    const addFiles = vi.fn();
    const { container } = await render(AddImagesTileComponent, {
      providers: [
        {
          provide: AddToMyEmojiService,
          useValue: { available: signal(true), addFiles },
        },
      ],
    });
    const input = container.querySelector<HTMLInputElement>('input')!;
    const choose = vi.spyOn(input, 'click').mockImplementation(() => undefined);

    fireEvent.click(screen.getByRole('button', { name: 'Add images' }));
    expect(choose).toHaveBeenCalledOnce();
    expect(input.accept).toBe('image/png,image/jpeg,image/webp,image/gif');
    expect(input.multiple).toBe(true);

    const fox = new File(['a'], 'fox.png', { type: 'image/png' });
    Object.defineProperty(input, 'files', { value: [fox] });
    fireEvent.change(input);

    expect(addFiles).toHaveBeenCalledExactlyOnceWith([fox]);
  });
});
