import { signal } from '@angular/core';
import { TrnDialogRef, TrnToastService } from '@trinity/components/overlay';
import {
  IdentityPresenceService,
  IdentityService,
} from '@trinity/data-access/identity';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { fireEvent, render, screen } from '@trinity/testing';
import { MockProvider } from 'ng-mocks';
import { Subject } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { OwnPresenceEditor } from '../own-presence-editor';
import { StatusSheetComponent } from './status-sheet.component';

const SAVE_FAILED =
  "Couldn't save your status. Check your connection and try again.";

/** Renders the sheet over the real editor, whose selected status changes during a save. */
async function setup(status = 'Lunch') {
  const publishedStatus = signal(status);
  const request = new Subject<void>();
  const setOwnPresence = vi.fn((_state: string, _status: string) =>
    request.asObservable(),
  );
  const close = vi.fn();
  const showToast = vi.fn();
  const { fixture } = await render(StatusSheetComponent, {
    providers: [
      provideI18nTesting(['common', 'settings']),
      OwnPresenceEditor,
      MockProvider(TrnDialogRef, { close, titleId: 'title' }),
      MockProvider(TrnToastService, { show: showToast }),
      MockProvider(IdentityService, {
        activeUserId: signal('@alice:hs').asReadonly(),
      }),
      MockProvider(IdentityPresenceService, {
        myPresence: signal('online' as const).asReadonly(),
        myStatusMessage: publishedStatus.asReadonly(),
        loadOwnPresence: vi.fn(),
        setOwnPresence,
      }),
    ],
  });
  const input = screen.getByTestId<HTMLInputElement>('presence-status');
  const saveButton = screen.getByTestId<HTMLButtonElement>('presence-save');
  return {
    input,
    saveButton,
    request,
    setOwnPresence,
    close,
    showToast,
    closeSheet: () => fixture.destroy(),
    detectChanges: () => fixture.detectChanges(),
    type(value: string): void {
      fireEvent.input(input, { target: { value } });
      fixture.detectChanges();
    },
    /** Presses the form's first submit button, as a browser does on Enter; jsdom does not. */
    pressEnter(init: KeyboardEventInit = {}): void {
      const isAllowed = fireEvent.keyDown(input, { key: 'Enter', ...init });
      if (isAllowed) {
        // `click` does nothing on a disabled button.
        input.form
          ?.querySelector<HTMLButtonElement>(
            'button:not([type]), button[type=submit]',
          )
          ?.click();
      }
      fixture.detectChanges();
    },
    clickSave(): void {
      saveButton.click();
      fixture.detectChanges();
    },
    clickClear(): void {
      fireEvent.click(screen.getByTestId('presence-status-clear'));
      fixture.detectChanges();
    },
    failSave(): void {
      request.error(new Error('rate limited'));
      fixture.detectChanges();
    },
    publishElsewhere(text: string): void {
      publishedStatus.set(text);
      fixture.detectChanges();
    },
  };
}

describe('StatusSheetComponent', () => {
  it('starts with the current status and Save off', async () => {
    const { input, saveButton } = await setup();

    expect(screen.getByRole('textbox', { name: 'Status message' })).toBe(input);
    expect(input.value).toBe('Lunch');
    expect(saveButton.disabled).toBe(true);
  });

  it('turns Save on only when the trimmed status differs', async () => {
    const { saveButton, type } = await setup();

    type(' Lunch ');
    expect(saveButton.disabled).toBe(true);

    type('Back at 1');
    expect(saveButton.disabled).toBe(false);
  });

  it('counts the typed characters against the limit', async () => {
    const { input, saveButton, type } = await setup('');

    type('Lunch');
    expect(screen.getByTestId('presence-status-count')).toHaveTextContent(
      '5 / 60',
    );
    expect(input.maxLength).toBe(60);

    type('x'.repeat(61));
    expect(saveButton.disabled).toBe(true);
  });

  it('clears the text, keeps focus in the field, and can save the empty status', async () => {
    const { input, setOwnPresence, clickClear, clickSave } = await setup();

    clickClear();

    expect(input.value).toBe('');
    expect(document.activeElement).toBe(input);
    expect(screen.queryByTestId('presence-status-clear')).toBeNull();

    clickSave();
    expect(setOwnPresence).toHaveBeenCalledExactlyOnceWith('online', '');
  });

  it('saves on Enter, but not on the Enter that accepts an input-method candidate', async () => {
    const { request, setOwnPresence, close, type, pressEnter } = await setup();

    type('にほん');
    pressEnter({ isComposing: true });
    // WebKit ends the composition before this keydown, so only keyCode 229 marks it.
    pressEnter({ keyCode: 229 });
    expect(setOwnPresence).not.toHaveBeenCalled();

    pressEnter();
    expect(setOwnPresence).toHaveBeenCalledExactlyOnceWith('online', 'にほん');
    request.complete();
    expect(close).toHaveBeenCalledOnce();
  });

  it('shows progress on Save and keeps the text as it is while saving', async () => {
    const { input, saveButton, setOwnPresence, type, clickSave, clickClear } =
      await setup();

    type('Back at 1 ');
    input.focus();
    clickSave();

    expect(saveButton).toHaveAttribute('aria-busy', 'true');
    expect(saveButton.querySelector('trn-spinner')).not.toBeNull();
    expect(saveButton.disabled).toBe(false);
    expect(input.readOnly).toBe(true);
    expect(input.disabled).toBe(false);
    expect(document.activeElement).toBe(input);

    clickClear();
    expect(input.value).toBe('Back at 1 ');

    clickSave();
    expect(setOwnPresence).toHaveBeenCalledOnce();
  });

  it('keeps the typed text and shows an error when saving fails', async () => {
    const { input, saveButton, close, type, clickSave, failSave } =
      await setup();

    type('Back at 1 ');
    clickSave();
    failSave();

    expect(input.value).toBe('Back at 1 ');
    expect(input.readOnly).toBe(false);
    expect(screen.getByRole('alert')).toBe(
      screen.getByTestId('presence-status-error'),
    );
    expect(screen.getByRole('alert')).toHaveTextContent(SAVE_FAILED);
    expect(input).toHaveAccessibleDescription(SAVE_FAILED);
    expect(saveButton.disabled).toBe(false);
    expect(close).not.toHaveBeenCalled();
  });

  it('drops the error when the user types or clears the text', async () => {
    const { type, clickSave, clickClear, failSave } = await setup();

    type('Back at 1');
    clickSave();
    failSave();
    type('Back at 2');
    expect(screen.queryByRole('alert')).toBeNull();

    // The failed request answers the next save with the same error at once.
    clickSave();
    expect(screen.getByRole('alert')).toBeInTheDocument();
    clickClear();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('follows a status from another device until the user types', async () => {
    const { input, saveButton, type, publishElsewhere } = await setup();

    publishElsewhere('In a meeting');
    expect(input.value).toBe('In a meeting');
    expect(saveButton.disabled).toBe(true);

    type('Back at 1');
    publishElsewhere('On the train');
    expect(input.value).toBe('Back at 1');
    expect(saveButton.disabled).toBe(false);
  });

  it('keeps a cleared text when another device sets a status', async () => {
    const { input, clickClear, publishElsewhere } = await setup();

    clickClear();
    publishElsewhere('On the train');

    expect(input.value).toBe('');
  });

  it('reports a failure after the sheet was closed as a toast', async () => {
    const { request, showToast, type, clickSave, closeSheet } = await setup();

    type('Back at 1');
    clickSave();
    closeSheet();
    request.error(new Error('rate limited'));

    expect(showToast).toHaveBeenCalledExactlyOnceWith(SAVE_FAILED, {
      variant: 'danger',
    });
  });
});
