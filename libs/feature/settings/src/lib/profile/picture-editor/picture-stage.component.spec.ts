import {
  UnsupportedPhotoError,
  type OpenedPicture,
} from '@trinity/data-access/media';
import { render, screen } from '@trinity/testing';
import { ZOOM_STEP } from '@trinity/util/ui';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from 'vitest';
import { PictureStageComponent } from './picture-stage.component';
import { CENTRED } from './placement';

const CIRCLE = new DOMRect(100, 50, 200, 200);
/** The circle's centre on the page. */
const CENTRE = { clientX: 200, clientY: 150 };

const still = (width = 4000, height = 2000) => {
  const bitmap = { width, height, close: vi.fn() };
  return {
    kind: 'still',
    bitmap: bitmap as unknown as ImageBitmap,
  } satisfies OpenedPicture;
};
const animated = (name = 'me.gif') =>
  ({
    kind: 'animated',
    file: new File(['gif'], name, { type: 'image/gif' }),
  }) satisfies OpenedPicture;

describe('PictureStageComponent', () => {
  let drawImage: Mock;
  let finishEncoding: (() => void)[];

  beforeEach(() => {
    drawImage = vi.fn();
    finishEncoding = [];
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
      CIRCLE,
    );
    vi.spyOn(HTMLElement.prototype, 'setPointerCapture').mockReturnValue();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      translate: vi.fn(),
      rotate: vi.fn(),
      scale: vi.fn(),
      drawImage,
      getImageData: () => ({ data: [0, 0, 0, 255] }),
    } as unknown as RenderingContext);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(
      (done, type) =>
        void finishEncoding.push(() => done(new Blob(['jpeg'], { type }))),
    );
    let urls = 0;
    vi.spyOn(URL, 'createObjectURL').mockImplementation(
      () => `blob:picture-${++urls}`,
    );
    vi.spyOn(URL, 'revokeObjectURL').mockReturnValue();
  });

  afterEach(() => vi.restoreAllMocks());

  async function renderStage(picture: OpenedPicture = still()) {
    const { fixture } = await render(PictureStageComponent, {
      inputs: { picture, label: 'Your picture. Arrow keys move it.' },
    });
    const component = fixture.componentInstance;
    const stage = screen.getByTestId('picture-stage');
    const pointer = (type: string, init: PointerEventInit) =>
      stage.dispatchEvent(
        new PointerEvent(type, { bubbles: true, pointerId: 1, ...init }),
      );
    const wheel = (init: WheelEventInit) => {
      const event = new WheelEvent('wheel', { cancelable: true, ...init });
      stage.dispatchEvent(event);
      return event;
    };
    const press = (key: string, init: KeyboardEventInit = {}) => {
      const event = new KeyboardEvent('keydown', {
        key,
        cancelable: true,
        ...init,
      });
      stage.dispatchEvent(event);
      return event;
    };
    const setInput = (name: string, value: unknown) => {
      fixture.componentRef.setInput(name, value);
      fixture.detectChanges();
    };
    return { fixture, component, stage, pointer, wheel, press, setInput };
  }

  it('can be focused and has its name', async () => {
    const { stage } = await renderStage();

    expect(
      screen.getByRole('group', { name: 'Your picture. Arrow keys move it.' }),
    ).toBe(stage);
    expect(stage.tabIndex).toBe(0);
  });

  describe('dragging', () => {
    it.each(['mouse', 'pen', 'touch'])(
      'moves the picture with the %s and stops at its edge',
      async (pointerType) => {
        const { component, pointer } = await renderStage();

        pointer('pointerdown', { pointerType, clientX: 10, clientY: 10 });
        pointer('pointermove', { pointerType, clientX: 60, clientY: 30 });
        expect(component.placement()).toEqual({ ...CENTRED, x: 0.25 });

        pointer('pointermove', { pointerType, clientX: 900, clientY: 30 });
        expect(component.placement()).toEqual({ ...CENTRED, x: 0.5 });
      },
    );

    it('ends when the pointer lifts', async () => {
      const { component, pointer } = await renderStage();

      pointer('pointerdown', { clientX: 10 });
      pointer('pointermove', { clientX: 60 });
      pointer('pointerup', { clientX: 60 });
      pointer('pointermove', { clientX: 10 });

      expect(component.placement().x).toBe(0.25);
    });

    it('ends and keeps the placement when the pointer is cancelled', async () => {
      const { component, pointer } = await renderStage();

      pointer('pointerdown', { clientX: 10 });
      pointer('pointermove', { clientX: 60 });
      pointer('pointercancel', { clientX: 0 });
      pointer('pointermove', { clientX: 10 });

      expect(component.placement().x).toBe(0.25);
    });

    it('needs the main mouse button', async () => {
      const { component, pointer } = await renderStage();

      pointer('pointerdown', { pointerType: 'mouse', button: 2, clientX: 10 });
      pointer('pointermove', { pointerType: 'mouse', clientX: 60 });

      expect(component.placement()).toEqual(CENTRED);
    });

    it('goes on from where the wheel put the picture meanwhile', async () => {
      const { component, pointer, wheel } = await renderStage();

      pointer('pointerdown', CENTRE);
      wheel({ ...CENTRE, deltaY: -Math.log(2) / 0.002 });
      pointer('pointermove', { clientX: 220, clientY: 150 });

      expect(component.placement().scale).toBeCloseTo(2);
      expect(component.placement().x).toBeCloseTo(0.1);
    });
  });

  describe('pinching', () => {
    it('zooms about the point between the fingers', async () => {
      const { component, pointer } = await renderStage();

      // Between them: 0.25 to the right of the circle's centre.
      pointer('pointerdown', { pointerId: 1, clientX: 230, clientY: 150 });
      pointer('pointerdown', { pointerId: 2, clientX: 270, clientY: 150 });
      pointer('pointermove', { pointerId: 1, clientX: 210, clientY: 150 });
      pointer('pointermove', { pointerId: 2, clientX: 290, clientY: 150 });

      expect(component.placement().scale).toBeCloseTo(2);
      expect(component.placement().x).toBeCloseTo(-0.25);
      expect(component.placement().y).toBeCloseTo(0);
    });

    it('goes on as a drag without a jump when one finger lifts', async () => {
      const { component, pointer } = await renderStage();
      pointer('pointerdown', { pointerId: 1, clientX: 230, clientY: 150 });
      pointer('pointerdown', { pointerId: 2, clientX: 270, clientY: 150 });
      pointer('pointermove', { pointerId: 2, clientX: 310, clientY: 150 });
      const pinched = component.placement();

      pointer('pointerup', { pointerId: 1, clientX: 230, clientY: 150 });
      pointer('pointermove', { pointerId: 2, clientX: 310, clientY: 150 });
      expect(component.placement().scale).toBe(pinched.scale);
      expect(component.placement().x).toBeCloseTo(pinched.x);

      pointer('pointermove', { pointerId: 2, clientX: 330, clientY: 150 });
      expect(component.placement().x).toBeCloseTo(pinched.x + 0.1);
    });
  });

  it('zooms at the pointer with the wheel instead of scrolling the page', async () => {
    const { component, wheel } = await renderStage();

    const event = wheel({
      clientX: 250,
      clientY: 150,
      deltaY: -Math.log(2) / 0.002,
    });

    expect(event.defaultPrevented).toBe(true);
    expect(component.placement().scale).toBeCloseTo(2);
    expect(component.placement().x).toBeCloseTo(-0.25);
  });

  describe('keys', () => {
    it.each([
      ['ArrowLeft', -0.05, 0],
      ['ArrowRight', 0.05, 0],
      ['ArrowUp', 0, -0.05],
      ['ArrowDown', 0, 0.05],
    ])('%s moves the picture that way', async (key, x, y) => {
      const { component, press } = await renderStage();
      component.zoomTo(2);

      expect(press(key).defaultPrevented).toBe(true);

      expect(component.placement().x).toBeCloseTo(x);
      expect(component.placement().y).toBeCloseTo(y);
    });

    it.each(['+', '='])('%s zooms in and - back out', async (key) => {
      const { component, press } = await renderStage();

      expect(press(key).defaultPrevented).toBe(true);
      expect(component.placement().scale).toBe(ZOOM_STEP);

      expect(press('-').defaultPrevented).toBe(true);
      expect(component.placement().scale).toBe(1);
    });

    it.each([
      ['a', {}],
      ['Tab', {}],
      ['ArrowRight', { altKey: true }],
      ['+', { ctrlKey: true }],
      ['-', { metaKey: true }],
    ])('leaves %s with %o alone', async (key, modifiers) => {
      const { component, press } = await renderStage();

      expect(press(key, modifiers).defaultPrevented).toBe(false);
      expect(component.placement()).toEqual(CENTRED);
    });
  });

  it('zooms about the centre from outside, between 1 and 4 times', async () => {
    const { component } = await renderStage();
    component.placement.set({ ...CENTRED, x: 0.25 });

    component.zoomTo(2);
    expect(component.placement()).toEqual({ ...CENTRED, scale: 2, x: 0.5 });

    component.zoomTo(9);
    expect(component.placement().scale).toBe(4);
    component.zoomTo(0);
    expect(component.placement().scale).toBe(1);
  });

  it('turns to the right about the centre', async () => {
    const { component } = await renderStage();
    component.placement.set({ scale: 2, x: 1.2, y: -0.3, turns: 0 });

    component.turn();

    expect(component.placement()).toEqual({
      scale: 2,
      x: 0.3,
      y: 1.2,
      turns: 1,
    });
  });

  it.each([
    ['disabled', still(), true],
    ['animated', animated(), false],
  ])('changes nothing while %s', async (_label, picture, disabled) => {
    const { component, pointer, wheel, press, setInput } =
      await renderStage(picture);
    setInput('disabled', disabled);

    pointer('pointerdown', { clientX: 10 });
    pointer('pointermove', { clientX: 60 });
    pointer('pointerup', { clientX: 60 });
    expect(wheel({ ...CENTRE, deltaY: -300 }).defaultPrevented).toBe(false);
    expect(press('ArrowRight').defaultPrevented).toBe(false);
    press('+');
    component.zoomTo(3);
    component.turn();

    expect(component.placement()).toEqual(CENTRED);
  });

  it('drops a drag when it gets disabled', async () => {
    const { component, pointer, setInput } = await renderStage();
    pointer('pointerdown', { clientX: 10 });

    setInput('disabled', true);
    pointer('pointermove', { clientX: 60 });
    setInput('disabled', false);
    pointer('pointermove', { clientX: 90 });

    expect(component.placement()).toEqual(CENTRED);
  });

  it('draws a picture once and frees its bitmap', async () => {
    const picture = still(300, 200);
    const { component, stage } = await renderStage(picture);
    component.turn();
    component.zoomTo(2);

    const canvas = stage.querySelector('canvas');
    expect(canvas).toMatchObject({ width: 300, height: 200 });
    expect(drawImage.mock.calls).toEqual([[picture.bitmap, 0, 0]]);
    expect(picture.bitmap.close).toHaveBeenCalledOnce();
  });

  it.each([
    [
      'the stage goes away',
      ({ fixture }: Awaited<ReturnType<typeof renderStage>>) =>
        fixture.destroy(),
    ],
    [
      'an animated picture replaces it',
      ({ setInput }: Awaited<ReturnType<typeof renderStage>>) =>
        setInput('picture', animated()),
    ],
  ])('frees the memory of the canvas when %s', async (_when, leave) => {
    const rendered = await renderStage();
    const canvas = rendered.stage.querySelector('canvas');

    leave(rendered);

    expect(canvas).toMatchObject({ width: 0, height: 0 });
  });

  it('gives the canvas the size of the next still picture', async () => {
    const { stage, setInput } = await renderStage();

    setInput('picture', still(500, 400));

    expect(stage.querySelector('canvas')).toMatchObject({
      width: 500,
      height: 400,
    });
  });

  it('gives the canvas its size, and the placement after a zoom, a move and a turn', async () => {
    const { fixture, component, stage, pointer } = await renderStage();

    component.zoomTo(2);
    pointer('pointerdown', { clientX: 10, clientY: 10 });
    pointer('pointermove', { clientX: 60, clientY: 30 });
    component.turn();
    fixture.detectChanges();

    const style = stage.querySelector('canvas')!.style;
    const shown = (name: string) => Number(style.getPropertyValue(name));
    expect(shown('--width')).toBe(2);
    expect(shown('--height')).toBe(1);
    expect(shown('--scale')).toBe(2);
    expect(shown('--x')).toBeCloseTo(-0.1);
    expect(shown('--y')).toBeCloseTo(0.25);
    expect(shown('--turns')).toBe(1);
  });

  it('keeps the placement finite while the circle has no size', async () => {
    vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockReturnValue(
      new DOMRect(200, 150, 0, 0),
    );
    const { component, pointer, wheel } = await renderStage();

    pointer('pointerdown', CENTRE);
    pointer('pointermove', { clientX: 250, clientY: 150 });
    expect(component.placement()).toEqual(CENTRED);

    wheel({ ...CENTRE, deltaY: -Math.log(2) / 0.002 });
    expect(component.placement().scale).toBeCloseTo(2);
    expect(component.placement().x).toBeCloseTo(0);
    expect(component.placement().y).toBeCloseTo(0);
  });

  it('starts a new picture in the centre', async () => {
    const { component, press, setInput } = await renderStage();
    component.zoomTo(3);
    component.turn();
    const next = still(50, 4000);

    setInput('picture', next);

    expect(component.placement()).toEqual(CENTRED);
    expect(drawImage).toHaveBeenLastCalledWith(next.bitmap, 0, 0);
    expect(next.bitmap.close).toHaveBeenCalledOnce();
    // The new picture's own limits: it is upright.
    press('ArrowRight');
    press('ArrowDown');
    expect(component.placement()).toEqual({ ...CENTRED, y: 0.05 });
  });

  it('shows an animated picture from its file and frees each URL', async () => {
    const { fixture, stage, setInput } = await renderStage(animated('a.gif'));
    const shown = () => stage.querySelector('img')?.getAttribute('src');
    expect(shown()).toBe('blob:picture-1');

    setInput('picture', animated('b.gif'));
    expect(shown()).toBe('blob:picture-2');
    expect(vi.mocked(URL.revokeObjectURL).mock.calls).toEqual([
      ['blob:picture-1'],
    ]);

    fixture.destroy();
    expect(URL.revokeObjectURL).toHaveBeenLastCalledWith('blob:picture-2');
  });

  it('can be moved again when a still picture follows an animated one', async () => {
    const { component, stage, press, setInput } = await renderStage(animated());

    setInput('picture', still());
    press('ArrowRight');

    expect(stage.querySelector('img')).toBeNull();
    expect(component.placement().x).toBe(0.05);
  });

  describe('result', () => {
    it('is the chosen square, even when the stage is gone by then', async () => {
      const { fixture, component, stage } = await renderStage();
      const canvas = stage.querySelector('canvas');
      component.placement.set({ ...CENTRED, x: 0.5 });

      const result = component.result();
      fixture.destroy();
      finishEncoding.forEach((finish) => finish());

      expect((await result).type).toBe('image/jpeg');
      expect(drawImage).toHaveBeenLastCalledWith(canvas, -1000, -1000);
    });

    it('is the file itself for an animated picture', async () => {
      const picture = animated();
      const { component } = await renderStage(picture);

      expect(await component.result()).toBe(picture.file);
    });

    it('is refused when the picture could not be drawn', async () => {
      vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(null);
      const { component } = await renderStage();

      await expect(component.result()).rejects.toThrow();
    });

    it('is refused when drawing the next picture throws, and its bitmap is freed', async () => {
      const { component, setInput } = await renderStage();
      const broken = still();
      drawImage.mockImplementation(() => {
        throw new Error('detached');
      });

      setInput('picture', broken);

      expect(broken.bitmap.close).toHaveBeenCalledOnce();
      await expect(component.result()).rejects.toBeInstanceOf(
        UnsupportedPhotoError,
      );
    });
  });
});
