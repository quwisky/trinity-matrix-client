import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TrnAlertService, TrnToastService } from '@trinity/components/overlay';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { TrustService } from '@trinity/data-access/trust';
import { HostFileExportService } from '@trinity/runtime/host';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { MockProvider } from 'ng-mocks';
import { type Observable, Subject, of, throwError } from 'rxjs';
import { describe, expect, it, type Mock, vi } from 'vitest';
import { MessageKeys } from './message-keys';

function setup(
  over: {
    exportRoomKeys?: Mock;
    importRoomKeys?: Mock;
    prompt?: Mock;
    fileSave?: Mock;
  } = {},
) {
  const exportRoomKeys = over.exportRoomKeys ?? vi.fn(() => of('ARMORED'));
  const importRoomKeys = over.importRoomKeys ?? vi.fn(() => of(undefined));
  const prompt = over.prompt ?? vi.fn(() => of('pw'));
  const toastShow = vi.fn();
  const activeUserId = signal<string | null>('@alice:example.org');
  const fileSave =
    over.fileSave ?? vi.fn(() => of({ kind: 'completed' as const }));
  TestBed.configureTestingModule({
    providers: [
      MessageKeys,
      provideI18nTesting(['common', 'settings']),
      MockProvider(TrustService, { exportRoomKeys, importRoomKeys }),
      MockProvider(TrnAlertService, { prompt$: prompt }),
      MockProvider(TrnToastService, { show: toastShow }),
      MockProvider(HostFileExportService, { save: fileSave }),
      MockProvider(MatrixClientService, {
        activeUserId: activeUserId.asReadonly(),
      }),
    ],
  });
  return {
    keys: TestBed.inject(MessageKeys),
    exportRoomKeys,
    importRoomKeys,
    prompt,
    toastShow,
    fileSave,
    activeUserId,
  };
}

/** jsdom's File has no `.text()`, so stub just what `load` reads. */
function keyFile(text: string): File {
  return { text: () => Promise.resolve(text) } as unknown as File;
}

describe('MessageKeys', () => {
  it('exports room keys with the entered passphrase and toasts', async () => {
    const { keys, exportRoomKeys, prompt, toastShow, fileSave } = setup();

    await keys.save();

    expect(prompt).toHaveBeenCalledTimes(2);
    expect(prompt).toHaveBeenLastCalledWith(
      expect.objectContaining({ placeholder: 'Repeat passphrase' }),
    );
    expect(exportRoomKeys).toHaveBeenCalledWith('pw');
    expect(fileSave).toHaveBeenCalledWith({
      bytes: expect.any(Blob),
      filename: 'trinity-room-keys-alice_example.org.txt',
    });
    const [{ bytes }] = fileSave.mock.calls[0] as [{ bytes: Blob }];
    await expect(bytes.text()).resolves.toBe('ARMORED');
    expect(toastShow).toHaveBeenCalledWith(
      'Room keys exported for @alice:example.org.',
      expect.objectContaining({ variant: 'success' }),
    );
  });

  it('reports an unavailable host file operation without claiming success', async () => {
    const fileSave = vi.fn(() =>
      of({ kind: 'unavailable', reason: 'not-supported' } as const),
    );
    const { keys, toastShow } = setup({ fileSave });

    await keys.save();

    expect(toastShow).toHaveBeenCalledWith(
      'Could not export the room keys for @alice:example.org.',
      expect.objectContaining({ variant: 'danger' }),
    );
  });

  it('says nothing and clears the busy state when the user cancels the save', async () => {
    const fileSave = vi.fn(() => of({ kind: 'cancelled' } as const));
    const { keys, toastShow } = setup({ fileSave });

    await keys.save();

    expect(fileSave).toHaveBeenCalledOnce();
    expect(toastShow).not.toHaveBeenCalled();
    expect(keys.busy()).toBe(false);
  });

  it('does not export when the repeated passphrase differs', async () => {
    const prompt = vi
      .fn()
      .mockReturnValueOnce(of('pw'))
      .mockReturnValue(of('pe'));
    const { keys, exportRoomKeys, fileSave, toastShow } = setup({ prompt });

    await keys.save();

    expect(exportRoomKeys).not.toHaveBeenCalled();
    expect(fileSave).not.toHaveBeenCalled();
    expect(toastShow).toHaveBeenCalledWith(
      'Passphrases don’t match.',
      expect.objectContaining({ variant: 'danger' }),
    );
    expect(keys.busy()).toBe(false);
  });

  it('does not export when the repeat prompt is cancelled', async () => {
    const prompt = vi
      .fn()
      .mockReturnValueOnce(of('pw'))
      .mockReturnValue(of(null));
    const { keys, exportRoomKeys, toastShow } = setup({ prompt });

    await keys.save();

    expect(exportRoomKeys).not.toHaveBeenCalled();
    expect(toastShow).not.toHaveBeenCalled();
  });

  it('does not export when the passphrase prompt is cancelled', async () => {
    const prompt = vi.fn(() => of(null));
    const { keys, exportRoomKeys } = setup({ prompt });

    await keys.save();

    expect(exportRoomKeys).not.toHaveBeenCalled();
  });

  it('imports room keys from the picked file with its passphrase', async () => {
    const { keys, importRoomKeys, toastShow } = setup();

    await keys.load(keyFile('ARMORED-FILE'));

    await vi.waitFor(() =>
      expect(importRoomKeys).toHaveBeenCalledWith('ARMORED-FILE', 'pw'),
    );
    expect(toastShow).toHaveBeenCalledWith(
      'Room keys imported for @alice:example.org.',
      expect.objectContaining({ variant: 'success' }),
    );
  });

  it('surfaces an import failure (e.g. wrong passphrase) as a toast', async () => {
    const importRoomKeys = vi.fn(() =>
      throwError(
        () => new Error('Incorrect passphrase, or the key file is corrupted.'),
      ),
    );
    const { keys, toastShow } = setup({ importRoomKeys });

    await keys.load(keyFile('ARMORED-FILE'));

    expect(toastShow).toHaveBeenCalledWith(
      expect.stringContaining('Incorrect passphrase'),
      expect.objectContaining({ variant: 'danger' }),
    );
  });

  describe('when another account becomes active while a key prompt is open', () => {
    const NOT_EXPORTED =
      'Keys not exported: you switched account while this was open.';
    const NOT_IMPORTED =
      'Keys not imported: you switched account while this was open.';

    it('does not export the new account’s keys when the passphrase is entered after the switch', async () => {
      const passphrase = new Subject<string | null>();
      const prompt = vi.fn(() => passphrase);
      const { keys, exportRoomKeys, fileSave, toastShow, activeUserId } = setup(
        { prompt },
      );

      keys.save();
      activeUserId.set('@bob:example.org');
      passphrase.next('pw');

      expect(prompt).toHaveBeenCalledOnce();
      expect(exportRoomKeys).not.toHaveBeenCalled();
      expect(fileSave).not.toHaveBeenCalled();
      expect(toastShow).toHaveBeenCalledWith(
        NOT_EXPORTED,
        expect.objectContaining({ variant: 'danger' }),
      );
    });

    it('does not export the new account’s keys when the passphrase is repeated after the switch', async () => {
      const repeated = new Subject<string | null>();
      const prompt = vi
        .fn()
        .mockReturnValueOnce(of('pw'))
        .mockReturnValue(repeated);
      const { keys, exportRoomKeys, fileSave, toastShow, activeUserId } = setup(
        { prompt },
      );

      keys.save();
      activeUserId.set('@bob:example.org');
      repeated.next('pw');

      expect(exportRoomKeys).not.toHaveBeenCalled();
      expect(fileSave).not.toHaveBeenCalled();
      expect(toastShow).toHaveBeenCalledWith(
        NOT_EXPORTED,
        expect.objectContaining({ variant: 'danger' }),
      );
    });

    it('writes no file when the switch comes while the keys are being exported', async () => {
      const armored = new Subject<string>();
      const exportRoomKeys = vi.fn(() => armored);
      const { keys, fileSave, toastShow, activeUserId } = setup({
        exportRoomKeys,
      });

      keys.save();
      activeUserId.set('@bob:example.org');
      armored.next('ARMORED');
      armored.complete();

      expect(fileSave).not.toHaveBeenCalled();
      expect(toastShow).toHaveBeenCalledWith(
        NOT_EXPORTED,
        expect.objectContaining({ variant: 'danger' }),
      );
      expect(keys.busy()).toBe(false);
    });

    it('withdraws an open passphrase prompt on the switch', async () => {
      const prompt = vi.fn(
        (_: { closeWhen?: Observable<unknown> }) =>
          new Subject<string | null>(),
      );
      const { keys, activeUserId } = setup({ prompt });
      const withdrawn = vi.fn();

      keys.save();
      prompt.mock.calls[0][0].closeWhen?.subscribe(withdrawn);
      TestBed.tick();
      expect(withdrawn).not.toHaveBeenCalled();

      activeUserId.set('@bob:example.org');
      TestBed.tick();

      expect(withdrawn).toHaveBeenCalledOnce();
    });

    it('does not import the file into the new account when its passphrase is entered after the switch', async () => {
      const passphrase = new Subject<string | null>();
      const prompt = vi.fn(
        (_: { closeWhen?: Observable<unknown> }) => passphrase,
      );
      const { keys, importRoomKeys, toastShow, activeUserId } = setup({
        prompt,
      });
      const file = { text: vi.fn(() => Promise.resolve('ARMORED-FILE')) };

      keys.load(file as unknown as File);
      expect(prompt.mock.calls[0][0].closeWhen).toBeDefined();
      activeUserId.set('@bob:example.org');
      passphrase.next('pw');

      expect(file.text).not.toHaveBeenCalled();
      expect(importRoomKeys).not.toHaveBeenCalled();
      expect(toastShow).toHaveBeenCalledWith(
        NOT_IMPORTED,
        expect.objectContaining({ variant: 'danger' }),
      );
    });

    it('does not import the file into the new account when the switch comes while the file is read', async () => {
      const { keys, importRoomKeys, toastShow, activeUserId } = setup();
      let read: (armored: string) => void = () => undefined;
      const file = {
        text: vi.fn(() => new Promise<string>((resolve) => (read = resolve))),
      };

      keys.load(file as unknown as File);
      await vi.waitFor(() => expect(file.text).toHaveBeenCalled());
      activeUserId.set('@bob:example.org');
      read('ARMORED-FILE');

      await vi.waitFor(() =>
        expect(toastShow).toHaveBeenCalledWith(
          NOT_IMPORTED,
          expect.objectContaining({ variant: 'danger' }),
        ),
      );
      expect(importRoomKeys).not.toHaveBeenCalled();
    });

    it('does not ask for a passphrase when the switch came while the file was being chosen', async () => {
      const { keys, prompt, importRoomKeys, toastShow, activeUserId } = setup();

      keys.choosingFile();
      activeUserId.set('@bob:example.org');
      keys.load(keyFile('ARMORED-FILE'));

      expect(prompt).not.toHaveBeenCalled();
      expect(importRoomKeys).not.toHaveBeenCalled();
      expect(toastShow).toHaveBeenCalledWith(
        NOT_IMPORTED,
        expect.objectContaining({ variant: 'danger' }),
      );
    });
  });
});
