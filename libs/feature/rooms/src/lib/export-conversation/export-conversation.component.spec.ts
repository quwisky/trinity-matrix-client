import { TrnDialogRef } from '@trinity/components/overlay';
import {
  ConversationExportService,
  type ConversationKey,
  type ExportRange,
  type ExportStep,
  type ExportedMessage,
} from '@trinity/data-access/timeline';
import { HostFileExportService } from '@trinity/runtime/host';
import { render, screen } from '@trinity/testing';
import { Subject, of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { ExportConversationComponent } from './export-conversation.component';

const MESSAGE: ExportedMessage = {
  eventId: '$1',
  sender: '@alice:hs',
  senderName: 'Alice',
  ts: Date.UTC(2026, 11, 23, 12),
  type: 'm.room.message',
  state: 'sent',
  content: { msgtype: 'm.text', body: 'hello' },
  shield: null,
};

async function open(encrypted = true, saved = 'completed') {
  const close = vi.fn();
  const steps = new Subject<ExportStep>();
  const exportRoom = vi.fn(
    (_key: ConversationKey, _range: ExportRange) => steps,
  );
  const save = vi.fn((_request: { bytes: Blob; filename: string }) =>
    of({ kind: saved }),
  );
  const rendered = await render(ExportConversationComponent, {
    inputs: {
      accountId: '@me:hs',
      roomId: '!r:hs',
      roomName: 'Team / plans',
      encrypted,
    },
    providers: [
      { provide: TrnDialogRef, useValue: { close } },
      { provide: ConversationExportService, useValue: { export: exportRoom } },
      { provide: HostFileExportService, useValue: { save } },
    ],
  });
  const click = (testId: string): void => {
    screen.getByTestId(testId).click();
    rendered.fixture.detectChanges();
  };
  const emit = (step: ExportStep): void => {
    steps.next(step);
    rendered.fixture.detectChanges();
  };
  return { ...rendered, close, steps, exportRoom, save, click, emit };
}

function type(input: HTMLElement, value: string): void {
  (input as HTMLInputElement).value = value;
  input.dispatchEvent(new Event('input'));
}

describe('ExportConversationComponent', () => {
  it('says undecryptable messages are exported as such, and warns that the file is not encrypted', async () => {
    await open(true);
    expect(
      screen.getByTestId('export-undecryptable-note').textContent,
    ).toContain('exported marked as undecryptable');
    expect(
      screen.getByTestId('export-plaintext-warning').textContent,
    ).toContain('Anyone who gets the file can read these messages');
  });

  it('gives no plaintext warning for a room that is not encrypted', async () => {
    await open(false);
    expect(screen.queryByTestId('export-plaintext-warning')).toBeNull();
    expect(screen.getByTestId('export-undecryptable-note')).toBeTruthy();
  });

  it('exports everything as text, shows progress and closes once the file is saved', async () => {
    const { click, emit, exportRoom, save, close } = await open();
    click('export-confirm');
    expect(exportRoom).toHaveBeenCalledWith(
      { accountId: '@me:hs', roomId: '!r:hs' },
      { kind: 'all' },
    );
    emit({ kind: 'progress', messages: 1 });
    expect(screen.getByTestId('export-progress')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('1 message read');
    expect(
      (screen.getByTestId('export-confirm') as HTMLButtonElement).disabled,
    ).toBe(true);

    emit({ kind: 'decrypting', pending: 2 });
    expect(screen.getByRole('status').textContent).toContain(
      'Waiting for the keys of 2 messages',
    );

    emit({ kind: 'done', messages: [MESSAGE], truncated: false });
    const request = save.mock.calls[0][0];
    expect(request.filename).toMatch(
      /^trinity-export-Team-plans-\d{4}-\d\d-\d\d\.txt$/,
    );
    expect(await request.bytes.text()).toBe(
      '[2026-12-23T12:00:00Z] @alice:hs (Alice): hello\n',
    );
    expect(close).toHaveBeenCalledWith({ messages: 1, truncated: false });
  });

  it('exports the newest N messages as JSON', async () => {
    const { click, emit, exportRoom, save, fixture } = await open();
    click('export-range-last');
    type(screen.getByTestId('export-count'), '25');
    fixture.detectChanges();
    click('export-format-json');
    click('export-confirm');
    expect(exportRoom.mock.calls[0][1]).toEqual({ kind: 'last', count: 25 });
    emit({ kind: 'done', messages: [MESSAGE], truncated: false });
    const request = save.mock.calls[0][0];
    expect(request.filename).toMatch(/\.json$/);
    expect(JSON.parse(await request.bytes.text())).toMatchObject({
      room_id: '!r:hs',
      encrypted: true,
      messages: [{ event_id: '$1', content: { body: 'hello' } }],
    });
  });

  it('exports the newest N messages as a web page in the app language', async () => {
    const { click, emit, save, fixture } = await open();
    click('export-range-last');
    type(screen.getByTestId('export-count'), '25');
    fixture.detectChanges();
    click('export-format-html');
    click('export-confirm');
    emit({ kind: 'done', messages: [MESSAGE], truncated: false });
    await vi.waitFor(() => expect(save).toHaveBeenCalled());
    const request = save.mock.calls[0][0];
    expect(request.filename).toMatch(/\.html$/);
    expect(request.bytes.type).toBe('text/html;charset=utf-8');
    const html = await request.bytes.text();
    expect(html).toContain('<html lang="en">');
    expect(html).toContain('<h1><bdi>Team / plans</bdi></h1>');
    expect(html).toContain('The newest 25 messages');
    expect(html).toContain('hello');
  });

  it('says a long web page is being written', async () => {
    const { click, emit, save, fixture } = await open();
    click('export-format-html');
    click('export-confirm');
    const messages = Array.from({ length: 501 }, () => MESSAGE);
    emit({ kind: 'done', messages, truncated: false });
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(screen.getByRole('status').textContent).toContain(
        'Writing the file…',
      );
    });
    await vi.waitFor(() => expect(save).toHaveBeenCalled());
  });

  it('writes no web page once the dialog has closed', async () => {
    const { click, emit, save, fixture } = await open();
    click('export-format-html');
    click('export-confirm');
    // Long enough to be written in more than one turn, so there is a pause to close in.
    const messages = Array.from({ length: 501 }, () => MESSAGE);
    emit({ kind: 'done', messages, truncated: false });
    fixture.destroy();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(save).not.toHaveBeenCalled();
  });

  it('exports since the local midnight of a chosen day', async () => {
    const { click, exportRoom, fixture } = await open();
    click('export-range-since');
    type(screen.getByTestId('export-since'), '2026-02-28');
    fixture.detectChanges();
    click('export-confirm');
    expect(exportRoom.mock.calls[0][1]).toEqual({
      kind: 'since',
      ts: new Date(2026, 1, 28).getTime(),
    });
  });

  it('will not start on a count outside what one export holds', async () => {
    const { click, exportRoom, fixture } = await open();
    click('export-range-last');
    for (const count of ['0', '50001', '2.5', '']) {
      type(screen.getByTestId('export-count'), count);
      fixture.detectChanges();
      expect(
        (screen.getByTestId('export-confirm') as HTMLButtonElement).disabled,
      ).toBe(true);
    }
    // Hidden again, the count no longer holds the export back.
    click('export-range-all');
    click('export-confirm');
    expect(exportRoom).toHaveBeenCalledTimes(1);
  });

  it('stops reading when cancelled', async () => {
    const { click, steps, close, fixture } = await open();
    click('export-confirm');
    expect(steps.observed).toBe(true);
    click('export-cancel');
    expect(close).toHaveBeenCalledWith(undefined);
    // The dialog service destroys the component on close.
    fixture.destroy();
    expect(steps.observed).toBe(false);
  });

  it('stays open and says so when the read fails, and can start again', async () => {
    const { click, steps, close, fixture, exportRoom } = await open();
    click('export-confirm');
    steps.error(new Error('offline'));
    fixture.detectChanges();
    expect(screen.getByTestId('export-failed')).toBeTruthy();
    expect(close).not.toHaveBeenCalled();
    expect(
      (screen.getByTestId('export-confirm') as HTMLButtonElement).disabled,
    ).toBe(false);
    expect(exportRoom).toHaveBeenCalledTimes(1);
  });

  it('stays open, with no error, when the save is dismissed', async () => {
    const { click, emit, close } = await open(true, 'cancelled');
    click('export-confirm');
    emit({ kind: 'done', messages: [MESSAGE], truncated: false });
    expect(close).not.toHaveBeenCalled();
    expect(screen.queryByTestId('export-failed')).toBeNull();
  });

  it('stays open and says so when the save fails', async () => {
    const { click, emit, close } = await open(true, 'rejected');
    click('export-confirm');
    emit({ kind: 'done', messages: [MESSAGE], truncated: false });
    expect(close).not.toHaveBeenCalled();
    expect(screen.getByTestId('export-failed')).toBeTruthy();
  });
});
