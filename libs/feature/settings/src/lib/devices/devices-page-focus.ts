import { DOCUMENT } from '@angular/common';
import {
  DestroyRef,
  ElementRef,
  Injectable,
  Injector,
  afterNextRender,
  effect,
  inject,
  untracked,
} from '@angular/core';
import { TrustDevicesService } from '@trinity/data-access/trust';

/**
 * Settings › Devices: gives focus back after a sheet or prompt, keeps it on a moved row, and
 * scrolls a message into view.
 */
@Injectable()
export class DevicesPageFocus {
  private readonly devices = inject(TrustDevicesService).devices;
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly document = inject(DOCUMENT);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  constructor() {
    // Runs before the list re-renders, which drops the row of a device that leaves its group.
    effect(() => {
      this.devices();
      const focused = this.document.activeElement
        ?.closest('[data-device-id]')
        ?.getAttribute('data-device-id');
      if (focused) {
        untracked(() => this.focusRow(focused));
      }
    });
  }

  /** Give lost focus back to the device's row, or to the page's heading once it has none. */
  focusRow(deviceId: string): void {
    this.restoreFocus(() => {
      const rows =
        this.host.nativeElement.querySelectorAll<HTMLElement>(
          '[data-device-id]',
        );
      return [...rows].find((row) => row.dataset['deviceId'] === deviceId);
    });
  }

  /** Give lost focus to what `find` returns after the next render, or to the page's heading. */
  restoreFocus(find: () => HTMLElement | undefined): void {
    if (this.destroyRef.destroyed) {
      return;
    }
    afterNextRender(
      () => {
        if (this.document.activeElement === this.document.body) {
          (find() ?? this.pageHeading())?.focus();
        }
      },
      { injector: this.injector },
    );
  }

  /** Scroll to what `find` returns after the next render, and after focus moved in it. */
  scrollIntoView(find: () => HTMLElement | undefined): void {
    afterNextRender(
      { read: () => find()?.scrollIntoView({ block: 'nearest' }) },
      { injector: this.injector },
    );
  }

  private pageHeading(): HTMLElement | null | undefined {
    return this.host.nativeElement
      .closest('section[aria-label]')
      ?.querySelector<HTMLElement>('h1[tabindex="-1"]');
  }
}
