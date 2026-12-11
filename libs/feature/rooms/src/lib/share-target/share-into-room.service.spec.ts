import { TestBed } from '@angular/core/testing';
import { WorkspaceNavigationService } from '@trinity/application/workspace';
import { TrnToastService } from '@trinity/components/overlay';
import { MediaPipeline } from '@trinity/data-access/media';
import { ConversationRuntime } from '@trinity/data-access/timeline';
import type { InboundShare } from '@trinity/platform-native';
import { firstValueFrom, of, throwError, type Observable } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { QuickSwitcherService } from '../quick-switcher/quick-switcher.service';
import { ShareIntoRoomService } from './share-into-room.service';
import { SharedFilesInbox } from './shared-files-inbox';

const ROOM = { kind: 'conversation', accountId: '@me:hs', roomId: '!r:hs' };
const MB = 1_048_576;

function share(over: Partial<InboundShare> = {}): InboundShare {
  return {
    text: '',
    fileCount: 0,
    load: vi.fn(async () => ({ files: [], oversized: 0, unreadable: 0 })),
    discard: vi.fn(),
    ...over,
  };
}

function setup(
  options: {
    picked?: unknown;
    limit?: Observable<number | null>;
    navigated?: { kind: string };
  } = {},
) {
  const keepDraft = vi.fn();
  const navigate = vi.fn(() => of(options.navigated ?? { kind: 'ready' }));
  const toast = vi.fn();
  TestBed.configureTestingModule({
    providers: [
      {
        provide: QuickSwitcherService,
        useValue: {
          pick$: () => of('picked' in options ? options.picked : ROOM),
        },
      },
      { provide: ConversationRuntime, useValue: { keepDraft } },
      {
        provide: MediaPipeline,
        useValue: { uploadLimit: () => options.limit ?? of(10 * MB) },
      },
      { provide: WorkspaceNavigationService, useValue: { navigate } },
      { provide: TrnToastService, useValue: { show: toast } },
    ],
  });
  const service = TestBed.inject(ShareIntoRoomService);
  const deliver = (shared: InboundShare) =>
    firstValueFrom(service.deliver$(shared), { defaultValue: undefined });
  const inbox = TestBed.inject(SharedFilesInbox);
  return { inbox, deliver, keepDraft, navigate, toast };
}

describe('ShareIntoRoomService', () => {
  it('adds shared text to the picked conversation draft and opens it', async () => {
    const { inbox, deliver, keepDraft, navigate } = setup();

    const shared = share({ text: 'https://example.org' });
    await deliver(shared);

    expect(keepDraft).toHaveBeenCalledWith(
      { accountId: '@me:hs', roomId: '!r:hs' },
      'https://example.org',
    );
    expect(navigate).toHaveBeenCalledWith(ROOM);
    expect(shared.discard).toHaveBeenCalledOnce();
    expect(inbox.waiting()).toEqual([]);
  });

  it('reads the files up to the homeserver limit and hands them to that conversation once', async () => {
    const { inbox, deliver, toast } = setup();
    const file = new File(['x'], 'a.png');
    const shared = share({
      fileCount: 2,
      load: vi.fn(async () => ({ files: [file], oversized: 1, unreadable: 2 })),
    });

    await deliver(shared);

    expect(shared.load).toHaveBeenCalledWith(10 * MB);
    expect(toast.mock.calls[0][0]).toContain('too large');
    expect(toast.mock.calls[1][0]).toBe('2 shared files could not be read.');
    expect(inbox.take('@me:hs', '!other:hs')).toBeNull();
    expect(inbox.take('@me:hs', '!r:hs')).toEqual([file]);
    expect(inbox.take('@me:hs', '!r:hs')).toBeNull();
  });

  it("falls back to this device's limit when the homeserver cannot be asked", async () => {
    const { deliver } = setup({ limit: throwError(() => new Error('down')) });
    const shared = share({ fileCount: 1 });

    await deliver(shared);

    expect(shared.load).toHaveBeenCalledWith(512 * MB);
  });

  it.each([
    [null, 0],
    [{ kind: 'person', accountId: '@me:hs', userId: '@a:hs' }, 1],
  ])(
    'drops the share when no conversation is picked: %j',
    async (picked, said) => {
      const { deliver, keepDraft, navigate, toast } = setup({ picked });
      const shared = share({ text: 'hello', fileCount: 1 });

      await deliver(shared);

      expect(shared.discard).toHaveBeenCalledOnce();
      expect(shared.load).not.toHaveBeenCalled();
      expect(keepDraft).not.toHaveBeenCalled();
      expect(navigate).not.toHaveBeenCalled();
      expect(toast).toHaveBeenCalledTimes(said);
    },
  );

  it('leaves no files waiting when the conversation does not open', async () => {
    const { inbox, deliver, toast } = setup({
      navigated: { kind: 'unavailable' },
    });
    const file = new File(['x'], 'a.png');

    await deliver(
      share({
        fileCount: 1,
        load: vi.fn(async () => ({
          files: [file],
          oversized: 0,
          unreadable: 0,
        })),
      }),
    );

    expect(toast.mock.calls[0][0]).toBe('Could not open that conversation.');
    expect(inbox.waiting()).toEqual([]);
  });

  it('still adds the text when none of the files can be read', async () => {
    const { inbox, deliver, keepDraft, navigate, toast } = setup();
    const shared = share({
      text: 'see attached',
      fileCount: 2,
      load: vi.fn(async () => {
        throw new Error('gone');
      }),
    });

    await deliver(shared);

    expect(toast.mock.calls[0][0]).toBe('2 shared files could not be read.');
    expect(keepDraft).toHaveBeenCalledWith(
      { accountId: '@me:hs', roomId: '!r:hs' },
      'see attached',
    );
    expect(navigate).toHaveBeenCalledWith(ROOM);
    expect(inbox.waiting()).toEqual([]);
  });
});
