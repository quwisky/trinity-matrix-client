import { TrnDialogRef, TrnToastService } from '@trinity/components/overlay';
import {
  ScheduledMessages,
  type ScheduledMessage,
} from '@trinity/data-access/timeline';
import { render, screen } from '@trinity/testing';
import { MockProvider } from 'ng-mocks';
import { Subject, of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ScheduleMessageComponent,
  localDateTimeOf,
  presetTimes,
} from './schedule-message.component';

const KEY = { accountId: '@me:hs', roomId: '!r:hs' };
const HOUR = 3_600_000;

async function open({
  maxDelayMs = 24 * HOUR,
  encrypted = false,
  outcome = { kind: 'scheduled' } as
    | { kind: 'scheduled'; old?: 'gone' | 'kept' }
    | { kind: 'rejected'; reason: 'too-far' | 'failed' | 'due' | 'target' },
  editing = null as ScheduledMessage | null,
  text = 'later',
  mentions = [] as { userId: string; display: string }[],
  context = {} as { threadId?: string; replyTo?: string },
} = {}) {
  const close = vi.fn();
  const schedule = vi.fn(() => of(outcome));
  const replace = vi.fn(() => of(outcome));
  const toast = vi.fn();
  const rendered = await render(ScheduleMessageComponent, {
    inputs: {
      conversation: KEY,
      text,
      mentions,
      maxDelayMs,
      editing,
      context,
    },
    providers: [
      { provide: TrnDialogRef, useValue: { close } },
      MockProvider(TrnToastService, { show: toast }),
      MockProvider(ScheduledMessages, {
        schedule,
        replace,
        isEncrypted: () => encrypted,
      }),
    ],
  });
  const input = screen.getByTestId<HTMLInputElement>('schedule-message-at');
  const confirm = screen.getByTestId<HTMLButtonElement>(
    'schedule-message-confirm',
  );
  const type = (value: string) => {
    input.value = value;
    input.dispatchEvent(new Event('input'));
    rendered.fixture.detectChanges();
  };
  const error = () =>
    screen.getByTestId('schedule-message-error').textContent.trim();
  return {
    ...rendered,
    close,
    schedule,
    replace,
    toast,
    input,
    confirm,
    type,
    error,
  };
}

describe('ScheduleMessageComponent', () => {
  afterEach(() => vi.useRealTimers());

  it('refuses a time that passed while the dialog was open', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { confirm, type, error, schedule, close, fixture } = await open();
    type(localDateTimeOf(Date.now() + 2 * 60_000));
    expect(confirm.disabled).toBe(false);

    vi.setSystemTime(Date.now() + 5 * 60_000);
    confirm.click();
    fixture.detectChanges();

    expect(schedule).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    expect(error()).toBe('Choose a time in the future.');
  });

  it('opens an hour ahead and schedules the chosen local time', async () => {
    const { input, confirm, type, schedule, close } = await open();
    expect(new Date(input.value).getTime()).toBeGreaterThan(Date.now());

    const at = localDateTimeOf(Date.now() + 2 * HOUR);
    type(at);
    confirm.click();

    expect(schedule).toHaveBeenCalledWith(
      KEY,
      'later',
      [],
      new Date(at).getTime(),
      {},
    );
    expect(close).toHaveBeenCalledWith(true);
  });

  it('schedules into the thread and as the reply it was opened for', async () => {
    const context = { threadId: '$root', replyTo: '$dana' };
    const { confirm, schedule } = await open({ context });
    confirm.click();
    expect(schedule).toHaveBeenCalledWith(
      KEY,
      'later',
      [],
      expect.any(Number),
      context,
    );
  });

  it('refuses a time that has passed', async () => {
    const { confirm, type, error } = await open();
    type(localDateTimeOf(Date.now() - HOUR));
    expect(confirm.disabled).toBe(true);
    expect(error()).toBe('Choose a time in the future.');
  });

  it("refuses a time beyond the homeserver's maximum delay", async () => {
    const { confirm, type, error, schedule } = await open({ maxDelayMs: HOUR });
    type(localDateTimeOf(Date.now() + 3 * HOUR));
    expect(confirm.disabled).toBe(true);
    expect(error()).toBe(
      'Your homeserver does not hold messages that long. Choose an earlier time.',
    );
    confirm.click();
    expect(schedule).not.toHaveBeenCalled();
  });

  it('stays open and says why when the homeserver refuses', async () => {
    const { confirm, close, error, fixture } = await open({
      outcome: { kind: 'rejected', reason: 'failed' },
    });
    confirm.click();
    fixture.detectChanges();
    expect(close).not.toHaveBeenCalled();
    expect(error()).toBe('The message could not be scheduled. Try again.');
  });

  it('warns in an encrypted room that later members cannot read it', async () => {
    await open({ encrypted: true });
    expect(screen.getByTestId('schedule-message-note').textContent).toContain(
      'people who join and devices added before it is sent cannot read it',
    );
  });

  it('works a suggested time out when it is chosen, not when the dialog opened', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { input, fixture } = await open();
    vi.setSystemTime(Date.now() + 30 * 60_000);
    screen.getByTestId('schedule-message-preset-inAnHour').click();
    fixture.detectChanges();
    expect(input.value).toBe(localDateTimeOf(Date.now() + HOUR));
  });

  it('offers times a click away', async () => {
    const { input, fixture } = await open({ maxDelayMs: 8 * 24 * HOUR });
    const monday = screen.queryByTestId(
      'schedule-message-preset-mondayMorning',
    );
    // On a Sunday, Monday morning is tomorrow morning.
    expect(monday === null).toBe(new Date().getDay() === 0);
    screen.getByTestId('schedule-message-preset-tomorrowMorning').click();
    fixture.detectChanges();
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    expect(input.value).toBe(localDateTimeOf(tomorrow.setHours(9, 0, 0, 0)));
  });

  it('leaves out the times the homeserver will not hold', async () => {
    await open({ maxDelayMs: 2 * HOUR });
    expect(
      screen
        .getAllByTestId(/^schedule-message-preset-/)
        .map((preset) => preset.textContent.trim()),
    ).toEqual(['In an hour']);
  });

  it('names the mornings of tomorrow and of the next Monday', () => {
    const friday = new Date(2026, 11, 25, 15, 30).getTime();
    expect(presetTimes(friday)).toEqual([
      { preset: 'inAnHour', at: new Date(2026, 11, 25, 16, 30).getTime() },
      { preset: 'tomorrowMorning', at: new Date(2026, 11, 26, 9).getTime() },
      { preset: 'mondayMorning', at: new Date(2026, 11, 28, 9).getTime() },
    ]);
    const sunday = new Date(2026, 11, 27, 15, 30).getTime();
    expect(presetTimes(sunday).map(({ preset }) => preset)).toEqual([
      'inAnHour',
      'tomorrowMorning',
    ]);
    const monday = new Date(2026, 11, 28, 8).getTime();
    expect(presetTimes(monday)[2]?.at).toBe(new Date(2027, 0, 4, 9).getTime());
  });

  describe('editing a scheduled message', () => {
    const editing: ScheduledMessage = {
      delayId: 'old',
      body: 'the butler did it',
      source: '/spoiler the butler did it',
      content: { msgtype: 'm.text', body: 'the butler did it' },
      editable: true,
      // Not on a full minute, which is all the time field holds.
      sendAt: Math.floor((Date.now() + 3 * HOUR) / 60_000) * 60_000 + 12_345,
      unencrypted: false,
      threadId: null,
      replyTo: null,
    };
    const openEdit = async (
      options: Parameters<typeof open>[0] = {},
      message = editing,
    ) => {
      const opened = await open({
        editing: message,
        text: message.source ?? message.body,
        ...options,
      });
      const text = screen.getByTestId<HTMLTextAreaElement>(
        'schedule-message-text',
      );
      const retype = (value: string) => {
        text.value = value;
        text.dispatchEvent(new Event('input'));
        opened.fixture.detectChanges();
      };
      return { ...opened, text, retype };
    };

    it('opens on its text and time, and a changed text keeps its exact time', async () => {
      const { input, text, retype, confirm, replace, schedule, close } =
        await openEdit();
      expect(text.value).toBe('/spoiler the butler did it');
      expect(text.hasAttribute('data-autofocus')).toBe(true);
      expect(input.hasAttribute('data-autofocus')).toBe(false);
      expect(input.value).toBe(localDateTimeOf(editing.sendAt));
      expect(confirm.textContent.trim()).toBe('Save');

      retype('/spoiler the gardener did it');
      confirm.click();

      expect(replace).toHaveBeenCalledWith(
        KEY,
        editing,
        '/spoiler the gardener did it',
        editing.sendAt,
      );
      expect(schedule).not.toHaveBeenCalled();
      expect(close).toHaveBeenCalledWith(true);
    });

    it('moves the time only when the time is changed', async () => {
      const { type, confirm, replace } = await openEdit();
      const at = localDateTimeOf(Date.now() + 5 * HOUR);
      type(at);
      confirm.click();
      expect(replace).toHaveBeenCalledWith(
        KEY,
        editing,
        '/spoiler the butler did it',
        new Date(at).getTime(),
      );
    });

    it('opens a message due within the minute without calling its time past', async () => {
      const soon = { ...editing, sendAt: Date.now() + 20_000 };
      const { confirm, error } = await openEdit({}, soon);
      expect(error()).toBe('');
      expect(confirm.disabled).toBe(false);
    });

    it('lets only the time change when no composer text builds the message again', async () => {
      const { text, input, confirm, replace } = await openEdit(
        {},
        { ...editing, source: null },
      );
      expect(text.readOnly).toBe(true);
      expect(text.value).toBe('the butler did it');
      expect(input.hasAttribute('data-autofocus')).toBe(true);
      expect(
        screen.getByTestId('schedule-message-text-locked').textContent,
      ).toContain('Only the time can be changed');
      confirm.click();
      expect(replace).toHaveBeenCalled();
    });

    it('locks the text of a reply whose target changed meanwhile, so the time can still be saved', async () => {
      const reply = {
        ...editing,
        source: 'yes',
        body: 'yes',
        replyTo: { quoted: null },
      };
      const { text, retype, confirm, close, replace, error, fixture } =
        await openEdit(
          { outcome: { kind: 'rejected', reason: 'target' } },
          reply,
        );
      retype('no');
      confirm.click();
      fixture.detectChanges();

      expect(close).not.toHaveBeenCalled();
      expect(error()).toBe('');
      expect(text.value).toBe('yes');
      expect(text.readOnly).toBe(true);
      expect(
        screen.getByTestId('schedule-message-text-locked').textContent,
      ).toContain('the message you answered has changed');
      confirm.click();
      expect(replace).toHaveBeenLastCalledWith(KEY, reply, 'yes', reply.sendAt);
    });

    it('keeps the changed text in front of the person when the homeserver refuses', async () => {
      const { text, retype, confirm, close, error, fixture } = await openEdit({
        outcome: { kind: 'rejected', reason: 'failed' },
      });
      retype('rewritten');
      confirm.click();
      fixture.detectChanges();

      expect(close).not.toHaveBeenCalled();
      expect(text.value).toBe('rewritten');
      expect(error()).toBe('The message could not be scheduled. Try again.');
      expect(confirm.disabled).toBe(false);
    });

    it('says so when the message is about to be sent', async () => {
      const { confirm, close, error, fixture } = await openEdit({
        outcome: { kind: 'rejected', reason: 'due' },
      });
      confirm.click();
      fixture.detectChanges();
      expect(close).not.toHaveBeenCalled();
      expect(error()).toBe(
        'This message is about to be sent and can no longer be changed.',
      );
    });

    it.each([
      ['gone', 'warning', 'The earlier version was already sent or cancelled.'],
      ['kept', 'danger', 'so both may be scheduled. Cancel one in the list.'],
    ] as const)(
      'closes on the scheduled change and says the old one is %s',
      async (old, variant, said) => {
        const { confirm, close, toast } = await openEdit({
          outcome: { kind: 'scheduled', old },
        });
        confirm.click();
        // Kept until closed: it is all that says a second message may go out.
        expect(toast).toHaveBeenCalledWith(expect.stringContaining(said), {
          variant,
          duration: 0,
        });
        expect(close).toHaveBeenCalledWith(true);
      },
    );

    it('stays open while a save is under way, so its outcome is shown', async () => {
      const saving = new Subject<{ kind: 'scheduled'; old: 'kept' }>();
      const { confirm, close, toast, replace, fixture } = await openEdit();
      replace.mockReturnValue(saving);
      confirm.click();
      fixture.componentInstance.cancel();
      expect(close).not.toHaveBeenCalled();
      expect(fixture.componentInstance.sending()).toBe(true);

      saving.next({ kind: 'scheduled', old: 'kept' });
      expect(toast).toHaveBeenCalled();
      expect(close).toHaveBeenCalledWith(true);
    });

    it('refuses an emptied message', async () => {
      const { retype, confirm, error, replace } = await openEdit();
      retype('  ');
      expect(confirm.disabled).toBe(true);
      expect(error()).toBe('Write a message.');
      confirm.click();
      expect(replace).not.toHaveBeenCalled();
    });

    it.each(['/myroomnick Jo', '/myroomavatar', ' /MyRoomNick '])(
      'refuses %j, a command that acts on the room instead of sending',
      async (command) => {
        const { retype, confirm, error, replace } = await openEdit();
        retype(command);
        expect(confirm.disabled).toBe(true);
        expect(error()).toBe("This command can't be scheduled.");
        confirm.click();
        expect(replace).not.toHaveBeenCalled();
      },
    );

    it.each(['/me waves', '/spoiler the cook did it', '//myroomnick Jo'])(
      'saves %j, which sends a message',
      async (text) => {
        const { retype, confirm, error, replace } = await openEdit();
        retype(text);
        expect(error()).toBe('');
        confirm.click();
        expect(replace).toHaveBeenCalledWith(
          KEY,
          editing,
          text,
          editing.sendAt,
        );
      },
    );

    it('still moves the time of a locked message whose body reads as such a command', async () => {
      const { confirm, replace } = await openEdit(
        {},
        { ...editing, source: null, body: '/myroomnick Jo' },
      );
      confirm.click();
      expect(replace).toHaveBeenCalled();
    });
  });
});
