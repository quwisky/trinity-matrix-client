import {
  applicationConfig,
  type Meta,
  moduleMetadata,
  type StoryObj,
} from '@storybook/angular-vite';
import { TrnButton } from '@trinity/components/controls';
import { provideTrnIcons } from '@trinity/components/foundations';
import { AttentionCardComponent } from './attention-card.component';

/** The cards of the Needs attention dialog, at a 390px phone width. */
const meta: Meta<AttentionCardComponent> = {
  title: 'Components/Attention card',
  component: AttentionCardComponent,
  decorators: [
    applicationConfig({ providers: [provideTrnIcons()] }),
    moduleMetadata({ imports: [TrnButton] }),
  ],
};

export default meta;
type Story = StoryObj<AttentionCardComponent>;

const encryption = `
  <trn-attention-card icon="lock" title="Unlock your encrypted messages"
    body="This device needs your recovery key to read all your encrypted messages.">
    <button trnBtn trnAttentionActions size="sm" type="button">Use recovery key</button>
    <button trnBtn trnAttentionActions size="sm" presentation="outline" type="button">
      Verify with another device
    </button>
  </trn-attention-card>`;

const signInAgain = `
  <trn-attention-card icon="lock" title="Sign in again"
    body="Sign in again to encrypt the keys on this device.">
    <button trnBtn trnAttentionActions size="sm" type="button">Sign in again</button>
  </trn-attention-card>`;

const slidingSyncLost = `
  <trn-attention-card icon="rotate-ccw" title="Faster sync stopped"
    body="Faster sync isn't available for @alice:example.org any more.">
    <button trnBtn trnAttentionActions size="sm" shape="wrap" type="button">Switch to classic sync</button>
    <button trnBtn trnAttentionActions size="sm" presentation="outline" shape="wrap" type="button">
      Restart Trinity Chat
    </button>
  </trn-attention-card>`;

const limited = `
  <trn-attention-card icon="shield-alert" title="Some features are limited"
    body="Protected browser storage is unavailable.">
    <button trnBtn trnAttentionActions size="sm" presentation="outline" type="button">
      System status
    </button>
  </trn-attention-card>`;

const phone = (cards: string) => ({
  template: `<div class="flex flex-col gap-3" style="inline-size: 390px">${cards}</div>`,
});

export const Encryption: Story = { render: () => phone(encryption) };
export const SignInAgain: Story = { render: () => phone(signInAgain) };
export const SlidingSyncLost: Story = { render: () => phone(slidingSyncLost) };
export const Limited: Story = { render: () => phone(limited) };

const all = encryption + signInAgain + slidingSyncLost + limited;

/** Every kind stacked as the dialog lists them, in light Mode. */
export const AllLight: Story = {
  render: () => phone(all),
  globals: { mode: 'light' },
};

/** Every kind stacked as the dialog lists them, in dark Mode. */
export const AllDark: Story = {
  render: () => phone(all),
  globals: { mode: 'dark' },
};
