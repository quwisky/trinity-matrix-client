import { signal } from '@angular/core';
import { TrnToastService } from '@trinity/components/overlay';
import {
  ScheduledMessages,
  type ScheduledMessage,
} from '@trinity/data-access/timeline';
import { fireEvent, render, screen } from '@trinity/testing';
import { MockProvider } from 'ng-mocks';
import { type Observable, Subject, of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ScheduleMessageService } from './schedule-message.service';
import { ScheduledMessagesComponent } from './scheduled-messages.component';

const KEY = { accountId: '@me:hs', roomId: '!r:hs' };
const IN_AN_HOUR = Date.now() + 3_600_000;
const EDITABLE = {
  source: 'first',
  content: {},
  editable: true,
  threadId: null,
  replyTo: null,
};

async function bar(initial: readonly ScheduledMessage[], done = true) {
  const messages = signal(initial);
  const service = {
    scheduledIn: () => messages(),
    refresh: vi.fn(() => of(true)),
    sendNow: vi.fn((): Observable<boolean> => of(done)),
    cancel: vi.fn((): Observable<boolean> => of(done)),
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
  const listGone = vi.fn();
  rendered.fixture.componentInstance.listGone.subscribe(listGone);
  const openList = () => {
    fireEvent.click(screen.getByTestId('scheduled-messages-toggle'));
    rendered.fixture.detectChanges();
  };
  return {
    ...rendered,
    messages,
    service,
    show,
    schedule$,
    openList,
    listGone,
  };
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
        ...EDITABLE,
      },
      {
        delayId: 'b',
        body: 'second',
        sendAt: IN_AN_HOUR + 1,
        unencrypted: true,
        ...EDITABLE,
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

  describe('replies and thread messages', () => {
    const row = (delayId: string, extra: Partial<ScheduledMessage>) => ({
      delayId,
      body: delayId,
      sendAt: IN_AN_HOUR,
      unencrypted: false,
      ...EDITABLE,
      ...extra,
    });
    const MIXED = [
      row('reply', {
        replyTo: { quoted: { sender: 'Dana', snippet: 'lunch?' } },
      }),
      row('orphan', { replyTo: { quoted: null } }),
      row('hidden', {
        replyTo: { quoted: { sender: 'Dana', snippet: null } },
      }),
      row('threaded', { threadId: '$root' }),
      row('elsewhere', { threadId: '$other' }),
    ];
    const rows = () =>
      screen
        .getAllByTestId('scheduled-message')
        .map((item) => item.textContent.replace(/\s+/g, ' '));

    it("says in the room's list what each one answers and which are in a thread", async () => {
      const { openList } = await bar(MIXED);
      openList();
      expect(rows()).toEqual([
        expect.stringContaining('Replying to Dana: lunch?'),
        expect.stringContaining('Replying to a message'),
        expect.stringMatching(/Replying to Dana(?!:)/),
        expect.stringContaining('In a thread'),
        expect.stringContaining('In a thread'),
      ]);
      expect(rows()[0]).not.toContain('In a thread');
    });

    it("lists only a thread's own messages above its composer", async () => {
      const { openList, fixture } = await bar(MIXED);
      fixture.componentRef.setInput('threadId', '$root');
      fixture.detectChanges();
      expect(screen.getByTestId('scheduled-messages').textContent).toContain(
        '1 scheduled message',
      );
      openList();
      expect(rows()).toEqual([expect.stringContaining('threaded')]);
      expect(rows()[0]).not.toContain('In a thread');
    });
  });

  it('sends one now and cancels one', async () => {
    const { service, openList, fixture } = await bar([
      {
        delayId: 'a',
        body: 'first',
        sendAt: IN_AN_HOUR,
        unencrypted: false,
        ...EDITABLE,
      },
    ]);
    openList();

    fireEvent.click(screen.getByTestId('scheduled-message-send-now'));
    expect(service.sendNow).toHaveBeenCalledWith(KEY, 'a');
    fixture.detectChanges();
    fireEvent.click(screen.getByTestId('scheduled-message-cancel'));
    expect(service.cancel).toHaveBeenCalledWith(KEY, 'a');
  });

  describe('keyboard focus after a message leaves the list', () => {
    const row = (delayId: string) => ({
      delayId,
      body: delayId,
      sendAt: IN_AN_HOUR,
      unencrypted: false,
      ...EDITABLE,
    });

    it('goes to the list toggle while messages remain', async () => {
      const { service, messages, openList, listGone, fixture } = await bar([
        row('a'),
        row('b'),
      ]);
      service.cancel.mockImplementation(() => {
        messages.set([row('b')]);
        return of(true);
      });
      openList();
      const cancel = screen.getAllByTestId('scheduled-message-cancel')[0]!;
      cancel.focus();
      fireEvent.click(cancel);
      await fixture.whenStable();

      expect(document.activeElement).toBe(
        screen.getByTestId('scheduled-messages-toggle'),
      );
      expect(listGone).not.toHaveBeenCalled();
    });

    it('is handed to the composer when the last one goes', async () => {
      const { service, messages, openList, listGone, fixture } = await bar([
        row('a'),
      ]);
      service.sendNow.mockImplementation(() => {
        messages.set([]);
        return of(true);
      });
      openList();
      const sendNow = screen.getByTestId('scheduled-message-send-now');
      sendNow.focus();
      fireEvent.click(sendNow);
      await fixture.whenStable();

      expect(listGone).toHaveBeenCalledTimes(1);
    });

    it('stays where the person moved it meanwhile', async () => {
      const { service, messages, openList, listGone, fixture } = await bar([
        row('a'),
      ]);
      const answer = new Subject<boolean>();
      service.cancel.mockReturnValue(answer);
      openList();
      const cancel = screen.getByTestId('scheduled-message-cancel');
      cancel.focus();
      fireEvent.click(cancel);
      const elsewhere = document.body.appendChild(
        document.createElement('button'),
      );
      elsewhere.focus();
      messages.set([]);
      answer.next(true);
      await fixture.whenStable();

      expect(document.activeElement).toBe(elsewhere);
      expect(listGone).not.toHaveBeenCalled();
      elsewhere.remove();
    });
  });

  it('says so when the homeserver refuses', async () => {
    const { show, openList } = await bar(
      [
        {
          delayId: 'a',
          body: 'first',
          sendAt: IN_AN_HOUR,
          unencrypted: false,
          ...EDITABLE,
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
        ...EDITABLE,
      },
    ]);
    fixture.detectChanges();
    service.refresh.mockClear();

    vi.advanceTimersByTime(5000);
    expect(service.refresh).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1000);
    expect(service.refresh).toHaveBeenCalledWith(KEY);
  });

  describe('while a due message is still in the list', () => {
    /** The homeserver's clock is behind, or it sends late: each read brings the same message. */
    async function overdue() {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      const message = (delayId: string, sendAt: number) => ({
        delayId,
        body: delayId,
        sendAt,
        unencrypted: false,
        ...EDITABLE,
      });
      const late = message('late', Date.now() - 1000);
      const { service, messages, fixture } = await bar([late]);
      service.refresh.mockImplementation(() => {
        messages.update((held) => [...held]);
        return of(true);
      });
      service.refresh.mockClear();
      const pass = (seconds: number) => {
        for (let i = 0; i < seconds; i++) {
          vi.advanceTimersByTime(1000);
          fixture.detectChanges();
        }
        const reads = service.refresh.mock.calls.length;
        service.refresh.mockClear();
        return reads;
      };
      return { messages, message, pass };
    }

    it('reads the list ever less often, but at least twice a minute', async () => {
      const { pass } = await overdue();
      expect(pass(3)).toBe(2);
      expect(pass(57)).toBeLessThan(5);
      expect(pass(600)).toBe(20);
    });

    it('is quick again for the next message', async () => {
      const { messages, message, pass } = await overdue();
      pass(600);
      messages.set([message('next', Date.now() + 5000)]);
      expect(pass(5)).toBe(0);
      expect(pass(1)).toBe(1);
      expect(pass(1)).toBe(1);
    });
  });

  it('opens the schedule dialog on the message to edit it, then gives the list toggle focus', async () => {
    const message = {
      delayId: 'a',
      body: 'waves',
      source: '/me waves',
      content: {},
      editable: true,
      sendAt: IN_AN_HOUR,
      unencrypted: false,
      threadId: null,
      replyTo: null,
    };
    const { schedule$, openList, service } = await bar([message]);
    openList();
    fireEvent.click(screen.getByTestId('scheduled-message-edit'));
    expect(schedule$).toHaveBeenCalledWith(
      KEY,
      '/me waves',
      [],
      86_400_000,
      message,
    );
    expect(service.refresh).toHaveBeenCalledTimes(2);
    // The edited message is a new row: the button that opened the dialog is gone.
    expect(document.activeElement).toBe(
      screen.getByTestId('scheduled-messages-toggle'),
    );
  });

  it('reads the list again when the edit dialog is dismissed', async () => {
    const { schedule$, openList, service } = await bar([
      {
        delayId: 'a',
        body: 'first',
        sendAt: IN_AN_HOUR,
        unencrypted: false,
        ...EDITABLE,
      },
    ]);
    schedule$.mockReturnValue(of(false));
    openList();
    service.refresh.mockClear();
    fireEvent.click(screen.getByTestId('scheduled-message-edit'));
    expect(service.refresh).toHaveBeenCalledWith(KEY);
  });

  it('offers no edit of a message an edit would not keep whole', async () => {
    const { openList } = await bar([
      {
        delayId: 'a',
        body: 'cat.png',
        ...EDITABLE,
        editable: false,
        sendAt: IN_AN_HOUR,
        unencrypted: false,
      },
    ]);
    openList();
    expect(screen.queryByTestId('scheduled-message-edit')).toBeNull();
    expect(screen.getByTestId('scheduled-message-cancel')).toBeTruthy();
  });

  it('reads the list again when the page is shown again', async () => {
    const { service } = await bar([]);
    service.refresh.mockClear();
    document.dispatchEvent(new Event('visibilitychange'));
    expect(service.refresh).toHaveBeenCalledWith(KEY);
  });

  it('drops the retries of a failed read when a newer read starts', async () => {
    vi.useFakeTimers({
      toFake: [
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
        'Date',
      ],
    });
    const { service } = await bar([]);
    service.refresh.mockClear();
    service.refresh.mockReturnValue(of(false));
    window.dispatchEvent(new Event('focus'));
    service.refresh.mockReturnValue(of(true));
    window.dispatchEvent(new Event('focus'));
    expect(service.refresh).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(600_000);
    expect(service.refresh).toHaveBeenCalledTimes(2);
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
        ...EDITABLE,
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
