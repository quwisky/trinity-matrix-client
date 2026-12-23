import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatrixError, type MatrixEvent } from 'matrix-js-sdk';
import { firstValueFrom } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { ImagePackEditorService } from '@trinity/data-access/media';
import { ScheduledMessages } from './scheduled-messages.service';

const KEY = { accountId: '@alice:example.org', roomId: '!r:hs' } as const;
const NOW = Date.UTC(2026, 0, 1, 12);

function delayed(overrides: Record<string, unknown> = {}) {
  return {
    delay_id: 'd1',
    room_id: KEY.roomId,
    type: 'm.room.message',
    content: { msgtype: 'm.text', body: 'later' },
    running_since: NOW,
    delay: 60_000,
    ...overrides,
  };
}

function setup({
  supported = true,
  capabilities = {
    'org.matrix.msc4140.delayed_events': { max_delay_ms: 86_400_000 },
  } as Record<string, unknown>,
  room = true,
  listed = { delayed_events: [delayed()] } as Record<string, unknown>,
  /** Stands in for the crypto backend: what an encrypted event turns out to be. */
  decrypted = null as { type: string; body: string } | null,
} = {}) {
  const client = {
    getSafeUserId: () => KEY.accountId,
    getRoom: () => (room ? {} : null),
    doesServerSupportUnstableFeature: vi.fn(() => Promise.resolve(supported)),
    getCapabilities: () => Promise.resolve(capabilities),
    decryptEventIfNeeded: (event: MatrixEvent) => {
      vi.spyOn(event, 'isDecryptionFailure').mockReturnValue(!decrypted);
      vi.spyOn(event, 'getType').mockReturnValue(
        decrypted?.type ?? 'm.room.message',
      );
      vi.spyOn(event, 'getContent').mockReturnValue({
        body: decrypted?.body ?? 'unreadable',
      });
      return Promise.resolve();
    },
    _unstable_getDelayedEvents: vi.fn(() => Promise.resolve(listed)),
    _unstable_sendDelayedEvent: vi.fn(() =>
      Promise.resolve({ delay_id: 'd1' }),
    ),
    _unstable_sendScheduledDelayedEvent: vi.fn(() => Promise.resolve({})),
    _unstable_cancelScheduledDelayedEvent: vi.fn(() => Promise.resolve({})),
  };
  TestBed.configureTestingModule({
    providers: [
      {
        provide: MatrixClientService,
        useValue: {
          clientFor: (id: string) => (id === KEY.accountId ? client : null),
        },
      },
      {
        provide: ImagePackEditorService,
        useValue: { emoticons: signal(new Map()) },
      },
    ],
  });
  return { client, service: TestBed.inject(ScheduledMessages) };
}

describe('ScheduledMessages', () => {
  afterEach(() => vi.useRealTimers());

  it("reports the homeserver's maximum delay", async () => {
    const { service } = setup();
    expect(await firstValueFrom(service.maxDelayMs(KEY.accountId))).toBe(
      86_400_000,
    );
  });

  it('reports no delay when the homeserver has no delayed events', async () => {
    const { service } = setup({ supported: false });
    expect(await firstValueFrom(service.maxDelayMs(KEY.accountId))).toBe(0);
  });

  it('reports an unknown maximum as unlimited', async () => {
    const { service } = setup({ capabilities: {} });
    expect(await firstValueFrom(service.maxDelayMs(KEY.accountId))).toBe(
      Number.POSITIVE_INFINITY,
    );
  });

  it('schedules the message as a normal send would build it', async () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    const { service, client } = setup();
    const outcome = await firstValueFrom(
      service.schedule(KEY, '**later**', [], NOW + 60_000),
    );
    expect(outcome).toEqual({ kind: 'scheduled' });
    expect(client._unstable_sendDelayedEvent).toHaveBeenCalledWith(
      KEY.roomId,
      60_000,
      null,
      'm.room.message',
      expect.objectContaining({
        msgtype: 'm.text',
        body: '**later**',
        formatted_body: expect.stringContaining('<strong>later</strong>'),
      }),
    );
    expect(service.scheduledIn(KEY)).toEqual([
      { delayId: 'd1', body: 'later', sendAt: NOW + 60_000 },
    ]);
  });

  it('refuses a room the client does not know, which it could not encrypt for', async () => {
    const { service, client } = setup({ room: false });
    expect(
      await firstValueFrom(service.schedule(KEY, 'later', [], NOW + 1)),
    ).toEqual({ kind: 'rejected', reason: 'failed' });
    expect(client._unstable_sendDelayedEvent).not.toHaveBeenCalled();
  });

  it('says so when the homeserver finds the time too far away', async () => {
    const { service, client } = setup();
    client._unstable_sendDelayedEvent.mockRejectedValue(
      new MatrixError({ errcode: 'ORG.MATRIX.MSC4140_DELAY_TOO_LARGE' }, 400),
    );
    expect(
      await firstValueFrom(service.schedule(KEY, 'later', [], NOW + 1)),
    ).toEqual({ kind: 'rejected', reason: 'too-far' });
  });

  it('lists only the text messages of the room, soonest first', async () => {
    const { service } = setup({
      listed: {
        scheduled: [
          delayed({ delay_id: 'late', delay: 120_000 }),
          delayed({ delay_id: 'soon' }),
          delayed({ delay_id: 'elsewhere', room_id: '!other:hs' }),
          delayed({ delay_id: 'state', state_key: '' }),
          delayed({ delay_id: 'call', type: 'org.matrix.msc4143.rtc.member' }),
        ],
      },
    });
    await firstValueFrom(service.refresh(KEY));
    expect(service.scheduledIn(KEY).map((message) => message.delayId)).toEqual([
      'soon',
      'late',
    ]);
  });

  it('reads an encrypted scheduled message', async () => {
    const { service } = setup({
      listed: { delayed_events: [delayed({ type: 'm.room.encrypted' })] },
      decrypted: { type: 'm.room.message', body: 'secret' },
    });
    await firstValueFrom(service.refresh(KEY));
    expect(service.scheduledIn(KEY)).toEqual([
      { delayId: 'd1', body: 'secret', sendAt: NOW + 60_000 },
    ]);
  });

  it('leaves out an encrypted delayed event it cannot read or that is no message', async () => {
    const unreadable = setup({
      listed: { delayed_events: [delayed({ type: 'm.room.encrypted' })] },
    });
    await firstValueFrom(unreadable.service.refresh(KEY));
    expect(unreadable.service.scheduledIn(KEY)).toEqual([]);

    TestBed.resetTestingModule();
    const call = setup({
      listed: { delayed_events: [delayed({ type: 'm.room.encrypted' })] },
      decrypted: { type: 'org.matrix.msc4143.rtc.member', body: 'x' },
    });
    await firstValueFrom(call.service.refresh(KEY));
    expect(call.service.scheduledIn(KEY)).toEqual([]);
  });

  it('sends now and cancels by delay id, then reads the list again', async () => {
    const { service, client } = setup();
    expect(await firstValueFrom(service.sendNow(KEY, 'd1'))).toBe(true);
    expect(client._unstable_sendScheduledDelayedEvent).toHaveBeenCalledWith(
      'd1',
    );
    expect(await firstValueFrom(service.cancel(KEY, 'd1'))).toBe(true);
    expect(client._unstable_cancelScheduledDelayedEvent).toHaveBeenCalledWith(
      'd1',
    );
    expect(client._unstable_getDelayedEvents).toHaveBeenCalledTimes(2);
  });

  it('reports a refused cancel', async () => {
    const { service, client } = setup();
    client._unstable_cancelScheduledDelayedEvent.mockRejectedValue(
      new Error('gone'),
    );
    expect(await firstValueFrom(service.cancel(KEY, 'd1'))).toBe(false);
  });
});
