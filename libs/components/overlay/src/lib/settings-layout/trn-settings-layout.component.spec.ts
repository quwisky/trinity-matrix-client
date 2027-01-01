import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ApplicationRef,
  Component,
  input,
  signal,
  type Provider,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TrnDialogRef } from '../dialog/trn-dialog-ref';
import { TrnDialogService } from '../dialog/trn-dialog.service';
import { render } from '@trinity/testing';
import { provideTrnIcons } from '@trinity/components/foundations';
import { Subject } from 'rxjs';
import { afterEach, expectTypeOf } from 'vitest';
import {
  TrnSettingsLayoutComponent,
  type TrnSettingsLayoutSection,
} from './trn-settings-layout.component';

const sections: readonly TrnSettingsLayoutSection[] = [
  { id: 'general', label: 'General', icon: 'settings', group: 'Basics' },
  { id: 'advanced', label: 'Advanced', icon: 'code', group: 'More' },
];

const dialogRef = (presentation: 'dialog' | 'fullscreen' | 'sheet') => ({
  provide: TrnDialogRef,
  useValue: new TrnDialogRef(
    { closed: new Subject(), close: () => undefined },
    presentation,
  ),
});
const sheetRef = dialogRef('sheet');

const renderLayout = (
  inputs: Record<string, unknown>,
  ...providers: Provider[]
) =>
  render(TrnSettingsLayoutComponent, {
    inputs,
    providers: [provideTrnIcons(), ...providers],
  });

@Component({
  imports: [TrnSettingsLayoutComponent],
  template: `
    <trn-settings-layout
      title="Preferences"
      [sections]="sections"
      [selectedSection]="selected()"
      [compact]="compact()"
      [directoryVisible]="directoryVisible()"
      (sectionSelected)="selected.set($event)"
    >
      <small settings-topbar-context>Acting account</small>
      <span settings-context>Context</span>
      <p settings-warning>Warning</p>
      <p settings-directory-header>Directory controls</p>
      <p settings-nav-footer>Build 1</p>
      <h2>General</h2>
    </trn-settings-layout>
  `,
})
class SettingsLayoutHostComponent {
  readonly sections = sections;
  readonly selected = signal<string | null>('general');
  readonly compact = signal(false);
  readonly directoryVisible = signal(true);
}

@Component({
  imports: [TrnSettingsLayoutComponent],
  template: `
    <trn-settings-layout title="People" heading="Ada" [sections]="[]">
      <i settings-heading-lead></i>
      <b settings-heading-badges>Admin</b>
      <p settings-heading-detail>@ada</p>
      <p>Body</p>
    </trn-settings-layout>
  `,
})
class HeadedLayoutHostComponent {}

@Component({
  imports: [TrnSettingsLayoutComponent],
  template: `
    <trn-settings-layout
      title="People"
      heading="Everybody"
      [sections]="sections"
      selectedSection="general"
      [compact]="compact()"
      [directoryVisible]="false"
    >
      @if (hasAction()) {
        <button settings-heading-action>Invite</button>
      }
      <p>Body</p>
    </trn-settings-layout>
  `,
})
class HeadingActionHostComponent {
  readonly sections = sections;
  readonly compact = input(false);
  readonly hasAction = input(true);
}

describe('TrnSettingsLayoutComponent', () => {
  it('leaves the main landmark to the page and names its content column', async () => {
    const { container } = await renderLayout({
      title: 'Preferences',
      heading: 'General',
      sections,
      selectedSection: 'general',
    });
    expect(container.querySelector('main')).toBeNull();
    expect(
      container.querySelector('[data-testid="settings-detail"]'),
    ).toHaveAccessibleName('General');
  });

  it('puts the heading test id on the section h1', async () => {
    const { container } = await renderLayout({
      title: 'Room settings',
      heading: 'Access',
      headingTestId: 'room-settings-section-heading',
      sections,
      selectedSection: 'general',
    });
    const h1 = container.querySelector('h1');

    expect(h1?.textContent?.trim()).toBe('Access');
    expect(h1?.getAttribute('data-testid')).toBe(
      'room-settings-section-heading',
    );
  });

  it('keeps compact section navigation with the directory hidden', async () => {
    const { container, getByRole } = await renderLayout({
      title: 'System status',
      sections,
      selectedSection: 'general',
      compact: true,
      directoryVisible: false,
    });
    expect(getByRole('button', { name: 'Back to sections' })).toBeTruthy();
    expect(container.querySelector('nav')).toHaveClass('settings-pane--hidden');
  });

  it.each([
    ['a centred dialog', 'dialog', 'dialog'],
    ['a full-screen dialog', 'fullscreen', 'fullscreen'],
    ['the routed page', null, 'fullscreen'],
  ] as const)('sizes itself for %s', async (_, presentation, expected) => {
    const { fixture } = await renderLayout(
      { title: 'Settings', sections, selectedSection: 'general' },
      ...(presentation ? [dialogRef(presentation)] : []),
    );
    expect(fixture.nativeElement.getAttribute('data-presentation')).toBe(
      expected,
    );
  });

  it('frames a centred dialog with the same shell as every other dialog', async () => {
    const closeRequested = vi.fn();
    const { container, getAllByRole } = await render(
      TrnSettingsLayoutComponent,
      {
        inputs: { title: 'Settings', sections, selectedSection: 'general' },
        on: { closeRequested },
        providers: [provideTrnIcons(), dialogRef('dialog')],
      },
    );
    const shell = container.querySelector('trn-dialog-shell');
    expect(shell?.querySelector('h2')?.textContent?.trim()).toBe('Settings');
    expect(shell?.querySelector('.settings-layout__nav')).toBeTruthy();
    // One close: the shell's X, named for settings, not a second one in the column.
    const closes = getAllByRole('button', { name: 'Close settings' });
    expect(closes).toHaveLength(1);
    expect(shell?.querySelector('header')?.contains(closes[0])).toBe(true);
    closes[0].click();
    expect(closeRequested).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])(
    'keeps the shell X the only close in a compact centred dialog (list: %s)',
    async (directoryVisible) => {
      const { getAllByRole } = await renderLayout(
        {
          title: 'Settings',
          sections,
          selectedSection: 'general',
          compact: true,
          directoryVisible,
        },
        dialogRef('dialog'),
      );
      expect(getAllByRole('button', { name: 'Close settings' })).toHaveLength(
        1,
      );
    },
  );

  it('frames a sheet opened by the dialog service', async () => {
    const { container, getAllByRole, queryAllByRole } = await renderLayout(
      {
        title: 'System status',
        sections,
        selectedSection: 'general',
        compact: true,
        directoryVisible: false,
      },
      sheetRef,
    );
    expect(
      container
        .querySelector('trn-dialog-shell [data-testid="dialog-surface"]')
        ?.getAttribute('data-trn-layout'),
    ).toBe('sheet');
    // A sheet closes from the shell's block, labelled Close since nothing is cancelled.
    expect(queryAllByRole('button', { name: 'Close settings' })).toHaveLength(
      0,
    );
    expect(queryAllByRole('button', { name: 'Cancel' })).toHaveLength(0);
    expect(getAllByRole('button', { name: 'Close' })).toHaveLength(1);
  });

  it('puts Back and the section heading on one row under a framed header', async () => {
    const { container, getByRole } = await renderLayout(
      {
        title: 'System status',
        heading: 'Overview',
        sections,
        selectedSection: 'general',
        compact: true,
        directoryVisible: false,
      },
      sheetRef,
    );
    const back = getByRole('button', { name: 'Back to sections' });
    const heading = getByRole('heading', { level: 1, name: 'Overview' });
    expect(back.parentElement).toBe(heading.parentElement);
    expect(container.querySelectorAll('h1')).toHaveLength(1);
  });

  it('leaves the list title to a framed header, keeping it for focus and screen readers', async () => {
    const { container } = await renderLayout(
      {
        title: 'Settings',
        sections,
        selectedSection: null,
        compact: true,
        directoryVisible: true,
      },
      sheetRef,
    );
    const listHead = container.querySelector('.settings-layout__list-head');
    expect(listHead?.querySelector('h1')?.textContent?.trim()).toBe('Settings');
    expect(listHead?.classList).toContain('sr-only');
  });

  it('has no dialog shell outside a centred dialog', async () => {
    const { container, getByRole } = await renderLayout({
      title: 'Settings',
      sections,
      selectedSection: 'general',
    });
    expect(container.querySelector('trn-dialog-shell')).toBeNull();
    expect(getByRole('button', { name: 'Close settings' })).toBeTruthy();
  });

  it('puts the close button in the compact top bar beside Back', async () => {
    const compact = await renderLayout({
      title: 'Settings',
      sections,
      selectedSection: 'general',
      compact: true,
      directoryVisible: false,
    });
    const bar = compact.container.querySelector('.settings-layout__topbar');
    expect(bar).toBeTruthy();
    expect(bar?.querySelector('[aria-label="Back to sections"]')).toBeTruthy();
    expect(
      bar?.querySelector(
        '[data-testid="settings-close"], .settings-layout__close',
      ),
    ).toBeTruthy();
    expect(
      compact.getByRole('button', { name: 'Close settings' }),
    ).toBeTruthy();
    expect(
      compact.container.querySelectorAll('.settings-layout__close'),
    ).toHaveLength(1);
  });

  it('keeps the close button beside the column, not in a top bar, when wide', async () => {
    const wide = await renderLayout({
      title: 'Settings',
      sections,
      selectedSection: 'general',
    });
    expect(wide.container.querySelector('.settings-layout__topbar')).toBeNull();
    expect(
      wide.container.querySelectorAll('.settings-layout__close'),
    ).toHaveLength(1);
  });

  describe('full-screen layer', () => {
    const css = readFileSync(
      join(import.meta.dirname, 'trn-settings-layout.component.scss'),
      'utf8',
    );
    const rule = (selector: string): string =>
      new RegExp(`${selector.replace('.', '\\.')}\\s*\\{([^}]*)\\}`, 'u').exec(
        css,
      )?.[1] ?? '';

    it('puts the nav on the app ground and the content on the pane', async () => {
      const { container } = await render(SettingsLayoutHostComponent, {
        providers: [provideTrnIcons()],
      });
      expect(container.querySelector('.settings-layout__nav')).toBeTruthy();
      expect(container.querySelector('.settings-layout__content')).toBeTruthy();
      expect(container.querySelector('[trnoverlaysurface]')).toBeNull();
      const nav = rule('.settings-layout__nav');
      expect(nav).toContain('background: var(--trinity-surface-app)');
      expect(nav).toContain('flex: 0 0 35%');
      expect(nav).toContain('min-inline-size: 218px');
      const inner = rule('.settings-layout__nav-inner');
      expect(inner).toContain('inline-size: 192px');
      expect(inner).toContain('margin-inline-start: auto');
      expect(rule('.settings-layout__group-label')).toContain(
        'text-transform: uppercase',
      );
      expect(rule('.settings-layout__content')).toContain(
        'background: var(--trinity-surface-pane)',
      );
      expect(rule('.settings-layout__column')).toContain(
        'max-inline-size: 740px',
      );
      const title = rule('.settings-layout__column h1');
      expect(title).toContain('font-size: var(--trinity-text-lg)');
      expect(title).toContain('font-weight: 700');
      // A long section name at the largest text size wraps beside Back.
      expect(title).toContain('overflow-wrap: anywhere');
      expect(title).toContain('line-height: 1.4');
    });

    it('renders the top bar context between Back and Close of a compact section only', async () => {
      const { container, fixture, getByText, getByRole } = await render(
        SettingsLayoutHostComponent,
        { providers: [provideTrnIcons()] },
      );
      expect(container.querySelector('small')).toBeNull();

      fixture.componentInstance.compact.set(true);
      fixture.componentInstance.directoryVisible.set(false);
      fixture.detectChanges();

      const context = getByText('Acting account');
      expect(context.previousElementSibling).toBe(
        getByRole('button', { name: 'Back to sections' }),
      );
      expect(context.nextElementSibling).toHaveClass('settings-layout__close');
    });

    it('renders the context and warning before the section title', async () => {
      const { container } = await render(SettingsLayoutHostComponent, {
        providers: [provideTrnIcons()],
      });
      const column = container.querySelector('.settings-layout__column')!;
      const order = Array.from(column.children).map(
        (el) =>
          el.getAttribute('settings-context') ??
          el.getAttribute('settings-warning') ??
          el.querySelector('h1')?.tagName,
      );
      expect(order.slice(0, 3)).toEqual(['', '', 'H1']);
      expect(column.children[0]?.textContent).toContain('Context');
      expect(column.children[1]?.textContent).toContain('Warning');
    });

    it('renders a picture, badges and a detail with the section title', async () => {
      const { container, getByRole } = await render(HeadedLayoutHostComponent, {
        providers: [provideTrnIcons()],
      });
      const heading = container.querySelector('.settings-layout__heading')!;

      expect(heading.firstElementChild?.tagName).toBe('I');
      const title = getByRole('heading', { level: 1, name: 'Ada' });
      expect(title.nextElementSibling?.tagName).toBe('B');
      expect(title.parentElement!.nextElementSibling).toBe(
        heading.querySelector('[settings-heading-detail]'),
      );
      expect(heading).not.toHaveTextContent('Body');
    });

    it.each([
      ['wide', false],
      ['compact', true],
    ])('puts an action at the end of the heading, %s', async (_, compact) => {
      const { container, getByRole, fixture } = await render(
        HeadingActionHostComponent,
        { inputs: { compact }, providers: [provideTrnIcons()] },
      );
      const heading = container.querySelector('.settings-layout__heading')!;

      expect(heading.lastElementChild).toBe(
        getByRole('button', { name: 'Invite' }),
      );
      expect(heading.firstElementChild).toContainElement(
        getByRole('heading', { level: 1, name: 'Everybody' }),
      );

      fixture.componentRef.setInput('hasAction', false);
      fixture.detectChanges();
      expect(heading.children).toHaveLength(1);
    });

    it('gives the action its width, and the heading the rest of the row', () => {
      const row = '.settings-layout__heading:has(> [settings-heading-action])';
      const ruleOf = (selector: string): string =>
        css.split(`${selector} {`)[1]?.split('}')[0] ?? '';

      expect(ruleOf(row)).toContain('display: flex');
      expect(ruleOf(`${row} > div`)).toContain('flex: 1');
    });

    it('closes from the same icon button as every other dialog', async () => {
      const closeRequested = vi.fn();
      const { getByRole, container } = await render(
        TrnSettingsLayoutComponent,
        {
          inputs: {
            title: 'Preferences',
            sections,
            selectedSection: 'general',
          },
          on: { closeRequested },
          providers: [provideTrnIcons()],
        },
      );
      const close = getByRole('button', { name: 'Close settings' });
      // The dialog shell's close: a small ghost icon `trnBtn`, with no caption.
      expect(close.hasAttribute('data-trn-icon-button')).toBe(true);
      expect(close.textContent?.trim()).toBe('');
      expect(container.textContent).not.toContain('ESC');
      close.click();
      expect(closeRequested).toHaveBeenCalledTimes(1);
    });

    it('leaves Escape to the dialog unless compact with a section open', async () => {
      const closeRequested = vi.fn();
      const backRequested = vi.fn();
      const { container, fixture } = await render(TrnSettingsLayoutComponent, {
        inputs: {
          title: 'Preferences',
          sections,
          selectedSection: 'general',
        },
        on: { closeRequested, backRequested },
        providers: [provideTrnIcons()],
      });
      const setInputs = (
        f: {
          componentRef: { setInput(n: string, v: unknown): void };
          detectChanges(): void;
        },
        values: Record<string, unknown>,
      ): void => {
        for (const [k, v] of Object.entries(values))
          f.componentRef.setInput(k, v);
        f.detectChanges();
      };
      const press = (): { reachedBody: boolean; prevented: boolean } => {
        const reached = vi.fn();
        document.body.addEventListener('keydown', reached);
        const event = new KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
        });
        container.querySelector('button')!.dispatchEvent(event);
        document.body.removeEventListener('keydown', reached);
        return {
          reachedBody: reached.mock.calls.length > 0,
          prevented: event.defaultPrevented,
        };
      };
      // Wide: the dialog's own Escape (and its guard) owns the close.
      expect(press()).toEqual({ reachedBody: true, prevented: false });
      // Compact with the directory showing: still the dialog's close.
      setInputs(fixture, {
        title: 'Preferences',
        sections,
        selectedSection: 'general',
        compact: true,
        directoryVisible: true,
      });
      expect(press().reachedBody).toBe(true);
      expect(backRequested).not.toHaveBeenCalled();
      // Compact with a section open: back to the list, and the dialog stays open.
      setInputs(fixture, {
        title: 'Preferences',
        sections,
        selectedSection: 'general',
        compact: true,
        directoryVisible: false,
      });
      expect(press()).toEqual({ reachedBody: false, prevented: true });
      expect(backRequested).toHaveBeenCalledTimes(1);
      expect(closeRequested).not.toHaveBeenCalled();
    });

    it('keeps a close button and heading on the compact list', async () => {
      const closeRequested = vi.fn();
      const { container, getByRole } = await render(
        TrnSettingsLayoutComponent,
        {
          inputs: {
            title: 'Preferences',
            sections,
            selectedSection: null,
            compact: true,
            directoryVisible: true,
          },
          on: { closeRequested },
          providers: [provideTrnIcons()],
        },
      );
      const nav = container.querySelector('nav')!;
      const close = getByRole('button', { name: 'Close settings' });
      expect(nav.contains(close)).toBe(true);
      expect(nav.querySelector('h1[data-settings-autofocus]')).toBeTruthy();
      expect(container.querySelectorAll('h1')).toHaveLength(1);
      expect(
        container.querySelectorAll('.settings-layout__close'),
      ).toHaveLength(1);
      close.click();
      expect(closeRequested).toHaveBeenCalledTimes(1);
    });

    it('names the close action and keeps the workspace test id', async () => {
      const { container, getByRole } = await renderLayout({
        title: 'System status',
        sections,
        selectedSection: 'general',
        closeLabel: 'Close System status',
      });
      expect(getByRole('button', { name: 'Close System status' })).toBeTruthy();
      expect(
        container.querySelector('[data-testid="settings-workspace"]'),
      ).toBeTruthy();
    });
  });

  describe('inside the dialog stack', () => {
    @Component({
      imports: [TrnSettingsLayoutComponent],
      template: `<trn-settings-layout
        title="Preferences"
        [sections]="sections"
        selectedSection="general"
        (closeRequested)="closed = true"
      />`,
    })
    class LayerComponent {
      readonly sections = sections;
      closed = false;
    }

    @Component({ template: '<p>Inner overlay</p>' })
    class InnerComponent {}

    afterEach(() => TestBed.inject(TrnDialogService).closeAll());

    const escape = (): void => {
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Escape',
          keyCode: 27,
          bubbles: true,
          cancelable: true,
        }),
      );
    };

    it('closes an inner overlay first, then asks the dismiss guard once', () => {
      const guard = vi.fn(() => false);
      const dialogs = TestBed.inject(TrnDialogService);
      dialogs.open(LayerComponent, {
        placement: 'fullscreen',
        dismissGuard: guard,
      });
      TestBed.inject(ApplicationRef).tick();
      dialogs.open(InnerComponent);
      TestBed.inject(ApplicationRef).tick();
      expect(document.querySelectorAll('.cdk-dialog-container')).toHaveLength(
        2,
      );

      escape();
      TestBed.inject(ApplicationRef).tick();
      expect(document.querySelectorAll('.cdk-dialog-container')).toHaveLength(
        1,
      );
      expect(guard).not.toHaveBeenCalled();

      escape();
      expect(guard).toHaveBeenCalledOnce();
      expect(dialogs.hasOpen()).toBe(true);
    });
  });

  it('compact directory sets each group in a card', async () => {
    const { container } = await renderLayout({
      title: 'Preferences',
      sections: [
        ...sections,
        { id: 'more2', label: 'More two', icon: 'code', group: 'More' },
      ],
      compact: true,
    });
    const cards = container.querySelectorAll(
      '[data-testid="settings-directory-group"]',
    );
    expect(cards).toHaveLength(2);
    expect(cards[0].previousElementSibling).toHaveClass(
      'settings-layout__group-label',
    );
    expect(cards[0].previousElementSibling?.textContent?.trim()).toBe('Basics');
    expect(
      cards[1].querySelectorAll('[data-trn-settings-section]'),
    ).toHaveLength(2);
    expect(cards[1].querySelectorAll('trn-inset-divider')).toHaveLength(1);
    expect(cards[1].querySelector('trn-inset-divider')).toHaveClass(
      'ms-[calc(min(1rem,16px)*2+1.5rem)]',
    );
    const row = cards[0].querySelector('[data-testid="settings-tab-general"]');
    expect(row?.getAttribute('data-trn-settings-section')).toBe('general');
    expect(row?.querySelector('trn-icon[name="chevron-right"]')).toBeTruthy();
  });

  it('insets a framed compact directory like the shell footer', () => {
    // jsdom applies no component styles, so this reads the rule from the scss text.
    const css = readFileSync(
      join(import.meta.dirname, 'trn-settings-layout.framed.scss'),
      'utf8',
    );
    expect(css).toMatch(
      /\[data-compact='true'\]\s*\{\s*:is\(\.settings-layout__nav, \.settings-layout__column\)\s*\{[^}]*padding-inline: var\(--settings-layout-gutter\)/u,
    );
  });

  it('names each compact card by its group label', async () => {
    const { container } = await renderLayout({
      title: 'Preferences',
      sections,
      compact: true,
    });
    const cards = container.querySelectorAll<HTMLElement>(
      '[data-testid="settings-directory-group"]',
    );
    expect(cards).toHaveLength(2);
    cards.forEach((card) => {
      expect(card).toHaveAttribute('role', 'group');
      const label = card.previousElementSibling as HTMLElement;
      expect(label.id).not.toBe('');
      expect(card.getAttribute('aria-labelledby')).toBe(label.id);
    });
    expect(cards[0].getAttribute('aria-labelledby')).not.toBe(
      cards[1].getAttribute('aria-labelledby'),
    );
  });

  it('wide directory is unchanged', async () => {
    const { container } = await renderLayout({
      title: 'Preferences',
      sections,
      selectedSection: 'general',
    });
    expect(
      container.querySelector('[data-testid="settings-directory-group"]'),
    ).toBeNull();
    expect(
      container.querySelectorAll('.settings-layout__nav-item'),
    ).toHaveLength(2);
    expect(
      container.querySelector('.settings-layout__nav-item.is-active'),
    ).toHaveAttribute('aria-current', 'page');
  });

  it('group label is sentence case in compact', async () => {
    // jsdom applies no component styles; the utilities override the uppercase base rule.
    const { container } = await renderLayout({
      title: 'Preferences',
      sections,
      compact: true,
    });
    const label = container.querySelector('.settings-layout__group-label');
    expect(label).toHaveClass('normal-case', 'tracking-normal');
    expect(label?.className).toContain('var(--trinity-type-control-size)');
  });

  describe('an entry that acts', () => {
    const withAction = {
      title: 'Preferences',
      sections: [
        { id: 'one', label: 'One', icon: 'settings' },
        { id: 'leave', label: 'Leave', icon: 'log-out', isAction: true },
      ],
    };

    it('sits in a card of its own in the compact directory, without a chevron', async () => {
      const { container } = await renderLayout({
        ...withAction,
        compact: true,
      });

      const cards = container.querySelectorAll(
        '[data-testid="settings-directory-group"]',
      );
      expect(cards).toHaveLength(2);
      expect(cards[1]).toHaveClass('mt-4');
      const row = cards[1].querySelector('[data-testid="settings-leave"]');
      expect(row).toHaveTextContent('Leave');
      expect(row?.querySelector('trn-icon[name="chevron-right"]')).toBeNull();
      expect(
        container.querySelector('.settings-layout__group-label'),
      ).toBeNull();
    });

    it('is set apart in the wide directory and reports its press', async () => {
      const { container, fixture } = await renderLayout(withAction);
      const chosen = vi.fn();
      fixture.componentInstance.sectionSelected.subscribe(chosen);

      const row = container.querySelector<HTMLElement>(
        '[data-testid="settings-leave"]',
      );
      expect(row).toHaveClass('mt-4');
      expect(
        container.querySelector('[data-testid="settings-tab-one"]'),
      ).not.toHaveClass('mt-4');
      expect(
        container.querySelector('.settings-layout__group-label'),
      ).toBeNull();

      row?.click();
      expect(chosen).toHaveBeenCalledExactlyOnceWith('leave');
    });
  });

  it('publishes the domain-neutral section contract', () => {
    expectTypeOf<TrnSettingsLayoutSection>().toEqualTypeOf<{
      readonly id: string;
      readonly label: string;
      readonly icon: import('@trinity/components/foundations').TrnIconName;
      readonly group?: string;
      readonly isAction?: boolean;
    }>();
  });

  it('renders the projected context, warning, footer, and selected directory state', async () => {
    const { container } = await render(SettingsLayoutHostComponent, {
      providers: [provideTrnIcons()],
    });

    expect(container.querySelector('h1')?.textContent?.trim()).toBe(
      'Preferences',
    );
    expect(container.querySelector('nav')?.getAttribute('aria-label')).toBe(
      'Preferences sections',
    );
    expect(
      container.querySelector('nav [settings-directory-header]')?.textContent,
    ).toBe('Directory controls');
    expect(
      container.querySelector('[settings-context]')?.textContent,
    ).toContain('Context');
    expect(
      container.querySelector('[settings-warning]')?.textContent,
    ).toContain('Warning');
    expect(
      container.querySelector('[settings-nav-footer]')?.textContent,
    ).toContain('Build 1');
    expect(
      container.querySelector('[data-testid="settings-tab-general"]'),
    ).toHaveAttribute('aria-current', 'page');
  });

  it('emits selection and uses the compact directory visibility for pane swapping', async () => {
    const { container, fixture } = await render(SettingsLayoutHostComponent, {
      providers: [provideTrnIcons()],
    });
    const host = fixture.componentInstance;

    container
      .querySelector<HTMLButtonElement>('[data-testid="settings-tab-advanced"]')
      ?.click();
    expect(host.selected()).toBe('advanced');

    host.directoryVisible.set(false);
    fixture.detectChanges();
    expect(
      container
        .querySelector<HTMLElement>('[data-testid="settings-directory"]')
        ?.classList.contains('settings-pane--hidden'),
    ).toBe(false);

    host.compact.set(true);
    host.directoryVisible.set(true);
    fixture.detectChanges();
    expect(
      container
        .querySelector<HTMLElement>('[data-testid="settings-detail"]')
        ?.classList.contains('settings-pane--hidden'),
    ).toBe(true);
    expect(
      container.querySelector('[data-testid="settings-mobile-back"]'),
    ).toBeNull();

    host.directoryVisible.set(false);
    fixture.detectChanges();
    expect(
      container
        .querySelector<HTMLElement>('[data-testid="settings-detail"]')
        ?.classList.contains('settings-pane--hidden'),
    ).toBe(false);
    expect(
      container
        .querySelector<HTMLElement>('[data-testid="settings-directory"]')
        ?.classList.contains('settings-pane--hidden'),
    ).toBe(true);
    expect(
      container.querySelector('[data-testid="settings-mobile-back"]'),
    ).toBeTruthy();
  });
});

@Component({
  imports: [TrnSettingsLayoutComponent],
  template: `
    <trn-settings-layout
      title="Preferences"
      [sections]="sections"
      selectedSection="general"
      heading="General"
      [compact]="compact"
      [directoryVisible]="compact"
    />
  `,
})
class HeadingHostComponent {
  readonly sections = sections;
  readonly compact = true;
}

describe('TrnSettingsLayoutComponent heading', () => {
  it('keeps the title as the h1 of the compact list', async () => {
    const list = await render(HeadingHostComponent, {
      providers: [provideTrnIcons()],
    });
    expect(list.container.querySelector('h1')?.textContent?.trim()).toBe(
      'Preferences',
    );
  });

  describe('focusSectionHeading', () => {
    it.each([
      ["the section's", false, 'General'],
      ["the directory's while a phone shows only that", true, 'Preferences'],
    ])('focuses the heading: %s', async (_which, directoryVisible, name) => {
      const view = await renderLayout({
        title: 'Preferences',
        heading: 'General',
        sections,
        selectedSection: 'general',
        compact: true,
        directoryVisible,
      });

      view.fixture.componentInstance.focusSectionHeading();

      expect(view.getByRole('heading', { level: 1, name })).toHaveFocus();
    });
  });
});
