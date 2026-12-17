import { signal, type Signal } from '@angular/core';
import { render } from '@trinity/testing';
import { MockProvider } from 'ng-mocks';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WORKSPACE_SYSTEM_STATUS } from '@trinity/application/workspace';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import {
  ShellStatusBarComponent,
  UPDATING_NOTICE_DELAY_MS,
} from './shell-status-bar.component';

describe('ShellStatusBarComponent', () => {
  let connectivity: ReturnType<typeof signal<'online' | 'offline'>>;
  let waitingCount: ReturnType<typeof signal<number>>;
  let catchingUp: ReturnType<typeof signal<boolean>>;
  let blockingMessage: ReturnType<typeof signal<string | null>>;
  let show: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    catchingUp = signal(false);
    connectivity = signal<'online' | 'offline'>('online');
    waitingCount = signal(0);
    blockingMessage = signal<string | null>(null);
    show = vi.fn();
  });

  let settleBanner: (
    want: Signal<boolean>,
    urgent?: Signal<boolean>,
  ) => Signal<boolean>;

  beforeEach(() => {
    settleBanner = (want) => want;
  });

  const renderBanner = () =>
    render(ShellStatusBarComponent, {
      providers: [
        MockProvider(MatrixClientService, {
          connectivity,
          waitingCount,
          catchingUp,
        }),
        {
          provide: WORKSPACE_SYSTEM_STATUS,
          useValue: { settleBanner, blockingMessage, show },
        },
      ],
    });

  const banner = (el: HTMLElement) => el.querySelector('trn-banner');

  it('nothing when online and caught up', async () => {
    const { container } = await renderBanner();

    expect(banner(container)).toBeNull();
    expect(container.querySelector('[role="alert"]')?.textContent?.trim()).toBe(
      '',
    );
  });

  it('blocking beats offline beats updating', async () => {
    vi.useFakeTimers();
    try {
      const { container, fixture } = await renderBanner();
      catchingUp.set(true);
      fixture.detectChanges();
      vi.advanceTimersByTime(UPDATING_NOTICE_DELAY_MS);
      fixture.detectChanges();
      expect(banner(container)?.textContent).toContain('Updating…');

      connectivity.set('offline');
      fixture.detectChanges();
      expect(banner(container)?.textContent).toContain('offline');

      blockingMessage.set('Protected browser storage is unavailable.');
      fixture.detectChanges();
      const text = banner(container)?.textContent ?? '';
      expect(text).toContain('Protected browser storage is unavailable.');
      expect(text).not.toContain('offline');
      expect(container.querySelector('[role="alert"]')?.textContent).toContain(
        'Protected browser storage is unavailable.',
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('Details opens System status', async () => {
    blockingMessage.set('Protected browser storage is unavailable.');
    const { container } = await renderBanner();

    const details = [...container.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === 'Details',
    );
    expect(details).toBeDefined();
    details?.click();

    expect(show).toHaveBeenCalledTimes(1);
  });

  it('shows a blocking problem at once, never held for the next switch', async () => {
    const urgent: boolean[] = [];
    settleBanner = (want, isUrgent) => {
      urgent.push(isUrgent?.() ?? false);
      return want;
    };
    blockingMessage.set('Protected browser storage is unavailable.');
    await renderBanner();
    expect(urgent).toEqual([true]);
  });

  it('shows the offline banner when connectivity drops', async () => {
    const { container, fixture } = await renderBanner();

    connectivity.set('offline');
    fixture.detectChanges();

    const el = banner(container);
    expect(el).not.toBeNull();
    expect(el?.textContent).toContain('offline');
    expect(el?.getAttribute('data-testid')).toBe('shell-status-bar');
  });

  it('mirrors the offline state in an always-mounted live region', async () => {
    const { container, fixture } = await renderBanner();
    const liveRegion = () => container.querySelector('.sr-only[role="status"]');

    // Persistent and empty while online: a role="status" region must already exist
    // when its text changes to be reliably announced (inserting it with its text via
    // @if is not), so the announcement lives here rather than inside the banner.
    expect(liveRegion()).not.toBeNull();
    expect(liveRegion()?.textContent?.trim()).toBe('');

    connectivity.set('offline');
    fixture.detectChanges();

    expect(liveRegion()?.textContent).toContain('offline');
  });

  it.each([
    [2, '2 messages waiting to send'],
    [1, '1 message waiting to send'],
  ])('shows how many messages are waiting (%i)', async (count, text) => {
    const { container, fixture } = await renderBanner();

    waitingCount.set(count);
    fixture.detectChanges();

    expect(banner(container)?.textContent).toContain(text);
  });

  it('adds nothing at zero waiting', async () => {
    const { container, fixture } = await renderBanner();

    connectivity.set('offline');
    fixture.detectChanges();

    expect(banner(container)?.textContent).not.toContain('waiting');
  });

  it('shows the offline icon only while offline', async () => {
    const { container, fixture } = await renderBanner();

    waitingCount.set(1);
    fixture.detectChanges();
    expect(container.querySelector('trn-icon')).toBeNull();

    connectivity.set('offline');
    fixture.detectChanges();
    expect(container.querySelector('trn-icon')).not.toBeNull();
  });

  it('keeps announcing a notice the page is holding back, without drawing it', async () => {
    settleBanner = () => signal(false);
    const { container, fixture } = await renderBanner();

    connectivity.set('offline');
    fixture.detectChanges();

    expect(banner(container)).toBeNull();
    expect(
      container.querySelector('.sr-only[role="status"]')?.textContent,
    ).toContain('offline');
  });

  describe('updating', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    const catchUp = async () => {
      const view = await renderBanner();
      catchingUp.set(true);
      view.fixture.detectChanges();
      return view;
    };
    const wait = (
      ms: number,
      { fixture }: Awaited<ReturnType<typeof renderBanner>>,
    ) => {
      vi.advanceTimersByTime(ms);
      fixture.detectChanges();
    };

    it('says so once catching up has taken a moment, and stops at once', async () => {
      const view = await catchUp();

      wait(UPDATING_NOTICE_DELAY_MS - 1, view);
      expect(banner(view.container)).toBeNull();

      wait(1, view);
      expect(banner(view.container)?.textContent).toContain('Updating…');
      expect(
        view.container.querySelector('.sr-only[role="status"]')?.textContent,
      ).toContain('Updating…');

      catchingUp.set(false);
      view.fixture.detectChanges();
      expect(banner(view.container)).toBeNull();
    });

    it('shows nothing for a catch-up that ends within the delay', async () => {
      const view = await catchUp();

      wait(UPDATING_NOTICE_DELAY_MS - 1, view);
      catchingUp.set(false);
      view.fixture.detectChanges();
      wait(UPDATING_NOTICE_DELAY_MS, view);

      expect(banner(view.container)).toBeNull();
    });

    it('leaves the banner to offline while the connection is down', async () => {
      connectivity.set('offline');
      const view = await catchUp();

      wait(UPDATING_NOTICE_DELAY_MS, view);

      expect(banner(view.container)?.textContent).toContain('offline');
      expect(banner(view.container)?.textContent).not.toContain('Updating');
    });
  });

  it('marks messages waiting as urgent, so they are never held', async () => {
    const urgent: boolean[] = [];
    settleBanner = (want, isUrgent) => {
      urgent.push(isUrgent?.() ?? false);
      return want;
    };
    waitingCount.set(2);
    await renderBanner();
    expect(urgent).toEqual([true]);
  });
});
