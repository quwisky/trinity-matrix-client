import { fireEvent, render } from '@trinity/testing';
import { TrnToastService } from '@trinity/components/overlay';
import type { RoomBridge } from '@trinity/data-access/room-administration';
import { ExternalBrowserService } from '@trinity/platform-native';
import { MockProvider } from 'ng-mocks';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { RoomSettingsBridgesComponent } from './room-settings-bridges.component';

const IRC: RoomBridge = {
  stateKey: 'irc',
  protocol: 'IRC',
  network: 'Libera Chat',
  channel: '#trinity',
  channelUrl: 'https://web.libera.chat/#trinity',
  bot: '@ircbot:hs',
  botJoined: true,
  creator: '@alice:hs',
  sender: '@admin:hs',
};
const BARE: RoomBridge = {
  stateKey: 'bare',
  protocol: null,
  network: null,
  channel: null,
  channelUrl: null,
  bot: null,
  botJoined: false,
  creator: null,
  sender: '@mallory:hs',
};

async function build(bridges: readonly RoomBridge[], opened = true) {
  const open = vi.fn(() => of(opened));
  const show = vi.fn();
  const result = await render(RoomSettingsBridgesComponent, {
    inputs: { bridges },
    providers: [
      MockProvider(ExternalBrowserService, { open }),
      MockProvider(TrnToastService, { show }),
    ],
  });
  const groups = () =>
    [...result.container.querySelectorAll('[data-testid="room-bridge"]')].map(
      (group) => group.textContent?.replace(/\s+/g, ' ').trim() ?? '',
    );
  const link = () =>
    result.container.querySelector<HTMLAnchorElement>(
      '[data-testid="room-bridge-channel-link"]',
    );
  return { ...result, open, show, groups, link };
}

describe('RoomSettingsBridgesComponent', () => {
  it('shows the network, remote room, bot and who set each bridge up', async () => {
    const { groups, container } = await build([IRC, BARE]);

    const [irc, bare] = groups();
    expect(irc).toContain('IRC · Libera Chat');
    expect(irc).toContain('#trinity');
    expect(irc).toContain('Bridge bot @ircbot:hs');
    expect(irc).toContain('@admin:hs');
    expect(irc).toContain('Requested by @alice:hs');
    expect(bare).toContain('Unknown network');
    expect(bare).toContain('@mallory:hs');
    expect(bare).not.toContain('Requested by');
    expect(
      container.querySelector('[data-testid="room-bridge-bot-absent"]'),
    ).toBeNull();
  });

  it('opens the remote room link through the external browser', async () => {
    const { link, open, show } = await build([IRC]);

    expect(link()?.getAttribute('href')).toBe(IRC.channelUrl);
    expect(link()?.getAttribute('rel')).toBe('noopener noreferrer');
    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    link()!.dispatchEvent(click);

    expect(click.defaultPrevented).toBe(true);
    expect(open).toHaveBeenCalledWith(IRC.channelUrl);
    expect(show).not.toHaveBeenCalled();
  });

  it('says so when the link could not be opened', async () => {
    const { link, show } = await build([IRC], false);

    fireEvent.click(link()!);

    expect(show).toHaveBeenCalledWith(
      'Could not open this link in a browser.',
      { duration: 4000, variant: 'danger' },
    );
  });

  it('shows a remote room without a usable URL as plain text', async () => {
    const { link, groups } = await build([{ ...IRC, channelUrl: null }]);

    expect(link()).toBeNull();
    expect(groups()[0]).toContain('#trinity');
  });

  it('renders a hostile name as text, not markup', async () => {
    const { container } = await build([
      { ...IRC, channel: '<img src=x onerror=alert(1)>', channelUrl: null },
    ]);

    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toContain('<img src=x onerror=alert(1)>');
  });

  it('says so when the bridge bot is not in the room', async () => {
    const { container } = await build([{ ...IRC, botJoined: false }]);

    expect(
      container.querySelector('[data-testid="room-bridge-bot-absent"]')
        ?.textContent,
    ).toContain('This bot is not in the room.');
  });
});
