import { provideTrnIcons } from '@trinity/components/foundations';
import { render, screen } from '@trinity/testing';
import { describe, expect, it, vi } from 'vitest';
import { TrnInsetSwitchRowComponent } from './trn-inset-switch-row.component';

const renderRow = async (inputs: Record<string, unknown> = {}) => {
  const checkedChange = vi.fn();
  const { fixture } = await render(TrnInsetSwitchRowComponent, {
    inputs: { switchId: 'lock', label: 'Lock', checked: false, ...inputs },
    on: { checkedChange },
    providers: [provideTrnIcons()],
  });
  return { fixture, checkedChange };
};

const control = () => screen.getByRole<HTMLInputElement>('switch');

describe('TrnInsetSwitchRowComponent', () => {
  it('is named by its label and described by its hint', async () => {
    await renderRow({ hint: 'Asks for your PIN' });

    expect(control()).toHaveAccessibleName('Lock');
    expect(control()).toHaveAccessibleDescription('Asks for your PIN');
  });

  it('has no description without a hint', async () => {
    await renderRow();

    expect(control()).not.toHaveAttribute('aria-describedby');
  });

  it('shows an icon only when given one', async () => {
    const { fixture } = await renderRow();
    const row = fixture.nativeElement as HTMLElement;
    expect(row.querySelector('trn-icon')).toBeNull();

    fixture.componentRef.setInput('icon', 'ban');
    await fixture.whenStable();

    expect(row.querySelector('trn-icon')).toHaveAttribute('data-size', 'xl');
  });

  it('puts the switch below the text when large text leaves no room beside it', async () => {
    await renderRow();
    const text = screen.getByText('Lock').parentElement;

    expect(text).toHaveClass('flex-[1_1_8rem]');
    expect(text?.parentElement).toHaveClass('flex-wrap');
    expect(text?.parentElement).toContainElement(control());
  });

  it('goes back when the owner keeps the old value', async () => {
    const { fixture, checkedChange } = await renderRow();

    control().click();
    await fixture.whenStable();

    expect(checkedChange).toHaveBeenCalledExactlyOnceWith(true);
    expect(control()).not.toBeChecked();
  });

  it("a busy switch keeps focus, a disabled one can't be reached", async () => {
    const { fixture } = await renderRow();
    control().focus();

    fixture.componentRef.setInput('busy', true);
    await fixture.whenStable();
    expect(control()).toHaveFocus();
    expect(control()).toHaveAttribute('aria-disabled', 'true');

    fixture.componentRef.setInput('disabled', true);
    await fixture.whenStable();
    expect(control()).toBeDisabled();
  });

  it('has its id as test id unless given another', async () => {
    const { fixture } = await renderRow();
    expect(screen.getByTestId('lock')).toContainElement(control());

    fixture.componentRef.setInput('testId', 'findable');
    await fixture.whenStable();

    expect(screen.getByTestId('findable')).toContainElement(control());
  });
});
