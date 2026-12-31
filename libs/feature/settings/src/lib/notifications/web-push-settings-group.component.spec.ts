import { signal } from '@angular/core';
import { TrnToastService } from '@trinity/components/overlay';
import {
  WebPushService,
  type WebPushAvailability,
  type WebPushState,
} from '@trinity/data-access/notifications';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { render, screen } from '@trinity/testing';
import { MockProvider } from 'ng-mocks';
import { Subject, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { WebPushSettingsGroupComponent } from './web-push-settings-group.component';

async function setup(
  availability: WebPushAvailability,
  initial: WebPushState = 'off',
) {
  const state = signal(initial);
  const enable = vi.fn(() => of(undefined));
  const disable = vi.fn(() => of(undefined));
  const show = vi.fn();
  const rendered = await render(WebPushSettingsGroupComponent, {
    providers: [
      provideI18nTesting(['common', 'settings']),
      MockProvider(WebPushService, {
        availability,
        state: state.asReadonly(),
        enable,
        disable,
      }),
      MockProvider(TrnToastService, { show }),
    ],
  });
  const toggle = () =>
    screen.getByRole('switch', {
      name: 'Notify me when Trinity Chat is closed',
    });
  return { ...rendered, state, enable, disable, show, toggle };
}

describe('WebPushSettingsGroupComponent', () => {
  it('renders nothing where Web Push is unavailable', async () => {
    const { container } = await setup('unavailable');
    expect(container.textContent?.trim()).toBe('');
    expect(screen.queryByRole('switch')).toBeNull();
  });

  it('explains the Home Screen step instead of a switch in an iOS browser tab', async () => {
    await setup('needs-install');
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.getByTestId('notif-web-push-install').textContent).toContain(
      'add it to your Home Screen',
    );
  });

  it('switches Web Push on and shows the outcome', async () => {
    const { enable, state, toggle, fixture } = await setup('available');
    const pending = new Subject<undefined>();
    enable.mockReturnValueOnce(pending);
    expect(toggle()).not.toBeChecked();

    toggle().click();
    await fixture.whenStable();

    expect(enable).toHaveBeenCalledTimes(1);
    expect(toggle()).toBeChecked();
    expect(toggle()).toHaveAttribute('aria-disabled', 'true');

    state.set('on');
    pending.complete();
    await fixture.whenStable();
    expect(toggle()).toBeChecked();
    expect(toggle()).not.toHaveAttribute('aria-disabled');
  });

  it('switches Web Push off', async () => {
    const { disable, toggle, fixture } = await setup('available', 'on');
    expect(toggle()).toBeChecked();

    toggle().click();
    await fixture.whenStable();

    expect(disable).toHaveBeenCalledTimes(1);
  });

  it('stays off and says why when the browser blocks notifications', async () => {
    const { enable, state, toggle, fixture } = await setup('available');
    enable.mockImplementationOnce(() => {
      state.set('denied');
      return of(undefined);
    });

    toggle().click();
    await fixture.whenStable();
    await fixture.whenStable();

    expect(toggle()).not.toBeChecked();
    expect(toggle()).toHaveAccessibleDescription(
      /Notifications are blocked for Trinity Chat in this browser/,
    );
  });

  it('reverts and reports a failed change', async () => {
    const { enable, show, toggle, fixture } = await setup('available');
    enable.mockReturnValueOnce(throwError(() => new Error('refused')));

    toggle().click();
    await fixture.whenStable();
    await fixture.whenStable();

    expect(toggle()).not.toBeChecked();
    expect(show).toHaveBeenCalledWith(
      'Could not update your notification settings.',
      { duration: 4000, variant: 'danger' },
    );
  });
});
