/** The first version this system cannot draw; Infinity when it draws all, or when drawing cannot be tested. */
export function unsupportedFrom(
  samples: ReadonlyMap<number, string>,
  drawn: (char: string) => boolean,
): number {
  if (!drawn('😀')) return Infinity;
  const versions = [...samples.keys()].sort((a, b) => a - b);
  return versions.find((v) => !drawn(samples.get(v)!)) ?? Infinity;
}

/** Whether the system draws `char` with an emoji font: a missing glyph comes out in the black ink. */
export function drawsInColour(char: string): boolean {
  // jsdom has no canvas, and asking it for a context logs an error.
  if (typeof CanvasRenderingContext2D === 'undefined') return false;
  const context = document
    .createElement('canvas')
    .getContext('2d', { willReadFrequently: true });
  if (!context) return false;
  const size = 20;
  context.clearRect(0, 0, size, size);
  context.font = '16px sans-serif';
  context.textBaseline = 'top';
  context.fillStyle = '#000';
  context.fillText(char, 0, 0);
  const { data } = context.getImageData(0, 0, size, size);
  for (let i = 0; i < data.length; i += 4) {
    const [red, green, blue, alpha] = [
      data[i],
      data[i + 1],
      data[i + 2],
      data[i + 3],
    ];
    if (alpha > 0 && (red !== green || green !== blue)) return true;
  }
  return false;
}
