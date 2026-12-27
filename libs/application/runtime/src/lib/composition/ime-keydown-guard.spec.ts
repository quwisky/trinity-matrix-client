import { EnvironmentInjector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { provideImeKeydownGuard } from './ime-keydown-guard';

describe('provideImeKeydownGuard', () => {
  const field = document.createElement('textarea');
  const onField = vi.fn();
  const onPage = vi.fn();

  beforeEach(() => {
    onField.mockReset();
    onPage.mockReset();
    document.body.append(field);
    field.addEventListener('keydown', onField);
    document.addEventListener('keydown', onPage);
    TestBed.configureTestingModule({ providers: [provideImeKeydownGuard()] });
    TestBed.inject(EnvironmentInjector);
  });

  afterEach(() => {
    field.removeEventListener('keydown', onField);
    document.removeEventListener('keydown', onPage);
    field.remove();
  });

  const press = (init: KeyboardEventInit) => {
    const event = new KeyboardEvent('keydown', {
      bubbles: true,
      cancelable: true,
      ...init,
    });
    field.dispatchEvent(event);
    return event;
  };

  it.each(['Escape', 'Tab', 'ArrowUp', 'ArrowDown'])(
    'keeps %s meant for the input method from the app',
    (key) => {
      const event = press({ key, isComposing: true });

      expect(onField).not.toHaveBeenCalled();
      expect(onPage).not.toHaveBeenCalled();
      expect(event.defaultPrevented).toBe(false);
    },
  );

  it('keeps the Escape WebKit sends after the composition ended from the app', () => {
    press({ key: 'Escape', keyCode: 229 });

    expect(onField).not.toHaveBeenCalled();
  });

  it('lets the same keys through outside a composition', () => {
    press({ key: 'Escape' });

    expect(onField).toHaveBeenCalledOnce();
    expect(onPage).toHaveBeenCalledOnce();
  });

  // Enter handlers check for themselves, and the rich text editor needs to see this one.
  it.each(['a', 'Enter'])('lets %s through in a composition', (key) => {
    press({ key, isComposing: true });

    expect(onField).toHaveBeenCalledOnce();
  });

  it('stops listening when the app is destroyed', () => {
    TestBed.resetTestingModule();

    press({ key: 'Escape', isComposing: true });

    expect(onField).toHaveBeenCalledOnce();
  });
});
