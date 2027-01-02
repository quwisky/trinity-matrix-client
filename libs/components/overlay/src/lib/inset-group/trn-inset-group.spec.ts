import { Component } from '@angular/core';
import { render, screen } from '@trinity/testing';
import { TrnButton } from '@trinity/components/controls';
import { describe, expect, it } from 'vitest';
import {
  TrnInsetDividerComponent,
  TrnInsetGroup,
  TrnInsetNote,
  TrnInsetRow,
  TrnInsetStaticRow,
} from './trn-inset-group';

@Component({
  imports: [
    TrnButton,
    TrnInsetDividerComponent,
    TrnInsetGroup,
    TrnInsetNote,
    TrnInsetRow,
    TrnInsetStaticRow,
  ],
  template: `
    <div trnInsetGroup data-testid="card">
      <button trnBtn trnInsetRow shape="row" type="button">Copy</button>
      <trn-inset-divider data-testid="icon-divider" />
      <trn-inset-divider inset="edge" data-testid="edge-divider" />
      <div trnInsetStaticRow>Key backup</div>
    </div>
    <p trnInsetNote>Only on this device.</p>
  `,
})
class HostComponent {}

describe('inset group primitives', () => {
  it('row stays a button with its name', async () => {
    await render(HostComponent);

    const row = screen.getByRole('button', { name: 'Copy' });
    expect(row.classList).toContain('py-4');
  });

  it('caps the row padding and gap so the largest text size leaves the label room', async () => {
    await render(HostComponent);

    const row = screen.getByRole('button', { name: 'Copy' });
    // 1rem is 16px at the default size; the cap stops the 250% root from taking 80px a side.
    expect(row.classList).toContain('px-[min(1rem,16px)]');
    expect(row.classList).toContain('gap-[min(1rem,16px)]');
  });

  it('gives muted text the stop measured on its fill', async () => {
    await render(HostComponent);

    // scripts/contrast-matrix.spec.mjs holds this token at 4.5:1 on the fill.
    const card = screen.getByTestId('card');
    for (const role of ['--muted-foreground', '--trinity-text-muted']) {
      expect(card.classList).toContain(
        `[${role}:var(--trinity-neutral-fill-muted-foreground)]`,
      );
    }
  });

  it('divider insets past the icon by default and to the edge on request', async () => {
    await render(HostComponent);

    expect(screen.getByTestId('icon-divider').classList).toContain(
      'ms-[calc(min(1rem,16px)*2+1.5rem)]',
    );
    expect(screen.getByTestId('edge-divider').classList).toContain(
      'ms-[min(1rem,16px)]',
    );
  });

  it('static row is not a button and has the padding of a row', async () => {
    await render(HostComponent);

    expect(screen.queryByRole('button', { name: 'Key backup' })).toBeNull();
    const button = screen.getByRole('button', { name: 'Copy' });
    for (const spacing of [
      'px-[min(1rem,16px)]',
      'py-4',
      'gap-[min(1rem,16px)]',
    ]) {
      expect(button).toHaveClass(spacing);
      expect(screen.getByText('Key backup')).toHaveClass(spacing);
    }
  });

  it('note is small muted text that lines up with the labels and wraps long words', async () => {
    await render(HostComponent);

    expect(screen.getByText('Only on this device.')).toHaveClass(
      'm-0 px-[min(1rem,16px)] pt-2 text-13 wrap-anywhere text-muted-foreground',
      { exact: true },
    );
  });
});
