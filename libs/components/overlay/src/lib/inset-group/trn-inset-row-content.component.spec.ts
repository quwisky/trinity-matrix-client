import { Component } from '@angular/core';
import { TrnButton } from '@trinity/components/controls';
import { provideTrnIcons } from '@trinity/components/foundations';
import { render, screen } from '@trinity/testing';
import { describe, expect, it } from 'vitest';
import { TrnInsetGroup, TrnInsetRow } from './trn-inset-group';
import { TrnInsetRowContentComponent } from './trn-inset-row-content.component';

@Component({
  imports: [TrnButton, TrnInsetGroup, TrnInsetRow, TrnInsetRowContentComponent],
  template: `
    <div trnInsetGroup>
      <button
        trnBtn
        trnInsetRow
        shape="row"
        type="button"
        aria-labelledby="zone-label zone-value"
        aria-describedby="zone-hint"
      >
        <trn-inset-row-content
          rowId="zone"
          label="Time zone"
          value="Budapest"
          hint="This device uses another one"
          trailing="chevron-right"
        />
      </button>
      <button trnBtn trnInsetRow shape="row" type="button">
        <trn-inset-row-content label="Phone" hint="Used today">
          <span>Not verified</span>
        </trn-inset-row-content>
      </button>
    </div>
  `,
})
class RowsHostComponent {}

const renderRows = () =>
  render(RowsHostComponent, { providers: [provideTrnIcons()] });

const renderContent = async (inputs: Record<string, unknown>) => {
  const { fixture } = await render(TrnInsetRowContentComponent, {
    inputs: { label: 'Members', ...inputs },
    providers: [provideTrnIcons()],
  });
  return fixture.nativeElement as HTMLElement;
};

describe('TrnInsetRowContentComponent', () => {
  it("reads label and value as the row's name, and the hint as its description", async () => {
    await renderRows();

    expect(
      screen.getByRole('button', {
        name: 'Time zone Budapest',
        description: 'This device uses another one',
      }),
    ).toBeInTheDocument();
  });

  it('keeps the hint out of a name that comes from the content', async () => {
    const content = await renderContent({ rowId: 'room', hint: 'On example' });

    expect(content.querySelector('#room-hint')).toHaveAttribute(
      'aria-hidden',
      'true',
    );
  });

  it('reads the hint as part of the name without a rowId', async () => {
    await renderRows();

    expect(
      screen.getByRole('button', {
        name: /^Phone\s*Used today\s*Not verified$/,
      }),
    ).toBeInTheDocument();
  });

  it('puts projected lines below the hint', async () => {
    await renderRows();

    const hint = screen.getByText('Used today');
    expect(hint.compareDocumentPosition(screen.getByText('Not verified'))).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });

  it("has no empty element for what it isn't given", async () => {
    const content = await renderContent({});

    expect(content.querySelector('trn-icon')).toBeNull();
    expect(content.querySelector('span:empty')).toBeNull();
    expect(content.querySelector('[id]')).toBeNull();
    expect(content.textContent?.trim()).toBe('Members');
  });

  it('keeps label and value apart in the text of the row', async () => {
    const content = await renderContent({ value: '12' });

    expect(content.textContent?.trim()).toBe('Members 12');
  });

  it.each([
    ['before the value', { value: 'Away' }, 'Away'],
    ['before the label without a value', {}, 'Members'],
  ])('draws one dot %s', async (_, inputs, text) => {
    const content = await renderContent({ ...inputs, dotClass: 'bg-success' });

    expect(content.querySelectorAll('.bg-success')).toHaveLength(1);
    expect(content.querySelector('.bg-success + span')).toHaveTextContent(text);
  });

  it('colours the value with the given class', async () => {
    await renderContent({ value: 'Off', valueClass: 'text-danger' });

    expect(screen.getByText('Off')).toHaveClass('text-danger');
  });

  it.each([
    ['chevron-right', true],
    ['copy', false],
  ])(
    'turns only the arrow round in right-to-left text: %s',
    async (trailing, turns) => {
      const content = await renderContent({ icon: 'chevron-right', trailing });
      const [leadingIcon, trailingIcon] = content.querySelectorAll('trn-icon');

      expect(leadingIcon).toHaveAttribute('data-size', 'xl');
      expect(leadingIcon).not.toHaveClass('rtl:-scale-x-100');
      expect(trailingIcon.classList.contains('rtl:-scale-x-100')).toBe(turns);
    },
  );

  it.each([
    ['check', 'md', 'accent'],
    ['copy', 'lg', 'muted'],
  ])('accents the check: %s', async (trailing, size, variant) => {
    const content = await renderContent({ trailing });
    const icon = content.querySelector('trn-icon');

    expect(icon).toHaveAttribute('data-size', size);
    expect(icon).toHaveAttribute('data-variant', variant);
  });
});
