import { Component, inject, signal } from '@angular/core';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { render } from '@trinity/testing';
import { MockProvider } from 'ng-mocks';
import { describe, expect, it, vi } from 'vitest';
import { ShownAccount } from './shown-account';

@Component({ providers: [ShownAccount], template: '' })
class PageComponent {
  readonly account = inject(ShownAccount);
}

async function setup() {
  const activeUserId = signal<string | null>('@me:hs');
  const { fixture } = await render(PageComponent, {
    providers: [
      MockProvider(MatrixClientService, {
        activeUserId: activeUserId.asReadonly(),
      }),
    ],
  });
  return { fixture, activeUserId, account: fixture.componentInstance.account };
}

describe('ShownAccount', () => {
  it('emits when another account becomes active', async () => {
    const { fixture, activeUserId, account } = await setup();
    const switched = vi.fn();
    const left = vi.fn();
    account.switchedFrom('@me:hs').subscribe(switched);
    account.left$.subscribe(left);
    fixture.detectChanges();
    expect(switched).not.toHaveBeenCalled();

    activeUserId.set('@other:hs');
    fixture.detectChanges();

    expect(account.id()).toBe('@other:hs');
    expect(switched).toHaveBeenCalledOnce();
    expect(left).not.toHaveBeenCalled();
  });

  it('emits when the page goes away', async () => {
    const { fixture, account } = await setup();
    const switched = vi.fn();
    const left = vi.fn();
    account.switchedFrom('@me:hs').subscribe(switched);
    account.left$.subscribe(left);

    fixture.destroy();

    expect(switched).toHaveBeenCalledOnce();
    expect(left).toHaveBeenCalledOnce();
  });

  it('emits at once to someone who listens after that', async () => {
    const { fixture, account } = await setup();
    const switched = vi.fn();
    const left = vi.fn();

    fixture.destroy();
    account.switchedFrom('@me:hs').subscribe(switched);
    account.left$.subscribe(left);

    expect(switched).toHaveBeenCalledOnce();
    expect(left).toHaveBeenCalledOnce();
  });
});
