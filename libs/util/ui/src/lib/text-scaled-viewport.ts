import { DestroyRef, signal, type Signal } from '@angular/core';

/**
 * Whether a viewport can fit `minWidthRem` at the current document text size.
 * CSS media-query rem units use the browser's initial font size, so they do not
 * follow Trinity's root-font-size preference. Keep presentation and navigation
 * on this same signal when a layout must also adapt to larger application text.
 */
export function textScaledViewportSignal(
  minWidthRem: number,
  destroyRef: DestroyRef,
): Signal<boolean> {
  const wide = signal(false);
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return wide.asReadonly();
  }
  const root = document.documentElement;
  const refresh = (): void => {
    wide.set(window.innerWidth >= minWidthRem * rootFontSize());
  };
  refresh();
  const observer = new MutationObserver(refresh);
  observer.observe(root, {
    attributes: true,
    attributeFilter: ['style', 'class'],
  });
  window.addEventListener('resize', refresh);
  destroyRef.onDestroy(() => {
    observer.disconnect();
    window.removeEventListener('resize', refresh);
  });
  return wide.asReadonly();
}

/** One rem in px: 16 at the default text size. */
export function rootFontSize(): number {
  const { fontSize } = window.getComputedStyle(document.documentElement);
  return Number.parseFloat(fontSize) || 16;
}
