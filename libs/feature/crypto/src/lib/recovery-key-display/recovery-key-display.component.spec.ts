import { render, screen } from '@trinity/testing';
import {
  HostFileExportService,
  type HostFileExportOutcome,
} from '@trinity/runtime/host';
import { MockProvider } from 'ng-mocks';
import { type Observable, of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RecoveryKeyDisplayComponent } from './recovery-key-display.component';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';

const KEY = 'EsTa bcde fghi jklm nopq rstu vwxy z012 3456 789a bcde fghi';

describe('RecoveryKeyDisplayComponent', () => {
  const save = vi.fn(
    (_request: {
      readonly bytes: Blob;
      readonly filename: string;
    }): Observable<HostFileExportOutcome> => of({ kind: 'completed' }),
  );

  afterEach(() => vi.restoreAllMocks());

  beforeEach(() => save.mockClear());

  function renderKey() {
    return render(RecoveryKeyDisplayComponent, {
      inputs: { recoveryKey: KEY },
      providers: [
        provideI18nTesting(['common', 'crypto']),
        MockProvider(HostFileExportService, {
          support: () => of({ kind: 'supported' as const }),
          save,
        }),
      ],
    });
  }

  it('renders the recovery key', async () => {
    const { container } = await renderKey();

    expect(container.querySelector('.key')?.textContent).toContain(KEY);
  });

  it('copies the key to the clipboard and confirms', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    const { fixture } = await renderKey();

    fixture.componentInstance.copy();
    await fixture.whenStable();

    expect(writeText).toHaveBeenCalledWith(KEY);
    expect(fixture.componentInstance.copied()).toBe(true);
  });

  it('downloads the key as a text file on web', async () => {
    const { fixture } = await renderKey();

    fixture.componentInstance.download();

    expect(save).toHaveBeenCalledWith({
      bytes: expect.any(Blob),
      filename: 'trinity-recovery-key.txt',
    });
    const [{ bytes }] = save.mock.calls[0];
    await expect(bytes.text()).resolves.toBe(KEY);
  });

  it('announces a completed download', async () => {
    const { fixture } = await renderKey();

    fixture.componentInstance.download();

    expect(fixture.componentInstance.announcement()).toBe(
      'Recovery key downloaded.',
    );
  });

  // A dismissed share sheet saved nothing: claiming "downloaded" would let the user
  // believe the key is stored, and it is not a failure either.
  it('announces nothing when the user cancels the save', async () => {
    save.mockReturnValueOnce(of({ kind: 'cancelled' }));
    const { fixture } = await renderKey();

    fixture.componentInstance.download();

    expect(fixture.componentInstance.announcement()).toBe('');
  });

  // A stale "downloaded" from an earlier save must not stay in the live region either.
  it('clears an earlier announcement when the user cancels a later save', async () => {
    const { fixture } = await renderKey();
    fixture.componentInstance.download();
    expect(fixture.componentInstance.announcement()).toBe(
      'Recovery key downloaded.',
    );

    save.mockReturnValueOnce(of({ kind: 'cancelled' }));
    fixture.componentInstance.download();

    expect(fixture.componentInstance.announcement()).toBe('');
  });

  it('surfaces a manual-copy hint when the clipboard write fails', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('denied'));
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    const { fixture } = await renderKey();

    fixture.componentInstance.copy();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fixture.componentInstance.copyFailed()).toBe(true);
    expect(fixture.componentInstance.copied()).toBe(false);
    expect(
      screen.getByText(/select the key above and copy it manually/i),
    ).toBeInTheDocument();
  });
});
