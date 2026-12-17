import { type Meta, type StoryObj } from '@storybook/angular-vite';
import { PaneHandleComponent } from './pane-handle.component';

const meta: Meta<PaneHandleComponent> = {
  title: 'Components/Pane handle',
  component: PaneHandleComponent,
  decorators: [
    (story) => ({
      ...story(),
      moduleMetadata: { imports: [PaneHandleComponent] },
    }),
  ],
  parameters: {
    docs: {
      description: {
        component:
          'A keyboard and pointer operable vertical splitter. It writes one CSS custom property on the shell during a drag and emits the final width once on release.',
      },
    },
  },
};

export default meta;
type Story = StoryObj<PaneHandleComponent>;

const split = (panel: boolean, label: string) => `
  <div data-shell-root class="flex h-40 w-96" [style.--pane-w.px]="width">
    <div class="sized-pane shrink-0 bg-muted" style="width: var(--pane-w)">First pane</div>
    <trn-pane-handle
      ${panel ? 'panel' : ''}
      cssVariable="--pane-w"
      label="${label}"
      paneSelector=".sized-pane"
      [value]="width"
      [min]="96"
      [max]="256"
      (committed)="width = $event"
    />
    <div class="min-w-0 flex-1 bg-card">Second pane</div>
  </div>`;

/** The default divider between two panes. */
export const Default: Story = {
  render: () => ({
    props: { width: 160 },
    template: split(false, 'Pane width'),
  }),
};

/** The panel's start edge, drawn as an accent line on hover and while dragging. */
export const Panel: Story = {
  render: () => ({
    props: { width: 160 },
    template: split(true, 'Side panel width'),
  }),
};
