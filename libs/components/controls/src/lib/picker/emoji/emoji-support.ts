/** The versions this system cannot draw; none when drawing cannot be tested. */
export function unsupportedVersions(
  samples: ReadonlyMap<number, string>,
  drawn: (char: string) => boolean,
): ReadonlySet<number> {
  if (!drawn('😀')) return new Set();
  return new Set(
    [...samples].filter(([, char]) => !drawn(char)).map(([version]) => version),
  );
}

/**
 * Whether the system draws `char` as one emoji. A joined sequence it does not know comes out as
 * its pieces side by side, so only the width tells; a known one may be grey. A missing single
 * character comes out in the black ink.
 */
export function drawsEmoji(char: string): boolean {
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
  const oneEmoji = context.measureText('😀').width;
  const fits = context.measureText(char).width < oneEmoji * 1.5;
  if (!fits || char.includes('\u200D')) return fits;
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
