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
  channelHost: 'web.libera.chat',
  bot: '@ircbot:hs',
  botJoined: true,
  creator: '@alice:hs',
  sender: '@ircbot:hs',
};
const BARE: RoomBridge = {
  stateKey: 'bare',
  protocol: null,
  network: null,
  channel: null,
  channelUrl: null,
  channelHost: null,
  bot: null,
  botJoined: false,
  creator: null,
  sender: '@mallory:hs',
};

async function build(
  listed: readonly RoomBridge[],
  opened = true,
  unlistedCount = 0,
) {
  const open = vi.fn(() => of(opened));
  const show = vi.fn();
  const result = await render(RoomSettingsBridgesComponent, {
    inputs: { bridges: { listed, unlistedCount } },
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
  /** The details beside the term `term` in the bridge at `index`, whitespace-collapsed. */
  const row = (term: string, index = 0): string | null => {
    const group = result.container.querySelectorAll(
      '[data-testid="room-bridge"]',
    )[index];
    const dt = [...(group?.querySelectorAll('dt') ?? [])].find(
      (el) => el.textContent?.trim() === term,
    );
    return (
      dt?.nextElementSibling?.textContent?.replace(/\s+/g, ' ').trim() ?? null
    );
  };
  const note = (testId: string) =>
    result.container
      .querySelector(`[data-testid="${testId}"]`)
      ?.textContent?.trim() ?? null;
  return { ...result, open, show, groups, link, row, note };
}

describe('RoomSettingsBridgesComponent', () => {
  it('shows the network, remote room, bot and who set each bridge up', async () => {
    const { groups, row, note } = await build([IRC, BARE]);

    expect(groups()[0]).toContain('IRC · Libera Chat');
    expect(row('Remote room')).toContain('#trinity');
    expect(row('Bridge bot')).toBe('@ircbot:hs');
    expect(row('Set up by')).toBe('@ircbot:hs');
    expect(row('Requested by')).toBe('@alice:hs');
    expect(groups()[1]).toContain('Unknown network');
    expect(row('Remote room', 1)).toBe('Unknown');
    expect(row('Set up by', 1)).toBe('@mallory:hs');
    expect(row('Requested by', 1)).toBeNull();
    expect(note('room-bridge-bot-absent')).toBeNull();
    expect(note('room-bridge-sender-not-bot')).toBeNull();
    expect(note('room-bridges-more')).toBeNull();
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

  it('shows where a link leads instead of letting the remote room name it', async () => {
    const { link, row } = await build([
      {
        ...IRC,
        channel: 'accounts.example.com',
        channelUrl: 'https://evil.tld/login',
        channelHost: 'evil.tld',
      },
    ]);

    expect(link()?.textContent?.trim()).toBe('evil.tld');
    expect(row('Remote room')).toContain('accounts.example.com');
  });

  it('shows a remote room without a usable URL as plain text', async () => {
    const { link, row } = await build([
      { ...IRC, channelUrl: null, channelHost: null },
    ]);

    expect(link()).toBeNull();
    expect(row('Remote room')).toBe('#trinity');
  });

  it('renders a hostile name as text, not markup', async () => {
    const { container, row } = await build([
      { ...IRC, channel: '<img src=x onerror=alert(1)>' },
    ]);

    expect(container.querySelector('img')).toBeNull();
    expect(row('Remote room')).toContain('<img src=x onerror=alert(1)>');
  });

  it('says so when the bridge bot is not in the room', async () => {
    const { note } = await build([{ ...IRC, botJoined: false }]);

    expect(note('room-bridge-bot-absent')).toBe('This bot is not in the room.');
  });

  it('says so when someone other than the bridge bot sent the details', async () => {
    const { note } = await build([{ ...IRC, sender: '@mallory:hs' }]);

    expect(note('room-bridge-sender-not-bot')).toBe(
      'The bridge bot did not add these details.',
    );
  });

  it.each([
    [1, 'And 1 more bridge, not shown.'],
    [7, 'And 7 more bridges, not shown.'],
  ])('counts %i bridges it does not list', async (unlistedCount, text) => {
    const { note } = await build([IRC], true, unlistedCount);

    expect(note('room-bridges-more')).toBe(text);
  });
});
