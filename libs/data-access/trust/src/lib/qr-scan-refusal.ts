/** Why the crypto machine refused a scanned code. */
export type QrScanRefusal =
  'other-verification' | 'mismatched-keys' | 'unknown';

/**
 * Reads a refusal off the only thing the SDK gives: the text on web and desktop, the code on
 * Android and iOS. Whatever is not known here stays `unknown`, so nobody is told a wrong cause.
 */
export function qrScanRefusal(error: unknown): QrScanRefusal {
  if (!(error instanceof Error)) return 'unknown';
  const code = 'code' in error ? error.code : null;
  if (
    code === 'KeyMismatch' ||
    error.message.startsWith("The keys that are being verified didn't match")
  ) {
    return 'mismatched-keys';
  }
  if (
    code === 'FlowIdMismatch' ||
    error.message.startsWith('The unique verification flow id did not match') ||
    error.message === 'the decoded QR code is missing the Matrix header'
  ) {
    return 'other-verification';
  }
  return 'unknown';
}
