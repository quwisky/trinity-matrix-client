import { TestBed } from '@angular/core/testing';
import { Capacitor } from '@capacitor/core';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { ExternalLinksService } from './external-links.service';

const plugin = vi.hoisted(() => ({ addListener: vi.fn() }));
vi.mock('@capacitor/core', () => ({
  Capacitor: { isPluginAvailable: vi.fn() },
  registerPlugin: vi.fn(() => plugin),
}));

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('ExternalLinksService', () => {
  let fail: () => void;
  const remove = vi.fn(async () => undefined);

  beforeEach(() => {
    (Capacitor.isPluginAvailable as unknown as Mock).mockReturnValue(true);
    remove.mockClear();
    plugin.addListener.mockReset().mockImplementation(async (_, listener) => {
      fail = listener;
      return { remove };
    });
  });

  it('reports each link no app could open, until unsubscribed', async () => {
    const seen = vi.fn();
    const subscription =
      TestBed.inject(ExternalLinksService).notOpened.subscribe(seen);
    expect(plugin.addListener).toHaveBeenCalledWith(
      'linkNotOpened',
      expect.any(Function),
    );

    fail();
    fail();
    expect(seen).toHaveBeenCalledTimes(2);

    await settle();
    subscription.unsubscribe();
    await settle();
    expect(remove).toHaveBeenCalledOnce();
  });

  it('removes a listener that is added only after the unsubscribe', async () => {
    TestBed.inject(ExternalLinksService).notOpened.subscribe().unsubscribe();
    await settle();
    expect(remove).toHaveBeenCalledOnce();
  });

  it('asks nothing of a host without the plugin', () => {
    (Capacitor.isPluginAvailable as unknown as Mock).mockReturnValue(false);
    TestBed.inject(ExternalLinksService).notOpened.subscribe();
    expect(plugin.addListener).not.toHaveBeenCalled();
  });
});
