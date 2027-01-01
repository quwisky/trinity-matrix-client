import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  input,
  model,
  signal,
  viewChild,
} from '@angular/core';
import {
  cropPicture,
  UnsupportedPhotoError,
  type OpenedPicture,
} from '@trinity/data-access/media';
import {
  clampScale,
  wheelScale,
  ZOOM_STEP,
  zoomAbout,
  type ViewPoint,
} from '@trinity/util/ui';
import {
  CENTRED,
  clampPlacement,
  coverSize,
  cropOf,
  turnRight,
  type PictureSize,
  type Placement,
} from './placement';

const ARROW_STEP = 0.05;
/** Two pointers at the same spot still have a distance to divide by. */
const MIN_FINGER_DISTANCE = 0.01;
const CIRCLE_CENTRE: ViewPoint = { x: 0, y: 0 };

interface Fingers {
  readonly middle: ViewPoint;
  readonly distance: number;
}

/** Where the pointers took hold of the picture, and where it was then. */
interface Grip {
  readonly fingers: Fingers;
  readonly from: Placement;
  /** Where the pointers have moved it since. */
  readonly to: Placement;
}

/** A picture that is moved, zoomed and turned behind the circle others will see it in. */
@Component({
  selector: 'trn-picture-stage',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    role: 'group',
    tabindex: '0',
    'data-testid': 'picture-stage',
    '[attr.aria-label]': 'label()',
    '[class.movable]': 'movable()',
    '(pointerdown)': 'pointerDown($event)',
    '(pointermove)': 'pointerMove($event)',
    '(pointerup)': 'pointerEnd($event)',
    '(pointercancel)': 'pointerEnd($event)',
    '(wheel)': 'wheel($event)',
    '(keydown)': 'keydown($event)',
  },
  templateUrl: './picture-stage.component.html',
  styleUrl: './picture-stage.component.scss',
})
export class PictureStageComponent {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly canvas = viewChild<ElementRef<HTMLCanvasElement>>('canvas');
  private readonly circle =
    viewChild.required<ElementRef<HTMLElement>>('circle');
  /** Null for an animated picture, and for one that could not be drawn. */
  private readonly drawnSize = signal<PictureSize | null>(null);
  private readonly pointers = new Map<number, ViewPoint>();

  /** Null until the next move, when a pointer was added or taken away. */
  private grip: Grip | null = null;

  protected readonly animatedUrl = signal<string | null>(null);
  protected readonly movable = computed(
    () => !this.disabled() && this.drawnSize() !== null,
  );
  protected readonly cover = computed(() =>
    coverSize(this.drawnSize() ?? { width: 1, height: 1 }),
  );

  /** The stage takes the bitmap over and closes it, so give each picture to one stage only. */
  readonly picture = input.required<OpenedPicture>();
  readonly label = input.required<string>();
  readonly disabled = input(false);
  readonly placement = model<Placement>(CENTRED);

  constructor() {
    effect((onCleanup) => {
      const picture = this.picture();
      const canvas = this.canvas()?.nativeElement;
      this.placement.set(CENTRED);
      this.drawnSize.set(
        canvas && picture.kind === 'still'
          ? drawOnce(picture.bitmap, canvas)
          : null,
      );
      onCleanup(() => canvas && freeMemory(canvas));
    });
    effect((onCleanup) => {
      const picture = this.picture();
      const url =
        picture.kind === 'animated' ? URL.createObjectURL(picture.file) : null;
      this.animatedUrl.set(url);
      onCleanup(() => url && URL.revokeObjectURL(url));
    });
  }

  /** Zooms about the circle's centre. */
  zoomTo(scale: number): void {
    this.zoomAt(CIRCLE_CENTRE, scale);
  }

  turn(): void {
    this.place(turnRight(this.placement()));
  }

  /** The chosen square, or an animated picture as it is. */
  async result(): Promise<File> {
    const picture = this.picture();
    if (picture.kind === 'animated') return picture.file;
    const canvas = this.canvas()?.nativeElement;
    const size = this.drawnSize();
    if (!canvas || !size) throw new UnsupportedPhotoError();
    return cropPicture(canvas, cropOf(this.placement(), size));
  }

  protected pointerDown(event: PointerEvent): void {
    if (!this.movable() || event.button !== 0) return;
    this.host.nativeElement.setPointerCapture(event.pointerId);
    this.pointers.set(event.pointerId, this.point(event));
    this.grip = null;
  }

  protected pointerMove(event: PointerEvent): void {
    if (!this.pointers.has(event.pointerId)) return;
    if (!this.movable()) {
      this.pointers.clear();
      return;
    }
    const { fingers: start, from } = this.currentGrip();
    this.pointers.set(event.pointerId, this.point(event));
    const now = this.fingers();
    const scale = clampScale((from.scale * now.distance) / start.distance);
    const zoomed = zoomAbout(from, scale, start.middle);
    this.place({
      scale,
      x: zoomed.x + now.middle.x - start.middle.x,
      y: zoomed.y + now.middle.y - start.middle.y,
      turns: from.turns,
    });
    this.grip = { fingers: start, from, to: this.placement() };
  }

  protected pointerEnd(event: PointerEvent): void {
    this.pointers.delete(event.pointerId);
    this.grip = null;
  }

  protected wheel(event: WheelEvent): void {
    if (!this.movable()) return;
    event.preventDefault();
    this.zoomAt(
      this.point(event),
      wheelScale(this.placement().scale, event.deltaY),
    );
  }

  protected keydown(event: KeyboardEvent): void {
    if (!this.movable()) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const { scale } = this.placement();
    const actions: Record<string, () => void> = {
      ArrowLeft: () => this.moveBy(-ARROW_STEP, 0),
      ArrowRight: () => this.moveBy(ARROW_STEP, 0),
      ArrowUp: () => this.moveBy(0, -ARROW_STEP),
      ArrowDown: () => this.moveBy(0, ARROW_STEP),
      '+': () => this.zoomTo(scale * ZOOM_STEP),
      '=': () => this.zoomTo(scale * ZOOM_STEP),
      '-': () => this.zoomTo(scale / ZOOM_STEP),
    };
    const action = actions[event.key];
    if (!action) return;
    event.preventDefault();
    action();
  }

  /** The grip so far, or a new one when the wheel, a key or a button moved the picture since. */
  private currentGrip(): Grip {
    const placement = this.placement();
    return this.grip?.to === placement
      ? this.grip
      : { fingers: this.fingers(), from: placement, to: placement };
  }

  /** One pointer alone keeps a distance of 1, so it only moves the picture. */
  private fingers(): Fingers {
    const [a, b = a] = [...this.pointers.values()];
    return {
      middle: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
      distance:
        a === b
          ? 1
          : Math.max(MIN_FINGER_DISTANCE, Math.hypot(b.x - a.x, b.y - a.y)),
    };
  }

  /** From the circle's centre, in circle diameters. The centre itself while the circle has no size. */
  private point(event: MouseEvent): ViewPoint {
    const circle = this.circle().nativeElement.getBoundingClientRect();
    if (circle.width === 0) return CIRCLE_CENTRE;
    return {
      x: (event.clientX - circle.left) / circle.width - 0.5,
      y: (event.clientY - circle.top) / circle.height - 0.5,
    };
  }

  private moveBy(x: number, y: number): void {
    const placement = this.placement();
    this.place({ ...placement, x: placement.x + x, y: placement.y + y });
  }

  private zoomAt(focal: ViewPoint, scale: number): void {
    const placement = this.placement();
    this.place({
      ...zoomAbout(placement, clampScale(scale), focal),
      turns: placement.turns,
    });
  }

  private place(placement: Placement): void {
    const size = this.drawnSize();
    if (!size || !this.movable()) return;
    this.placement.set(clampPlacement(placement, size));
  }
}

/** Moves the bitmap into the canvas, so that the picture is in memory once. Null if it cannot. */
function drawOnce(
  bitmap: ImageBitmap,
  canvas: HTMLCanvasElement,
): PictureSize | null {
  try {
    const { width, height } = bitmap;
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    context?.drawImage(bitmap, 0, 0);
    return context && { width, height };
  } catch {
    return null;
  } finally {
    bitmap.close();
  }
}

/** iPhones limit the memory of all canvases together, and free one only when it is collected. */
function freeMemory(canvas: HTMLCanvasElement): void {
  canvas.width = 0;
  canvas.height = 0;
}
