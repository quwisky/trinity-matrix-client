import { Component } from '@angular/core';
import { fireEvent, render, screen } from '@trinity/testing';
import { describe, expect, it, vi } from 'vitest';
import { AttentionCardComponent } from './attention-card.component';

@Component({
  selector: 'trn-attention-card-host',
  imports: [AttentionCardComponent],
  template: `
    <trn-attention-card
      icon="lock"
      title="Encryption isn’t set up"
      body="Set up encryption."
    >
      <button trnAttentionActions type="button">Set up</button>
    </trn-attention-card>
  `,
})
class HostComponent {}

describe('AttentionCardComponent', () => {
  it('shows its title and body with the projected actions', async () => {
    await render(HostComponent);

    expect(
      screen.getByRole('heading', { name: 'Encryption isn’t set up' }),
    ).toBeTruthy();
    expect(screen.getByText('Set up encryption.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Set up' })).toBeTruthy();
  });

  it('names Dismiss after the card title', async () => {
    await render(AttentionCardComponent, {
      inputs: { icon: 'lock', title: 'Verify this device' },
    });

    expect(
      screen.getByRole('button', { name: 'Dismiss: Verify this device' }),
    ).toBeTruthy();
  });

  it('names its dismiss button after the card', async () => {
    const dismissed = vi.fn();
    const { fixture } = await render(AttentionCardComponent, {
      inputs: { icon: 'lock', title: 'Sign in again', body: 'b' },
    });
    fixture.componentInstance.dismissed.subscribe(dismissed);

    fireEvent.click(
      screen.getByRole('button', { name: 'Dismiss: Sign in again' }),
    );
    expect(dismissed).toHaveBeenCalledOnce();
  });

  it('puts the dismiss button after the actions, so Tab reaches an action first', async () => {
    await render(HostComponent);

    expect(
      screen
        .getAllByRole('button')
        .map((b) => b.textContent?.trim() || b.getAttribute('aria-label')),
    ).toEqual(['Set up', 'Dismiss: Encryption isn’t set up']);
  });
});
