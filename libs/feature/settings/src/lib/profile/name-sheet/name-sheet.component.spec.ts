import { signal } from '@angular/core';
import { TrnDialogRef, TrnToastService } from '@trinity/components/overlay';
import { IdentityService } from '@trinity/data-access/identity';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { fireEvent, render, screen } from '@trinity/testing';
import { MockProvider } from 'ng-mocks';
import { Subject } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { NameSheetComponent } from './name-sheet.component';

async function setup() {
  const request = new Subject<void>();
  const setDisplayName = vi.fn((_name: string) => request.asObservable());
  const close = vi.fn();
  const showToast = vi.fn();
  const { fixture } = await render(NameSheetComponent, {
    inputs: { name: 'Alice' },
    providers: [
      provideI18nTesting(['common', 'settings']),
      MockProvider(TrnDialogRef, { close, titleId: 'title' }),
      MockProvider(TrnToastService, { show: showToast }),
      MockProvider(IdentityService, {
        activeUserId: signal('@alice:hs').asReadonly(),
        setDisplayName,
      }),
    ],
  });
  const input = screen.getByTestId<HTMLInputElement>('display-name-input');
  return {
    input,
    saveButton: screen.getByTestId<HTMLButtonElement>('save-name'),
    request,
    setDisplayName,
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
        input.form
          ?.querySelector<HTMLButtonElement>(
            'button:not([type]), button[type=submit]',
          )
          ?.click();
      }
      fixture.detectChanges();
    },
  };
}

describe('NameSheetComponent', () => {
  it('starts with the saved name and Save off', async () => {
    const { input, saveButton } = await setup();

    expect(input.value).toBe('Alice');
    expect(saveButton.disabled).toBe(true);
  });

  it('names the field and describes it with the hint', async () => {
    await setup();

    const field = screen.getByRole('textbox', { name: 'Display name' });
    expect(field).toHaveAccessibleDescription(
      'The name people see. Leave it empty to show your user ID.',
    );
  });

  it('turns Save on only when the trimmed name differs', async () => {
    const { saveButton, type } = await setup();

    type(' Alice ');
    expect(saveButton.disabled).toBe(true);

    type('Alicia');
    expect(saveButton.disabled).toBe(false);
  });

  it('saves on Enter, but not on the Enter that accepts an input-method candidate', async () => {
    const { setDisplayName, request, close, type, pressEnter } = await setup();

    type('にほん');
    pressEnter({ isComposing: true });
    // WebKit ends the composition before this keydown, so only keyCode 229 marks it.
    pressEnter({ keyCode: 229 });
    expect(setDisplayName).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();

    pressEnter();
    expect(setDisplayName).toHaveBeenCalledExactlyOnceWith('にほん');
    request.next();
    request.complete();
    expect(close).toHaveBeenCalledOnce();
  });

  it('shows progress on Save while saving', async () => {
    const { saveButton, detectChanges, type } = await setup();

    type('Alicia');
    saveButton.click();
    detectChanges();

    expect(saveButton).toHaveAttribute('aria-busy', 'true');
    expect(saveButton.querySelector('trn-spinner')).not.toBeNull();
  });

  it('keeps the field focused but read-only while saving', async () => {
    const { input, saveButton, request, detectChanges, type } = await setup();

    type('Alicia');
    input.focus();
    saveButton.click();
    detectChanges();

    expect(input.readOnly).toBe(true);
    expect(input.disabled).toBe(false);
    expect(document.activeElement).toBe(input);

    request.error(new Error('The server said no'));
    detectChanges();
    expect(input.readOnly).toBe(false);
  });

  it('keeps the typed name and shows an error when saving fails', async () => {
    const { input, saveButton, request, close, detectChanges, type } =
      await setup();

    type('Alicia');
    saveButton.click();
    request.error(new Error('The server said no'));
    detectChanges();

    expect(input.value).toBe('Alicia');
    expect(screen.getByRole('alert')).toBe(screen.getByTestId('name-error'));
    expect(screen.getByRole('alert')).toHaveTextContent('The server said no');
    expect(input).toHaveAccessibleDescription(/The server said no/);
    expect(saveButton.disabled).toBe(false);
    expect(close).not.toHaveBeenCalled();
  });

  it('drops the error when the user changes the name', async () => {
    const { saveButton, request, detectChanges, type } = await setup();

    type('Alicia');
    saveButton.click();
    request.error(new Error('The server said no'));
    detectChanges();
    expect(screen.getByRole('alert')).toBeInTheDocument();

    type('Alicia B');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('reports a failure as a toast when the sheet was closed while saving', async () => {
    const { saveButton, request, closeSheet, showToast, type } = await setup();

    type('Alicia');
    saveButton.click();
    closeSheet();
    request.error(new Error('The server said no'));

    expect(showToast).toHaveBeenCalledExactlyOnceWith('The server said no', {
      variant: 'danger',
    });
  });

  it('can save an empty name', async () => {
    const { saveButton, setDisplayName, type } = await setup();

    type('');
    saveButton.click();

    expect(setDisplayName).toHaveBeenCalledExactlyOnceWith('');
  });
});
