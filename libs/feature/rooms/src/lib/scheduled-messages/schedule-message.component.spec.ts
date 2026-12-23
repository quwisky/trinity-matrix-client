import { TrnDialogRef } from '@trinity/components/overlay';
import { ScheduledMessages } from '@trinity/data-access/timeline';
import { render, screen } from '@trinity/testing';
import { MockProvider } from 'ng-mocks';
import { of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ScheduleMessageComponent,
  localDateTimeOf,
} from './schedule-message.component';

const KEY = { accountId: '@me:hs', roomId: '!r:hs' };
const HOUR = 3_600_000;

async function open({
  maxDelayMs = 24 * HOUR,
  encrypted = false,
  outcome = { kind: 'scheduled' } as
    { kind: 'scheduled' } | { kind: 'rejected'; reason: 'too-far' | 'failed' },
} = {}) {
  const close = vi.fn();
  const schedule = vi.fn(() => of(outcome));
  const rendered = await render(ScheduleMessageComponent, {
    inputs: { conversation: KEY, text: 'later', mentions: [], maxDelayMs },
    providers: [
      { provide: TrnDialogRef, useValue: { close } },
      MockProvider(ScheduledMessages, {
        schedule,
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
  return { ...rendered, close, schedule, input, confirm, type, error };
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
    );
    expect(close).toHaveBeenCalledWith(true);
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
});
