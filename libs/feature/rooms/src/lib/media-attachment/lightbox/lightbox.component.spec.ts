import { signal } from '@angular/core';
import { render } from '@trinity/testing';
import { TrnDialogRef } from '@trinity/components/overlay';
import { type PresentedMediaReference } from '@trinity/data-access/media';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { MediaSaveService } from '../media-save.service';
import { LightboxComponent, type LightboxSequence } from './lightbox.component';

const media = {
  id: 'm',
  kind: 'image',
  filename: 'pic.png',
  mimeType: 'image/png',
} as PresentedMediaReference;

async function renderLightbox(
  saving = signal(false),
  sequence?: LightboxSequence,
) {
  const isSaving = vi.fn(
    (m: PresentedMediaReference) => m === media && saving(),
  );
  const saveMedia = vi.fn();
  const close = vi.fn();
  const view = await render(LightboxComponent, {
    inputs: { src: 'blob:full', filename: 'pic.png', media, sequence },
    providers: [
      { provide: TrnDialogRef, useValue: { close } },
      { provide: MediaSaveService, useValue: { save: saveMedia, isSaving } },
    ],
  });
  const button = () =>
    view.container.querySelector<HTMLButtonElement>(
      '[data-testid="lightbox-download"]',
    )!;
  return { ...view, saveMedia, close, saving, button };
}

describe('LightboxComponent download', () => {
  it('offers a named download button that saves the opened media', async () => {
    const { button, saveMedia, close } = await renderLightbox();

    expect(button().getAttribute('aria-label')).toBe('Download image');
    button().click();

    expect(saveMedia).toHaveBeenCalledWith(media);
    // The click must not bubble to the host's close-on-click.
    expect(close).not.toHaveBeenCalled();
  });

  it('is busy and inert while its own item is saving, without closing the viewer', async () => {
    const { button, fixture, saving, saveMedia, close } =
      await renderLightbox();
    expect(button().getAttribute('aria-disabled')).toBeNull();

    saving.set(true);
    fixture.componentInstance.media();
    fixture.detectChanges();
    expect(button().getAttribute('aria-disabled')).toBe('true');
    expect(button().getAttribute('aria-busy')).toBe('true');

    button().click();
    expect(saveMedia).not.toHaveBeenCalled();
    // A tap during a save must not reach the host's close-on-click.
    expect(close).not.toHaveBeenCalled();
  });
});

describe('LightboxComponent touch', () => {
  const touch = (host: Element, type: string, init: PointerEventInit) =>
    host.dispatchEvent(
      new PointerEvent(type, {
        pointerType: 'touch',
        pointerId: 1,
        bubbles: true,
        ...init,
      }),
    );

  it('closes on a mouse click but a finger tap only toggles the controls', async () => {
    const { close, fixture } = await renderLightbox();
    const root = fixture.nativeElement as HTMLElement;

    root.click();
    expect(close).toHaveBeenCalledTimes(1);

    touch(root, 'pointerdown', { clientX: 20, clientY: 20 });
    touch(root, 'pointerup', { clientX: 20, clientY: 20 });
    root.click();
    expect(close).toHaveBeenCalledTimes(1);
    fixture.detectChanges();
    expect(root.classList).toContain('lightbox--bare');
  });

  it('keeps the explicit close working for a finger', async () => {
    const { close, fixture } = await renderLightbox();
    const root = fixture.nativeElement as HTMLElement;
    root
      .querySelector<HTMLButtonElement>('[data-testid="lightbox-close"]')!
      .click();
    expect(close).toHaveBeenCalledTimes(1);
  });

  const matrix = (root: HTMLElement) => {
    const m = root
      .querySelector<HTMLImageElement>('.lightbox__image')!
      .style.transform.match(
        // CSS serialises `translate(x, 0px)` as `translate(x)`.
        /translate\((-?[\d.]+)px(?:, (-?[\d.]+)px)?\) scale\(([\d.]+)\)/,
      )!;
    return { x: Number(m[1]), y: Number(m[2] ?? 0), scale: Number(m[3]) };
  };
  const sized = (root: HTMLElement, width: number, height: number) => {
    const img = root.querySelector<HTMLImageElement>('.lightbox__image')!;
    Object.defineProperty(img, 'clientWidth', {
      value: width,
      configurable: true,
    });
    Object.defineProperty(img, 'clientHeight', {
      value: height,
      configurable: true,
    });
  };
  const tapAt = (root: Element, id: number, x: number, y: number) => {
    touch(root, 'pointerdown', { pointerId: id, clientX: x, clientY: y });
    touch(root, 'pointerup', { pointerId: id, clientX: x, clientY: y });
  };

  it('brings hidden controls back on a key press or focus, without removing them', async () => {
    const { fixture } = await renderLightbox();
    const root = fixture.nativeElement as HTMLElement;
    tapAt(root, 1, 20, 20);
    fixture.detectChanges();
    expect(root.classList).toContain('lightbox--bare');
    root.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }),
    );
    fixture.detectChanges();
    expect(root.classList).not.toContain('lightbox--bare');

    tapAt(root, 1, 20, 20);
    fixture.detectChanges();
    expect(root.classList).toContain('lightbox--bare');
    root
      .querySelector<HTMLButtonElement>('[data-testid="lightbox-close"]')!
      .dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    fixture.detectChanges();
    expect(root.classList).not.toContain('lightbox--bare');
  });

  it('keeps a click with no finger before it, such as an assistive activation', async () => {
    const { fixture, close } = await renderLightbox();
    const root = fixture.nativeElement as HTMLElement;
    tapAt(root, 1, 20, 20);
    await new Promise((resolve) => setTimeout(resolve, 600));
    root.click();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('carries on from the current view when one finger of a pinch is cancelled', async () => {
    const { fixture } = await renderLightbox();
    const root = fixture.nativeElement as HTMLElement;
    sized(root, 400, 800);
    // jsdom knows one pointer only and refuses to capture a second.
    const capture = vi
      .spyOn(Element.prototype, 'setPointerCapture')
      .mockImplementation(() => undefined);
    onTestFinished(() => capture.mockRestore());
    touch(root, 'pointerdown', { pointerId: 1, clientX: 100, clientY: 0 });
    touch(root, 'pointerdown', { pointerId: 2, clientX: 200, clientY: 0 });
    touch(root, 'pointermove', { pointerId: 2, clientX: 300, clientY: 0 });
    const pinched = matrix(root);
    expect(pinched.scale).toBeGreaterThan(1);

    touch(root, 'pointercancel', { pointerId: 2, clientX: 300, clientY: 0 });
    expect(matrix(root)).toEqual(pinched);
    touch(root, 'pointermove', { pointerId: 1, clientX: 100, clientY: 0 });
    // The remaining finger has not moved, so the image has not either.
    expect(matrix(root)).toEqual(pinched);
  });

  it('re-clamps a zoomed image when the viewer resizes', async () => {
    const { fixture } = await renderLightbox();
    const root = fixture.nativeElement as HTMLElement;
    sized(root, 400, 800);
    tapAt(root, 1, 100, 0);
    tapAt(root, 1, 100, 0);
    const zoomed = matrix(root);
    expect(zoomed.scale).toBeGreaterThan(1);
    expect(zoomed.x).toBeLessThan(-100);

    sized(root, 100, 200);
    window.dispatchEvent(new Event('resize'));
    const refit = matrix(root);
    expect(Math.abs(refit.x)).toBeLessThanOrEqual(
      ((refit.scale - 1) * 100) / 2,
    );
  });

  it('does not dismiss from a release after the finger came back up', async () => {
    const { fixture, close } = await renderLightbox();
    const root = fixture.nativeElement as HTMLElement;
    touch(root, 'pointerdown', { pointerId: 1, clientX: 0, clientY: 100 });
    touch(root, 'pointermove', { pointerId: 1, clientX: 0, clientY: 400 });
    touch(root, 'pointermove', { pointerId: 1, clientX: 0, clientY: 90 });
    touch(root, 'pointerup', { pointerId: 1, clientX: 0, clientY: 90 });
    expect(close).not.toHaveBeenCalled();
    expect(matrix(root).y).toBe(0);
  });

  it('moves focus off a control before a tap hides it, so Enter cannot act unseen', async () => {
    const { fixture } = await renderLightbox();
    const root = fixture.nativeElement as HTMLElement;
    const closeButton = root.querySelector<HTMLButtonElement>(
      '[data-testid="lightbox-close"]',
    )!;
    closeButton.focus();
    expect(document.activeElement).toBe(closeButton);

    tapAt(root, 1, 20, 20);
    fixture.detectChanges();
    expect(root.classList).toContain('lightbox--bare');
    expect(document.activeElement).not.toBe(closeButton);
  });
});

describe('LightboxComponent zoom', () => {
  const parts = (root: HTMLElement) => {
    const image = root.querySelector<HTMLImageElement>('.lightbox__image')!;
    const button = (id: string) =>
      root.querySelector<HTMLButtonElement>(`[data-testid="lightbox-${id}"]`)!;
    const scale = () =>
      Number(/scale\(([\d.]+)\)/.exec(image.style.transform)?.[1] ?? 1);
    return { image, button, scale };
  };
  const mouse = (target: Element, type: string, x: number, button = 0) =>
    target.dispatchEvent(
      new PointerEvent(type, {
        pointerType: 'mouse',
        pointerId: 1,
        clientX: x,
        clientY: 0,
        button,
        bubbles: true,
      }),
    );
  const drag = (image: Element, button = 0) => {
    mouse(image, 'pointerdown', 0, button);
    mouse(image, 'pointermove', 30, button);
    mouse(image, 'pointerup', 30, button);
  };
  // From the document: after a click, focus is on the dialog around the viewer, not inside it.
  const key = (_root: Element, value: string) =>
    document.body.dispatchEvent(
      new KeyboardEvent('keydown', { key: value, bubbles: true }),
    );

  it('zooms in on a click on the image and closes on a click on the matte', async () => {
    const { fixture, close } = await renderLightbox();
    const root = fixture.nativeElement as HTMLElement;
    const { image, scale } = parts(root);
    image.click();
    expect(scale()).toBe(1.5);
    expect(close).not.toHaveBeenCalled();
    root.click();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('goes back to fit on a click at the maximum', async () => {
    const { fixture } = await renderLightbox();
    const { image, scale } = parts(fixture.nativeElement);
    for (let i = 0; i < 4; i++) image.click();
    expect(scale()).toBe(4);
    image.click();
    expect(scale()).toBe(1);
  });

  it('zooms on the wheel and keeps it from the page', async () => {
    const { fixture } = await renderLightbox();
    const root = fixture.nativeElement as HTMLElement;
    const wheel = new WheelEvent('wheel', {
      deltaY: -200,
      ctrlKey: true,
      cancelable: true,
      bubbles: true,
    });
    parts(root).image.dispatchEvent(wheel);
    expect(wheel.defaultPrevented).toBe(true);
    expect(parts(root).scale()).toBeGreaterThan(1);
  });

  it('zooms with + and - and resets with 0', async () => {
    const { fixture } = await renderLightbox();
    const root = fixture.nativeElement as HTMLElement;
    const { scale } = parts(root);
    key(root, '+');
    expect(scale()).toBe(1.5);
    key(root, '-');
    expect(scale()).toBe(1);
    key(root, '=');
    key(root, '+');
    key(root, '0');
    expect(scale()).toBe(1);
  });

  it('leaves keys typed into a field, or in another dialog above it, alone', async () => {
    const { fixture } = await renderLightbox();
    const { scale } = parts(fixture.nativeElement);
    const other = document.createElement('div');
    other.setAttribute('role', 'dialog');
    const field = document.createElement('input');
    other.append(field, document.createElement('button'));
    document.body.append(other);
    for (const target of [field, other.querySelector('button')!]) {
      const press = new KeyboardEvent('keydown', {
        key: '+',
        bubbles: true,
        cancelable: true,
      });
      target.dispatchEvent(press);
      expect(press.defaultPrevented).toBe(false);
    }
    expect(scale()).toBe(1);
    other.remove();
  });

  it('steps with the zoom buttons and marks them at their limits', async () => {
    const { fixture, close } = await renderLightbox();
    const root = fixture.nativeElement as HTMLElement;
    const { button, scale } = parts(root);
    fixture.detectChanges();
    expect(button('zoom-out').getAttribute('aria-disabled')).toBe('true');
    button('zoom-in').click();
    fixture.detectChanges();
    expect(scale()).toBe(1.5);
    expect(close).not.toHaveBeenCalled();
    expect(button('zoom-out').getAttribute('aria-disabled')).toBeNull();
    for (let i = 0; i < 4; i++) button('zoom-in').click();
    fixture.detectChanges();
    expect(scale()).toBe(4);
    expect(button('zoom-in').getAttribute('aria-disabled')).toBe('true');
    button('zoom-in').click();
    expect(scale()).toBe(4);
  });

  it('pans a zoomed image with a mouse drag without zooming or closing', async () => {
    const { fixture, close } = await renderLightbox();
    const root = fixture.nativeElement as HTMLElement;
    const { image, button, scale } = parts(root);
    button('zoom-in').click();
    mouse(image, 'pointerdown', 0);
    mouse(image, 'pointermove', 30);
    mouse(image, 'pointerup', 30);
    image.click();
    expect(scale()).toBe(1.5);
    expect(close).not.toHaveBeenCalled();
  });

  it('zooms on the next click once a drag whose own click never came is over', async () => {
    const { fixture } = await renderLightbox();
    const { image, button, scale } = parts(fixture.nativeElement);
    button('zoom-in').click();
    drag(image);
    await new Promise((resolve) => setTimeout(resolve, 600));
    image.click();
    expect(scale()).toBe(2.25);
  });

  it('does not pan with the right mouse button', async () => {
    const { fixture } = await renderLightbox();
    const { image, button, scale } = parts(fixture.nativeElement);
    button('zoom-in').click();
    drag(image, 2);
    image.click();
    expect(scale()).toBe(2.25);
  });

  it('zooms an assistive click, which has no pointer position, about the centre', async () => {
    const { fixture } = await renderLightbox();
    const root = fixture.nativeElement as HTMLElement;
    const { image } = parts(root);
    for (const [name, value] of [
      ['clientWidth', 400],
      ['clientHeight', 800],
    ] as const) {
      Object.defineProperty(image, name, { value, configurable: true });
    }
    root.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 400, height: 800 }) as DOMRect;
    image.dispatchEvent(
      new MouseEvent('click', {
        bubbles: true,
        detail: 0,
        clientX: 0,
        clientY: 0,
      }),
    );
    expect(image.style.transform).toBe('translate(0px) scale(1.5)');
  });
});

describe('LightboxComponent sequence', () => {
  const other = { ...media, id: 'o', filename: 'older.png' };
  const key = (value: string, repeat = false) => {
    const event = new KeyboardEvent('keydown', {
      key: value,
      repeat,
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(event);
    return event;
  };
  const touch = (host: Element, type: string, clientX: number) =>
    host.dispatchEvent(
      new PointerEvent(type, {
        pointerType: 'touch',
        pointerId: 1,
        clientX,
        clientY: 200,
        bubbles: true,
      }),
    );

  async function renderSequence() {
    const shown = signal({ src: 'blob:full', media });
    const previous = signal(true);
    const next = signal<'ready' | 'loading' | 'none'>('ready');
    const pending = signal<'previous' | 'next' | null>(null);
    const failed = signal(false);
    const step = vi.fn();
    const view = await renderLightbox(signal(false), {
      shown,
      previous,
      next,
      pending,
      failed,
      step,
    });
    const root = view.fixture.nativeElement as HTMLElement;
    const button = (name: string) =>
      root.querySelector<HTMLButtonElement>(
        `[data-testid="lightbox-${name}"]`,
      )!;
    const status = () => root.querySelector('[data-testid="lightbox-status"]');
    return {
      ...view,
      root,
      button,
      status,
      shown,
      previous,
      next,
      pending,
      failed,
      step,
    };
  }

  it('has no Previous or Next for an image opened on its own, and leaves the arrows alone', async () => {
    const { fixture } = await renderLightbox();
    const root = fixture.nativeElement as HTMLElement;

    expect(root.querySelector('[data-testid="lightbox-next"]')).toBeNull();
    expect(root.querySelector('[data-testid="lightbox-previous"]')).toBeNull();
    expect(root.querySelector('[aria-live]')).toBeNull();
    expect(key('ArrowRight').defaultPrevented).toBe(false);
    expect(key('ArrowLeft').defaultPrevented).toBe(false);
  });

  it('steps with the named buttons without closing the viewer', async () => {
    const { button, step, close } = await renderSequence();

    expect(button('previous').getAttribute('aria-label')).toBe(
      'Previous photo',
    );
    expect(button('next').getAttribute('aria-label')).toBe('Next photo');
    button('next').click();
    button('previous').click();

    expect(step.mock.calls).toEqual([['next'], ['previous']]);
    expect(close).not.toHaveBeenCalled();
  });

  it('steps with the arrow keys: right for the next, left for the previous', async () => {
    const { step } = await renderSequence();

    expect(key('ArrowRight').defaultPrevented).toBe(true);
    key('ArrowLeft');

    expect(step.mock.calls).toEqual([['next'], ['previous']]);
  });

  it('mirrors the arrow keys where the app reads right to left', async () => {
    const { root, step } = await renderSequence();
    root.style.direction = 'rtl';

    key('ArrowRight');

    expect(step.mock.calls).toEqual([['previous']]);
  });

  it('leaves the arrows to a zoomed image, and fits the image before a button steps', async () => {
    const { root, button, step } = await renderSequence();
    const image = root.querySelector<HTMLImageElement>('.lightbox__image')!;

    key('+');
    key('ArrowRight');
    expect(step).not.toHaveBeenCalled();

    button('next').click();
    expect(step).toHaveBeenCalledExactlyOnceWith('next');
    expect(image.style.transform).toContain('scale(1)');
  });

  it('marks an end and a read in progress, and does not step there', async () => {
    const { fixture, button, previous, next, step, close } =
      await renderSequence();

    previous.set(false);
    next.set('loading');
    fixture.detectChanges();

    expect(button('previous').getAttribute('aria-disabled')).toBe('true');
    expect(button('next').getAttribute('aria-disabled')).toBe('true');
    expect(button('next').getAttribute('aria-busy')).toBe('true');

    button('previous').click();
    button('next').click();
    key('ArrowLeft');
    key('ArrowRight');
    expect(step).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();

    next.set('none');
    fixture.detectChanges();
    expect(button('next').getAttribute('aria-disabled')).toBe('true');
    expect(button('next').getAttribute('aria-busy')).toBeNull();
  });

  it('does not step on a held arrow key', async () => {
    const { step } = await renderSequence();

    expect(key('ArrowRight', true).defaultPrevented).toBe(true);
    key('ArrowLeft', true);

    expect(step).not.toHaveBeenCalled();
  });

  it('marks the button whose image is loading, and does not step that way again', async () => {
    const { fixture, button, status, pending, step } = await renderSequence();

    pending.set('previous');
    fixture.detectChanges();

    expect(button('previous').getAttribute('aria-busy')).toBe('true');
    expect(button('previous').getAttribute('aria-disabled')).toBe('true');
    expect(button('next').getAttribute('aria-busy')).toBeNull();
    expect(status()?.textContent).toBe('Loading photo…');

    button('previous').click();
    key('ArrowLeft');
    expect(step).not.toHaveBeenCalled();

    button('next').click();
    expect(step).toHaveBeenCalledExactlyOnceWith('next');

    pending.set('next');
    fixture.detectChanges();
    expect(button('next').getAttribute('aria-busy')).toBe('true');
    expect(button('next').getAttribute('aria-disabled')).toBe('true');
  });

  it('shows and announces a step that failed, over the image it kept', async () => {
    const { fixture, root, status, failed } = await renderSequence();
    const notice = () => root.querySelector('[data-testid="lightbox-failed"]');
    expect(notice()).toBeNull();

    failed.set(true);
    fixture.detectChanges();

    expect(notice()?.textContent).toContain('Could not open image');
    expect(status()?.textContent).toBe('Could not open image');
    expect(root.querySelector('.lightbox__image')?.getAttribute('src')).toBe(
      'blob:full',
    );
  });

  it('announces the image shown, politely, as the sequence moves', async () => {
    const { fixture, status, shown } = await renderSequence();
    expect(status()?.getAttribute('aria-live')).toBe('polite');
    expect(status()?.classList).toContain('sr-only');
    expect(status()?.textContent).toBe('pic.png');

    shown.set({ src: 'blob:older', media: other });
    fixture.detectChanges();

    expect(status()?.textContent).toBe('older.png');
  });

  it('shows, names and downloads the image the sequence is at', async () => {
    const { fixture, root, shown, saveMedia } = await renderSequence();

    shown.set({ src: 'blob:older', media: other });
    fixture.detectChanges();

    const image = root.querySelector<HTMLImageElement>('.lightbox__image')!;
    expect(image.getAttribute('src')).toBe('blob:older');
    expect(image.alt).toBe('older.png');
    root
      .querySelector<HTMLButtonElement>('[data-testid="lightbox-download"]')!
      .click();
    expect(saveMedia).toHaveBeenCalledExactlyOnceWith(other);
  });

  it('steps on a sideways swipe at rest: towards the left for the next', async () => {
    const { root, step } = await renderSequence();

    touch(root, 'pointerdown', 300);
    touch(root, 'pointermove', 150);
    touch(root, 'pointerup', 150);
    touch(root, 'pointerdown', 100);
    touch(root, 'pointermove', 250);
    touch(root, 'pointerup', 250);

    expect(step.mock.calls).toEqual([['next'], ['previous']]);
  });
});
