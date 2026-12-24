import { signal } from '@angular/core';
import { TrnToastService } from '@trinity/components/overlay';
import {
  ScheduledMessages,
  type ScheduledMessage,
} from '@trinity/data-access/timeline';
import { fireEvent, render, screen } from '@trinity/testing';
import { MockProvider } from 'ng-mocks';
import { of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ScheduleMessageService } from './schedule-message.service';
import { ScheduledMessagesComponent } from './scheduled-messages.component';

const KEY = { accountId: '@me:hs', roomId: '!r:hs' };
const IN_AN_HOUR = Date.now() + 3_600_000;

async function bar(initial: readonly ScheduledMessage[], done = true) {
  const messages = signal(initial);
  const service = {
    scheduledIn: () => messages(),
    refresh: vi.fn(() => of(true)),
    sendNow: vi.fn(() => of(done)),
    cancel: vi.fn(() => of(done)),
    maxDelayMs: vi.fn(() => of(86_400_000)),
  };
  const show = vi.fn();
  const schedule$ = vi.fn(() => of(true));
  const rendered = await render(ScheduledMessagesComponent, {
    inputs: KEY,
    providers: [
      MockProvider(ScheduledMessages, service),
      MockProvider(TrnToastService, { show }),
      MockProvider(ScheduleMessageService, { schedule$ }),
    ],
  });
  const openList = () => {
    fireEvent.click(screen.getByTestId('scheduled-messages-toggle'));
    rendered.fixture.detectChanges();
  };
  return { ...rendered, messages, service, show, schedule$, openList };
}

describe('scheduled messages bar', () => {
  afterEach(() => vi.useRealTimers());

  it('reads the room and shows nothing when nothing is scheduled', async () => {
    const { service } = await bar([]);
    expect(service.refresh).toHaveBeenCalledWith(KEY);
    expect(screen.queryByTestId('scheduled-messages')).toBeNull();
  });

  it('counts the scheduled messages and lists them on request', async () => {
    const { openList } = await bar([
      {
        delayId: 'a',
        body: 'first',
        sendAt: IN_AN_HOUR,
        unencrypted: false,
        source: 'first',
        mentions: [],
      },
      {
        delayId: 'b',
        body: 'second',
        sendAt: IN_AN_HOUR + 1,
        unencrypted: true,
        source: 'second',
        mentions: [],
      },
    ]);
    expect(screen.getByTestId('scheduled-messages').textContent).toContain(
      '2 scheduled messages',
    );
    expect(screen.queryByTestId('scheduled-messages-list')).toBeNull();

    openList();
    expect(
      screen.getAllByTestId('scheduled-message').map((row) => row.textContent),
    ).toEqual([
      expect.stringContaining('first'),
      expect.stringContaining('second'),
    ]);
    // Only the one scheduled before the room was encrypted carries the warning.
    const warnings = screen.getAllByTestId('scheduled-message-unencrypted');
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.textContent).toContain('Will be sent unencrypted');
    expect(
      screen.getAllByTestId('scheduled-message')[1]?.contains(warnings[0]!),
    ).toBe(true);
  });

  it('sends one now and cancels one', async () => {
    const { service, openList, fixture } = await bar([
      {
        delayId: 'a',
        body: 'first',
        sendAt: IN_AN_HOUR,
        unencrypted: false,
        source: 'first',
        mentions: [],
      },
    ]);
    openList();

    fireEvent.click(screen.getByTestId('scheduled-message-send-now'));
    expect(service.sendNow).toHaveBeenCalledWith(KEY, 'a');
    fixture.detectChanges();
    fireEvent.click(screen.getByTestId('scheduled-message-cancel'));
    expect(service.cancel).toHaveBeenCalledWith(KEY, 'a');
  });

  it('says so when the homeserver refuses', async () => {
    const { show, openList } = await bar(
      [
        {
          delayId: 'a',
          body: 'first',
          sendAt: IN_AN_HOUR,
          unencrypted: false,
          source: 'first',
          mentions: [],
        },
      ],
      false,
    );
    openList();
    fireEvent.click(screen.getByTestId('scheduled-message-cancel'));
    expect(show).toHaveBeenCalledWith(
      'That did not work. The message may already have been sent or cancelled.',
      { variant: 'danger' },
    );
  });

  it('reads the list again when the next message is due', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const { service, fixture } = await bar([
      {
        delayId: 'a',
        body: 'first',
        sendAt: Date.now() + 5000,
        unencrypted: false,
        source: 'first',
        mentions: [],
      },
    ]);
    fixture.detectChanges();
    service.refresh.mockClear();

    vi.advanceTimersByTime(5000);
    expect(service.refresh).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1000);
    expect(service.refresh).toHaveBeenCalledWith(KEY);
  });

  it('opens the schedule dialog on the message to edit it', async () => {
    const message = {
      delayId: 'a',
      body: 'waves',
      source: '/me waves',
      mentions: [{ userId: '@bob:hs', display: '@Bob' }],
      sendAt: IN_AN_HOUR,
      unencrypted: false,
    };
    const { schedule$, openList } = await bar([message]);
    openList();
    fireEvent.click(screen.getByTestId('scheduled-message-edit'));
    expect(schedule$).toHaveBeenCalledWith(
      KEY,
      '/me waves',
      message.mentions,
      86_400_000,
      message,
    );
  });

  it('reads the list again when the window gets focus back', async () => {
    const { service } = await bar([]);
    service.refresh.mockClear();
    window.dispatchEvent(new Event('focus'));
    expect(service.refresh).toHaveBeenCalledWith(KEY);
  });

  it('reads the list again a few times after a failed read, ever later', async () => {
    // RxJS `timer` waits on setInterval.
    vi.useFakeTimers({
      toFake: [
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
        'Date',
      ],
    });
    const { service, fixture } = await bar([
      {
        delayId: 'a',
        body: 'first',
        sendAt: Date.now() + 5000,
        unencrypted: false,
        source: 'first',
        mentions: [],
      },
    ]);
    fixture.detectChanges();
    service.refresh.mockClear();
    service.refresh.mockReturnValue(of(false));

    vi.advanceTimersByTime(6000);
    expect(service.refresh).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(5000);
    expect(service.refresh).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(10_000);
    expect(service.refresh).toHaveBeenCalledTimes(3);
    vi.advanceTimersByTime(20_000);
    expect(service.refresh).toHaveBeenCalledTimes(4);
    vi.advanceTimersByTime(600_000);
    expect(service.refresh).toHaveBeenCalledTimes(4);
  });
});
