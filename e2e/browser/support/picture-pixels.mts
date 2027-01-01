import type { Page } from '@playwright/test';

const COLOURS = {
  red: [255, 0, 0],
  green: [0, 255, 0],
  blue: [0, 0, 255],
  yellow: [255, 255, 0],
} as const;

/** How far JPEG and WebP may move a channel of a flat colour. */
const TOLERANCE = 16;

type Colour = keyof typeof COLOURS;

interface PictureColours {
  readonly width: number;
  readonly height: number;
  /** Row by row. A colour that is none of ours is given as its numbers. */
  readonly colours: readonly (readonly string[])[];
}

/** A 400 × 200 picture of equally large fields in these colours, row by row. */
export async function paintPicture(
  page: Page,
  fields: readonly (readonly Colour[])[],
  type: 'image/png' | 'image/jpeg',
): Promise<Buffer> {
  const base64 = await page.evaluate(
    ({ rows, type }) => {
      const canvas = document.createElement('canvas');
      canvas.width = 400;
      canvas.height = 200;
      const context = canvas.getContext('2d')!;
      rows.forEach((row, y) =>
        row.forEach((rgb, x) => {
          const width = canvas.width / row.length;
          const height = canvas.height / rows.length;
          context.fillStyle = `rgb(${rgb.join(' ')})`;
          context.fillRect(x * width, y * height, width, height);
        }),
      );
      return canvas.toDataURL(type, 1).split(',')[1];
    },
    { rows: fields.map((row) => row.map((colour) => COLOURS[colour])), type },
  );
  return Buffer.from(base64, 'base64');
}

/** The colours at every pairing of these fractions of the picture's height and width. */
export async function readPicture(
  page: Page,
  picture: Buffer,
  fractions: readonly number[],
): Promise<PictureColours> {
  const { width, height, pixels } = await page.evaluate(
    async ({ bytes, fractions }) => {
      const image = await createImageBitmap(new Blob([new Uint8Array(bytes)]));
      const { width, height } = image;
      const context = new OffscreenCanvas(width, height).getContext('2d')!;
      context.drawImage(image, 0, 0);
      const pixelAt = (x: number, y: number) => [
        ...context.getImageData(Math.floor(x), Math.floor(y), 1, 1).data,
      ];
      return {
        width,
        height,
        pixels: fractions.map((y) =>
          fractions.map((x) => pixelAt(x * width, y * height)),
        ),
      };
    },
    { bytes: [...picture], fractions },
  );
  return { width, height, colours: pixels.map((row) => row.map(colourName)) };
}

function colourName(pixel: readonly number[]): string {
  const match = Object.entries(COLOURS).find(([, rgb]) =>
    [...rgb, 255].every(
      (channel, i) => Math.abs(channel - pixel[i]) <= TOLERANCE,
    ),
  );
  return match?.[0] ?? `rgba(${pixel.join(', ')})`;
}
