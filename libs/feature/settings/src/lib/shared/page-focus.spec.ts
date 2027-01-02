import { Component, inject, signal } from '@angular/core';
import { render, screen } from '@trinity/testing';
import { describe, expect, it } from 'vitest';
import { PageFocus } from './page-focus';

const QUOTED_ID = `"Anna's" phone`;

@Component({
  selector: 'trn-test-rows',
  providers: [PageFocus],
  template: `
    <div data-testid="first">
      @for (id of first(); track id) {
        <button type="button" [attr.data-row-id]="id">{{ id }}</button>
      }
    </div>
    <div data-testid="second">
      @for (id of second(); track id) {
        <button type="button" [attr.data-row-id]="id">{{ id }}</button>
      }
    </div>
  `,
})
class RowsComponent {
  readonly focus = inject(PageFocus);
  readonly first = signal<string[]>([QUOTED_ID, 'tablet']);
  readonly second = signal<string[]>([]);

  constructor() {
    this.focus.followRow(this.first, 'data-row-id');
  }
}

@Component({
  imports: [RowsComponent],
  template: `<section aria-label="Devices">
    <h1 tabindex="-1">Devices</h1>
    <trn-test-rows />
  </section>`,
})
class PageComponent {}

async function setup() {
  const { fixture } = await render(PageComponent);
  const rows: RowsComponent = fixture.debugElement.query(
    ({ componentInstance }) => componentInstance instanceof RowsComponent,
  ).componentInstance;
  return { fixture, rows };
}

const row = (id: string) => screen.getByRole('button', { name: id });

describe('PageFocus', () => {
  it('gives lost focus to the row with that id', async () => {
    const { fixture, rows } = await setup();
    expect(document.body).toHaveFocus();

    rows.focus.focusRowBy('data-row-id', QUOTED_ID);
    await fixture.whenStable();

    expect(row(QUOTED_ID)).toHaveFocus();
  });

  it("gives it to the page's heading when the row is gone", async () => {
    const { fixture, rows } = await setup();

    rows.first.set(['tablet']);
    rows.focus.focusRowBy('data-row-id', QUOTED_ID);
    await fixture.whenStable();

    expect(screen.getByRole('heading')).toHaveFocus();
  });

  it('gives it to the heading when the element it kept is gone', async () => {
    const { fixture, rows } = await setup();
    const tablet = row('tablet');

    rows.first.set([]);
    rows.focus.restoreFocus(() => tablet);
    await fixture.whenStable();

    expect(screen.getByRole('heading')).toHaveFocus();
  });

  it('leaves focus alone when something has it', async () => {
    const { fixture, rows } = await setup();
    row('tablet').focus();

    rows.focus.focusRowBy('data-row-id', QUOTED_ID);
    await fixture.whenStable();

    expect(row('tablet')).toHaveFocus();
  });

  it('keeps focus on a row that the list moves', async () => {
    const { fixture, rows } = await setup();
    row(QUOTED_ID).focus();

    rows.first.set(['tablet']);
    rows.second.set([QUOTED_ID]);
    await fixture.whenStable();

    expect(screen.getByTestId('second')).toContainElement(row(QUOTED_ID));
    expect(row(QUOTED_ID)).toHaveFocus();
  });
});
