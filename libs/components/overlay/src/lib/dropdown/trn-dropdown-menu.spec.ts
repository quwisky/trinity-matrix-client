import { Component, viewChild } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { render } from '@trinity/testing';
import { describe, expect, it } from 'vitest';
import {
  TrnDropdownMenu,
  TrnDropdownMenuCheckbox,
  TrnDropdownMenuImports,
  TrnDropdownMenuItem,
  TrnDropdownMenuTrigger,
} from './trn-dropdown-menu';
import { trnDropdownMenuItemRecipe } from './trn-dropdown-menu-recipe';

@Component({
  imports: [
    TrnDropdownMenu,
    TrnDropdownMenuCheckbox,
    TrnDropdownMenuItem,
    TrnDropdownMenuTrigger,
  ],
  template: `
    <button
      [trnDropdownMenuTrigger]="menu"
      (trnDropdownMenuClosed)="closed = closed + 1"
    >
      Open
    </button>
    <ng-template #menu>
      <div trnDropdownMenu>
        <button
          trnDropdownMenuItem
          data-testid="neutral-item"
          (triggered)="chosen = chosen + 1"
        >
          Choose
        </button>
        <button trnDropdownMenuItem variant="danger" data-testid="danger-item">
          Delete
        </button>
        <button trnDropdownMenuItem disabled data-testid="disabled-item">
          Disabled
        </button>
        <button
          trnDropdownMenuCheckbox
          checked
          disabled
          lockedSelection
          data-testid="locked-selection"
        >
          Always included
        </button>
        <button
          trnDropdownMenuCheckbox
          checked
          data-testid="removable-selection"
        >
          Optional
        </button>
      </div>
    </ng-template>
  `,
})
class HostComponent {
  readonly trigger = viewChild.required(TrnDropdownMenuTrigger);
  chosen = 0;
  closed = 0;
}

describe('Trinity dropdown menu', () => {
  it('forwards trigger, menu, item and selection behavior', async () => {
    const { fixture, container } = await render(HostComponent);
    container.querySelector<HTMLButtonElement>('button')?.click();
    TestBed.tick();

    const item = document.querySelector<HTMLButtonElement>(
      '[trnDropdownMenuItem]',
    );
    expect(item).not.toBeNull();
    item?.click();
    TestBed.tick();

    expect(fixture.componentInstance.chosen).toBe(1);
  });

  it('draws the panel border from the overlay role instead of a ring', async () => {
    const { fixture } = await render(HostComponent);

    fixture.componentInstance.trigger().open();
    TestBed.tick();

    const panel = document.querySelector<HTMLElement>('[trnDropdownMenu]');
    expect(panel?.classList).toContain(
      'border-[var(--trinity-border-overlay)]',
    );
    expect(panel?.classList).toContain('ring-0');
  });

  it('opens programmatically through the Trinity trigger API', async () => {
    const { fixture } = await render(HostComponent);

    fixture.componentInstance.trigger().open();
    TestBed.tick();

    expect(document.querySelector('[trnDropdownMenuItem]')).not.toBeNull();
  });

  it('closes programmatically and publishes the existing closed event', async () => {
    const { fixture } = await render(HostComponent);

    fixture.componentInstance.trigger().open();
    TestBed.tick();
    expect(document.querySelector('[trnDropdownMenuItem]')).not.toBeNull();

    fixture.componentInstance.trigger().close();
    TestBed.tick();

    expect(document.querySelector('[trnDropdownMenuItem]')).toBeNull();
    expect(fixture.componentInstance.closed).toBe(1);
  });

  it('applies semantic item appearance without changing disabled behavior', async () => {
    const { fixture } = await render(HostComponent);

    fixture.componentInstance.trigger().open();
    TestBed.tick();

    const canonical = document.querySelector<HTMLElement>(
      '[data-testid=danger-item]',
    );
    const disabled = document.querySelector<HTMLButtonElement>(
      '[data-testid=disabled-item]',
    );

    expect(canonical?.dataset['trnVariant']).toBe('danger');
    const dangerRecipe = trnDropdownMenuItemRecipe('danger');
    expect(dangerRecipe).toContain('text-danger');
    expect(dangerRecipe).toContain('hover:bg-[var(--trinity-danger-tint-10)]');
    expect(dangerRecipe).toContain('focus:bg-[var(--trinity-danger-tint-10)]');
    expect(disabled?.getAttribute('data-disabled')).not.toBeNull();
  });

  it('publishes locked checked selections as a distinct disabled state', async () => {
    const { fixture } = await render(HostComponent);

    fixture.componentInstance.trigger().open();
    TestBed.tick();

    const locked = document.querySelector<HTMLButtonElement>(
      '[data-testid=locked-selection]',
    );
    const removable = document.querySelector<HTMLButtonElement>(
      '[data-testid=removable-selection]',
    );
    expect(locked?.getAttribute('data-disabled')).not.toBeNull();
    expect(locked?.getAttribute('data-checked')).not.toBeNull();
    expect(locked?.getAttribute('data-trn-selection-locked')).toBe('');
    expect(removable?.getAttribute('data-trn-selection-locked')).toBeNull();
  });
});

@Component({
  imports: [TrnDropdownMenuImports],
  template: `
    <button
      [trnDropdownMenuTrigger]="menu"
      [trnDropdownMenuTriggerData]="{ $implicit: 'General' }"
      (trnDropdownMenuOpened)="opened = opened + 1"
    >
      Open
    </button>
    <ng-template #menu let-room>
      <div trnDropdownMenu>
        <div trnDropdownMenuLabel data-testid="label">{{ room }}</div>
        <button
          trnDropdownMenuRadio
          [checked]="sort === 'recent'"
          data-testid="radio-recent"
          (triggered)="sort = 'recent'"
        >
          <trn-dropdown-menu-radio-indicator />
          Recent
        </button>
        <button
          trnDropdownMenuRadio
          [checked]="sort === 'name'"
          [keepOpen]="false"
          data-testid="radio-name"
          (triggered)="sort = 'name'"
        >
          Name
        </button>
        <button trnDropdownMenuRadio disabled data-testid="radio-disabled">
          Unavailable
        </button>
        <div trnDropdownMenuSeparator></div>
        <button trnDropdownMenuCheckbox data-testid="checkbox-open">
          <trn-dropdown-menu-checkbox-indicator />
          Stays open
        </button>
        <button
          trnDropdownMenuCheckbox
          [keepOpen]="false"
          data-testid="checkbox-closing"
        >
          Closes
        </button>
        <button
          [trnDropdownMenuSubTrigger]="more"
          [trnDropdownMenuTriggerData]="{ $implicit: 'nested' }"
          data-testid="sub-trigger"
          (trnDropdownMenuSubOpened)="subOpened = subOpened + 1"
        >
          More
          <trn-dropdown-menu-item-sub-indicator />
        </button>
      </div>
    </ng-template>
    <ng-template #more let-kind>
      <div trnDropdownMenuSub>
        <button trnDropdownMenuItem data-testid="sub-item">{{ kind }}</button>
      </div>
    </ng-template>
  `,
})
class SelectionHostComponent {
  readonly trigger = viewChild.required(TrnDropdownMenuTrigger);
  sort = 'recent';
  opened = 0;
  subOpened = 0;
}

const byTestId = (id: string) =>
  document.querySelector<HTMLButtonElement>(`[data-testid=${id}]`);

async function openSelectionMenu(options?: { focusFirstItem?: boolean }) {
  const { fixture } = await render(SelectionHostComponent);
  fixture.componentInstance.trigger().open(options);
  TestBed.tick();
  const choose = (id: string) => {
    byTestId(id)?.click();
    fixture.detectChanges();
    TestBed.tick();
  };
  return { host: fixture.componentInstance, choose };
}

describe('Trinity dropdown menu selections', () => {
  it('announces that it opened and hands its data to the menu', async () => {
    const { host } = await openSelectionMenu();

    expect(host.opened).toBe(1);
    expect(byTestId('label')?.textContent).toBe('General');
  });

  it('moves focus into the menu only for a keyboard opener', async () => {
    await openSelectionMenu();
    expect(document.activeElement).not.toBe(byTestId('radio-recent'));
    TestBed.resetTestingModule();

    await openSelectionMenu({ focusFirstItem: true });
    expect(document.activeElement).toBe(byTestId('radio-recent'));
  });

  it('shows which radio is chosen and which cannot be', async () => {
    await openSelectionMenu();

    expect(byTestId('radio-recent')?.getAttribute('aria-checked')).toBe('true');
    expect(byTestId('radio-name')?.getAttribute('aria-checked')).toBe('false');
    expect(byTestId('radio-disabled')?.getAttribute('aria-disabled')).toBe(
      'true',
    );
  });

  it('keeps the menu open after a radio choice unless the row asks to close it', async () => {
    const { host, choose } = await openSelectionMenu();

    choose('radio-name');
    expect(host.sort).toBe('name');
    expect(byTestId('radio-name')).toBeNull();
    TestBed.resetTestingModule();

    const reopened = await openSelectionMenu();
    reopened.host.sort = 'name';
    reopened.choose('radio-recent');
    expect(reopened.host.sort).toBe('recent');
    expect(byTestId('radio-recent')?.getAttribute('aria-checked')).toBe('true');
  });

  it('keeps the menu open after a checkbox toggle unless the row asks to close it', async () => {
    const { choose } = await openSelectionMenu();

    choose('checkbox-open');
    expect(byTestId('checkbox-open')).not.toBeNull();

    choose('checkbox-closing');
    expect(byTestId('checkbox-closing')).toBeNull();
  });

  it('opens a submenu with its own data, and closes it with the menu', async () => {
    const { host, choose } = await openSelectionMenu();

    choose('sub-trigger');
    expect(byTestId('sub-item')?.textContent).toBe('nested');
    expect(host.subOpened).toBe(1);

    host.trigger().close();
    TestBed.tick();
    expect(byTestId('sub-item')).toBeNull();
  });
});
