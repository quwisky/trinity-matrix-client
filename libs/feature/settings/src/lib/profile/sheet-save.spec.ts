import {
  EnvironmentInjector,
  createEnvironmentInjector,
  signal,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TrnDialogRef, TrnToastService } from '@trinity/components/overlay';
import { IdentityService } from '@trinity/data-access/identity';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { accountUnavailableError } from '@trinity/util/matrix';
import { MockProvider } from 'ng-mocks';
import { Subject } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { SheetSave } from './sheet-save';

function setup() {
  const close = vi.fn();
  const showToast = vi.fn();
  const activeUserId = signal('@alex:hs');
  TestBed.configureTestingModule({
    providers: [
      provideI18nTesting(['common', 'settings']),
      MockProvider(TrnDialogRef, { close }),
      MockProvider(TrnToastService, { show: showToast }),
      MockProvider(IdentityService, {
        activeUserId: activeUserId.asReadonly(),
      }),
    ],
  });
  const sheet = createEnvironmentInjector(
    [],
    TestBed.inject(EnvironmentInjector),
  );
  return {
    save: sheet.runInContext(() => new SheetSave()),
    closeSheet: () => sheet.destroy(),
    request: new Subject<string>(),
    close,
    showToast,
    activeUserId,
  };
}

describe('SheetSave', () => {
  it('closes the sheet once saved', () => {
    const { save, request, close } = setup();

    save.run(request);
    expect(save.busy()).toBe(true);
    expect(close).not.toHaveBeenCalled();

    request.next('saved');
    request.complete();

    expect(close).toHaveBeenCalledOnce();
    expect(save.busy()).toBe(false);
  });

  it('keeps the sheet open and shows the error', () => {
    const { save, request, close, showToast } = setup();

    save.run(request);
    request.error(accountUnavailableError());

    expect(save.error()).toBe('Account unavailable.');
    expect(save.busy()).toBe(false);
    expect(close).not.toHaveBeenCalled();
    expect(showToast).not.toHaveBeenCalled();
  });

  it('words the error with formatError when it is given', () => {
    const { save, request } = setup();

    save.run(request, { formatError: () => 'Could not save.' });
    request.error(new Error('500'));

    expect(save.error()).toBe('Could not save.');
  });

  it('shows the message a check returns, and stays open', () => {
    const { save, request, close } = setup();

    save.run(request, { check: (value) => `Still ${value}.` });
    request.next('old');
    request.complete();

    expect(save.error()).toBe('Still old.');
    expect(save.busy()).toBe(false);
    expect(close).not.toHaveBeenCalled();
  });

  it('is no longer busy when the request ends without a value', () => {
    const { save, request, close, showToast } = setup();

    save.run(request, { check: () => 'Not applied.' });
    request.complete();

    expect(save.busy()).toBe(false);
    expect(save.error()).toBeNull();
    expect(close).toHaveBeenCalledOnce();
    expect(showToast).not.toHaveBeenCalled();
  });

  it('ignores a second run while busy', () => {
    const { save, request } = setup();
    const second = new Subject<string>();

    save.run(request);
    save.run(second);

    expect(second.observed).toBe(false);
  });

  it('forgets the last error on clearError and on the next run', () => {
    const { save, request } = setup();
    const failWith = (message: string): void => {
      const failing = new Subject<string>();
      save.run(failing);
      failing.error(new Error(message));
    };

    failWith('first');
    save.clearError();
    expect(save.error()).toBeNull();

    failWith('second');
    save.run(request);
    expect(save.error()).toBeNull();
  });

  it('finishes after the sheet is closed, and reports a failure as a toast', () => {
    const { save, closeSheet, request, showToast } = setup();

    save.run(request);
    closeSheet();
    expect(request.observed).toBe(true);
    request.error(accountUnavailableError());

    expect(showToast).toHaveBeenCalledExactlyOnceWith('Account unavailable.', {
      variant: 'danger',
    });
  });

  it('reports what a check found after the sheet is closed', () => {
    const { save, closeSheet, request, showToast } = setup();

    save.run(request, { check: () => 'Not applied.' });
    closeSheet();
    request.next('old');
    request.complete();

    expect(showToast).toHaveBeenCalledExactlyOnceWith('Not applied.', {
      variant: 'danger',
    });
  });

  it('reports nothing for another account', () => {
    const { save, closeSheet, request, showToast, activeUserId } = setup();

    save.run(request);
    closeSheet();
    activeUserId.set('@work:hs');
    request.error(new Error('rate limited'));

    expect(showToast).not.toHaveBeenCalled();
  });

  it('skips the check when the active account changed', () => {
    const { save, request, activeUserId } = setup();
    const check = vi.fn(() => 'Not applied.');

    save.run(request, { check });
    activeUserId.set('@work:hs');
    request.next('old');
    request.complete();

    expect(check).not.toHaveBeenCalled();
    expect(save.error()).toBeNull();
    expect(save.busy()).toBe(false);
  });
});
