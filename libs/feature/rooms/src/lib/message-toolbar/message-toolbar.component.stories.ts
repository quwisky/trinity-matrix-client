import { provideHttpClient } from '@angular/common/http';
import {
  applicationConfig,
  type Meta,
  type StoryObj,
} from '@storybook/angular-vite';
import { provideTrinityI18n } from '@trinity/runtime/i18n';
import {
  MessageToolbarComponent,
  type MessageToolbarCaps,
} from './message-toolbar.component';

const ALL_ACTIONS: MessageToolbarCaps = {
  canEdit: true,
  canDelete: true,
  canPin: true,
  pinned: false,
  canThread: true,
  canQuote: true,
  canRespond: true,
  canForward: true,
};

const meta: Meta<MessageToolbarComponent> = {
  title: 'Components/Message Toolbar',
  component: MessageToolbarComponent,
  decorators: [
    applicationConfig({
      providers: [
        provideHttpClient(),
        provideTrinityI18n({ languages: [{ tag: 'en', endonym: 'English' }] }),
      ],
    }),
  ],
  parameters: { layout: 'centered' },
};

export default meta;
type Story = StoryObj<MessageToolbarComponent>;

/** The floating surface and its complete inline action set. */
export const AllActions: Story = {
  args: { caps: ALL_ACTIONS },
};

/** Compact changes desktop chrome while the coarse-pointer floor remains global. */
export const Compact: Story = {
  args: { caps: ALL_ACTIONS },
  globals: { density: 'compact' },
};
