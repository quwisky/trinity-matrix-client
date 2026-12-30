import { TrnDialogRef } from '@trinity/components/overlay';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { fireEvent, render, screen } from '@trinity/testing';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { NewPasswordDialogComponent } from './new-password-dialog.component';

async function openDialog(inputs: { readonly offersSignOut?: boolean } = {}) {
  const close = vi.fn();
  const view = await render(NewPasswordDialogComponent, {
    inputs: {
      question: {
        header: 'Reset the password of Crypto Deals?',
        message: 'They need the new password.',
        confirmText: 'Reset password',
      },
      ...inputs,
    },
    providers: [
      provideI18nTesting(['common', 'serverAdmin']),
      { provide: TrnDialogRef, useValue: { close, closed: of(undefined) } },
    ],
  });
  return { close, settle: () => view.fixture.whenStable() };
}

const password = () => screen.getByLabelText<HTMLInputElement>('New password');
const signOut = () =>
  screen.getByRole('checkbox', { name: 'Sign out all their devices' });
const submit = () => screen.getByRole('button', { name: 'Reset password' });

describe('NewPasswordDialogComponent', () => {
  it('says whose password it is, and hides what is typed', async () => {
    await openDialog();

    expect(
      screen.getByRole('heading', {
        name: 'Reset the password of Crypto Deals?',
      }),
    ).toBeVisible();
    expect(screen.getByText('They need the new password.')).toBeVisible();
    expect(password().type).toBe('password');
    expect(password()).toHaveAttribute('autocomplete', 'new-password');
  });

  it('closes with the password, signing out the devices unless told otherwise', async () => {
    const { close, settle } = await openDialog();
    expect(signOut()).toBeChecked();

    fireEvent.input(password(), { target: { value: 'hunter2' } });
    submit().click();
    await settle();
    expect(close).toHaveBeenLastCalledWith({
      newPassword: 'hunter2',
      signOutDevices: true,
    });
    expect(password().value === '').toBe(true);

    signOut().click();
    fireEvent.input(password(), { target: { value: 'hunter3' } });
    submit().click();
    await settle();
    expect(close).toHaveBeenLastCalledWith({
      newPassword: 'hunter3',
      signOutDevices: false,
    });
  });

  it('warns about lost history while the devices are to be signed out', async () => {
    const { settle } = await openDialog();
    const warning =
      "They may lose encrypted history if they don't have a key backup.";
    expect(screen.getByText(warning)).toBeVisible();
    expect(signOut()).toHaveAccessibleDescription(warning);

    signOut().click();
    await settle();

    expect(screen.queryByText(warning)).toBeNull();
    expect(signOut()).not.toHaveAttribute('aria-describedby');
  });

  it('signs out nothing when it does not offer to', async () => {
    const { close, settle } = await openDialog({ offersSignOut: false });
    expect(screen.queryByRole('checkbox')).toBeNull();

    fireEvent.input(password(), { target: { value: 'hunter2' } });
    submit().click();
    await settle();

    expect(close).toHaveBeenCalledExactlyOnceWith({
      newPassword: 'hunter2',
      signOutDevices: false,
    });
  });

  it('does not submit an empty password', async () => {
    const { close, settle } = await openDialog();

    submit().click();
    await settle();

    expect(close).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Enter a new password.',
    );
    expect(password()).toHaveFocus();
  });

  it('closes without a password when it is cancelled', async () => {
    const { close } = await openDialog();
    fireEvent.input(password(), { target: { value: 'hunter2' } });

    screen.getByRole('button', { name: 'Cancel' }).click();

    expect(close).toHaveBeenCalledExactlyOnceWith();
  });
});
