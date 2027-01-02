import {
  applicationConfig,
  type Meta,
  moduleMetadata,
  type StoryObj,
} from '@storybook/angular-vite';
import { TrnButton } from '@trinity/components/controls';
import { provideTrnIcons } from '@trinity/components/foundations';
import {
  TrnInsetDividerComponent,
  TrnInsetGroup,
  TrnInsetNote,
  TrnInsetRow,
  TrnInsetStaticRow,
} from './trn-inset-group';
import { TrnInsetRowContentComponent } from './trn-inset-row-content.component';
import { TrnInsetSwitchRowComponent } from './trn-inset-switch-row.component';

const meta: Meta = {
  title: 'Components/Inset rows',
  decorators: [
    applicationConfig({ providers: [provideTrnIcons()] }),
    moduleMetadata({
      imports: [
        TrnButton,
        TrnInsetDividerComponent,
        TrnInsetGroup,
        TrnInsetNote,
        TrnInsetRow,
        TrnInsetRowContentComponent,
        TrnInsetStaticRow,
        TrnInsetSwitchRowComponent,
      ],
    }),
  ],
};

export default meta;
type Story = StoryObj;

/** Every kind of row in one card, with a note under it. */
export const Rows: Story = {
  render: () => ({
    props: { locked: true },
    template: `
      <div class="max-w-md p-6">
        <div trnInsetGroup>
          <button trnBtn trnInsetRow type="button" shape="row" variant="secondary">
            <trn-inset-row-content
              icon="users"
              label="Members"
              hint="Two of them are admins"
              value="12"
              trailing="chevron-right"
            />
          </button>
          <trn-inset-divider />
          <button
            trnBtn
            trnInsetRow
            type="button"
            shape="row"
            variant="secondary"
            aria-labelledby="availability-label availability-value"
          >
            <trn-inset-row-content
              rowId="availability"
              label="Availability"
              value="Online"
              dotClass="bg-success"
              trailing="chevron-right"
            />
          </button>
          <trn-inset-divider inset="edge" />
          <button trnBtn trnInsetRow type="button" shape="row" variant="secondary">
            <trn-inset-row-content label="Laptop" hint="Used 2 hours ago" trailing="chevron-right" />
          </button>
          <trn-inset-divider inset="edge" />
          <button
            trnBtn
            trnInsetRow
            type="button"
            shape="row"
            variant="danger"
            presentation="ghost"
          >
            <trn-inset-row-content icon="trash-2" label="Delete room" />
          </button>
          <trn-inset-divider inset="edge" />
          <div trnInsetStaticRow class="text-base font-medium">
            <trn-inset-row-content label="Key backup" value="On" />
          </div>
          <trn-inset-divider inset="edge" />
          <trn-inset-switch-row
            switchId="app-lock"
            label="Lock the app"
            hint="Asks for your PIN when you come back"
            [checked]="locked"
            (checkedChange)="locked = $event"
          />
        </div>
        <p trnInsetNote>These settings apply to this device only.</p>
      </div>
    `,
  }),
};
