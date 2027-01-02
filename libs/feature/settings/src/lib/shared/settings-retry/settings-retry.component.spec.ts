import { Component, signal } from '@angular/core';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { fireEvent, render, screen } from '@trinity/testing';
import { describe, expect, it, vi } from 'vitest';
import { SettingsRetryComponent } from './settings-retry.component';

@Component({
  imports: [SettingsRetryComponent],
  template: `
    <trn-settings-retry
      message="The list could not be loaded."
      retryTestId="list-retry"
      [danger]="danger()"
      [busy]="busy()"
      (retry)="retry()"
    >
      @if (hasMoreRows()) {
        <button type="button">Start over</button>
      }
    </trn-settings-retry>
  `,
})
class HostComponent {
  readonly danger = signal(false);
  readonly busy = signal(false);
  readonly hasMoreRows = signal(false);
  readonly retry = vi.fn();
}

async function setup() {
  const { fixture } = await render(HostComponent, {
    providers: [provideI18nTesting(['common', 'settings'])],
  });
  return { fixture, host: fixture.componentInstance };
}

const tryAgain = () => screen.getByRole('button', { name: 'Try again' });

describe('SettingsRetryComponent', () => {
  it('asks again when pressed', async () => {
    const { host } = await setup();
    expect(
      screen.getByText('The list could not be loaded.'),
    ).toBeInTheDocument();
    expect(tryAgain()).toBe(screen.getByTestId('list-retry'));

    fireEvent.click(tryAgain());

    expect(host.retry).toHaveBeenCalledOnce();
  });

  it('keeps focus while busy', async () => {
    const { fixture, host } = await setup();
    tryAgain().focus();

    host.busy.set(true);
    fixture.detectChanges();
    fireEvent.click(tryAgain());

    expect(tryAgain()).toHaveFocus();
    expect(tryAgain()).toHaveAttribute('aria-disabled', 'true');
    expect(host.retry).not.toHaveBeenCalled();
  });

  it('shows projected rows in the same card', async () => {
    const { fixture, host } = await setup();
    const card = tryAgain().parentElement!;
    expect(card.children).toHaveLength(1);

    host.hasMoreRows.set(true);
    fixture.detectChanges();

    expect([...card.children]).toEqual([
      tryAgain(),
      screen.getByRole('button', { name: 'Start over' }),
    ]);
  });

  it('shows a failure in the colour of errors', async () => {
    const { fixture, host } = await setup();
    const message = screen.getByText('The list could not be loaded.');
    expect(message).not.toHaveClass('text-danger!');

    host.danger.set(true);
    fixture.detectChanges();

    expect(message).toHaveClass('text-danger!');
  });
});
