import type { TrnToastService } from '@trinity/components/overlay';

/**
 * Copy `text` and toast the outcome once the write settles, never before. A missing Clipboard API
 * (insecure origin, old WebView) or a refused permission toasts a failure instead of claiming a
 * copy. `copied` and `failed` are the two whole messages, already translated.
 */
export function copyText(
  text: string,
  messages: { readonly copied: string; readonly failed: string },
  toast: TrnToastService,
): void {
  let write: Promise<void>;
  try {
    write =
      typeof navigator.clipboard?.writeText === 'function'
        ? navigator.clipboard.writeText(text)
        : Promise.reject(new Error('Clipboard API unavailable'));
  } catch (error) {
    write = Promise.reject(error);
  }
  void write.then(
    () => toast.show(messages.copied, { duration: 2000 }),
    () =>
      toast.show(messages.failed, {
        duration: 2000,
        variant: 'danger',
      }),
  );
}
