/** A JPEG APP1 segment, which goes right after the SOI marker (the first two bytes). */
export function app1(payload: Buffer): Buffer {
  const length = payload.length + 2;
  return Buffer.concat([
    Buffer.from([0xff, 0xe1, length >> 8, length & 0xff]),
    payload,
  ]);
}

/** An Exif segment holding only Orientation 6: shown turned a quarter to the right. */
// prettier-ignore
export const ORIENTATION_ONLY = app1(
  Buffer.concat([
    Buffer.from('Exif\0\0', 'latin1'),
    Buffer.from([
      0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08, 0x00, 0x01,
      0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, 0x06, 0x00, 0x00,
      0x00, 0x00, 0x00, 0x00,
    ]),
  ]),
);
