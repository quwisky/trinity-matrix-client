import { signal } from '@angular/core';
import { TrnDialogRef, TrnToastService } from '@trinity/components/overlay';
import { AuthService } from '@trinity/data-access/auth';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { fireEvent, render, screen } from '@trinity/testing';
import { MockProvider } from 'ng-mocks';
import { Subject } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { ShownAccount } from '../../shared/shown-account';
import { ChangePasswordSheetComponent } from './change-password-sheet.component';
import { PasswordChange } from './password-change';

const ALICE = '@alice:example.org';

async function setup() {
  const activeUserId = signal(ALICE);
  const change = new Subject<void>();
  const changePassword = vi.fn((_current: string, _next: string) =>
    change.asObservable(),
  );
  const close = vi.fn();
  const showToast = vi.fn();
  const { fixture } = await render(ChangePasswordSheetComponent, {
    inputs: { accountId: ALICE },
    providers: [
      provideI18nTesting(['common', 'settings']),
      MockProvider(TrnDialogRef, { close, titleId: 'title' }),
      MockProvider(TrnToastService, { show: showToast }),
      MockProvider(AuthService, { changePassword }),
      MockProvider(MatrixClientService, {
        activeUserId: activeUserId.asReadonly(),
      }),
      PasswordChange,
      ShownAccount,
    ],
  });
  return {
    fixture,
    sheet: fixture.componentInstance,
    activeUserId,
    change,
    changePassword,
    close,
    showToast,
    /** Types the three passwords, in the order of the fields, and submits. */
    submit(current: string, next: string, confirm: string): void {
      type('current-password', current);
      type('new-password', next);
      type('confirm-password', confirm);
      fireEvent.click(button());
      fixture.detectChanges();
    },
  };
}

const field = (id: string) => screen.getByTestId<HTMLInputElement>(id);
const button = () => screen.getByTestId('change-password');

function type(id: string, value: string): void {
  fireEvent.input(field(id), { target: { value } });
}

describe('ChangePasswordSheetComponent', () => {
  it('names each field and starts in the first', async () => {
    await setup();

    expect(screen.getByLabelText('Current password')).toBe(
      field('current-password'),
    );
    expect(screen.getByLabelText('New password')).toBe(field('new-password'));
    expect(screen.getByLabelText('Confirm new password')).toBe(
      field('confirm-password'),
    );
    expect(field('current-password')).toHaveAttribute('data-autofocus');
  });

  it('reveals each password field from a toggle inside that field', async () => {
    const { fixture } = await setup();
    const toggles = screen.getAllByRole('button', { name: 'Show password' });
    expect(toggles).toHaveLength(3);
    const [currentToggle] = toggles;

    expect(field('current-password').parentElement?.localName).toBe(
      'trn-password-input',
    );
    expect(
      field('current-password').parentElement?.contains(currentToggle),
    ).toBe(true);
    expect(field('current-password').type).toBe('password');
    expect(field('new-password').type).toBe('password');
    expect(field('confirm-password').type).toBe('password');

    fireEvent.click(currentToggle);
    fixture.detectChanges();

    expect(field('current-password').type).toBe('text');
    expect(field('new-password').type).toBe('password');
    expect(field('confirm-password').type).toBe('password');
    expect(currentToggle.getAttribute('aria-label')).toBe('Hide password');
    expect(currentToggle.getAttribute('aria-pressed')).toBe('true');
  });

  it('tells a password manager which account the form is for', async () => {
    const { fixture } = await setup();
    const username = (
      fixture.nativeElement as HTMLElement
    ).querySelector<HTMLInputElement>('input[autocomplete="username"]')!;

    expect(username.value).toBe(ALICE);
    expect(username.readOnly).toBe(true);
    expect(username.hidden).toBe(true);
  });

  it('closes when the password is changed', async () => {
    const { change, changePassword, close, showToast, submit } = await setup();

    submit('old-pw', 'new-secret-pw', 'new-secret-pw');
    expect(changePassword).toHaveBeenCalledExactlyOnceWith(
      'old-pw',
      'new-secret-pw',
    );
    expect(close).not.toHaveBeenCalled();
    change.next();
    change.complete();

    // A result, so that the page's dismiss guard isn't asked.
    expect(close).toHaveBeenCalledExactlyOnceWith(null);
    expect(showToast).toHaveBeenCalledExactlyOnceWith(
      'Password changed for @alice:example.org.',
      expect.objectContaining({ variant: 'success' }),
    );
  });

  it('can’t be dismissed while it runs', async () => {
    const { change, changePassword, fixture, sheet, submit } = await setup();
    expect(sheet.canDismiss()).toBe(true);
    expect(screen.getByTestId('dialog-close')).toBeInTheDocument();

    submit('old-pw', 'new-secret-pw', 'new-secret-pw');

    expect(sheet.canDismiss()).toBe(false);
    expect(screen.queryByTestId('dialog-close')).toBeNull();
    expect(button()).toHaveAttribute('aria-busy', 'true');
    expect(button()).toHaveTextContent('Changing…');
    fireEvent.click(button());
    expect(changePassword).toHaveBeenCalledOnce();

    change.error(new Error('refused'));
    fixture.detectChanges();
    expect(sheet.canDismiss()).toBe(true);
    expect(button()).not.toHaveAttribute('aria-busy');
  });

  it('shows the service error and keeps what was typed', async () => {
    const { change, close, fixture, showToast, submit } = await setup();

    submit('wrong-pw', 'new-secret-pw', 'new-secret-pw');
    change.error(new Error('Your current password is incorrect.'));
    fixture.detectChanges();

    expect(screen.getByTestId('account-error')).toHaveTextContent(
      'Your current password is incorrect.',
    );
    expect(field('current-password').value).toBe('wrong-pw');
    expect(field('new-password').value).toBe('new-secret-pw');
    expect(field('confirm-password').value).toBe('new-secret-pw');
    expect(close).not.toHaveBeenCalled();
    expect(showToast).not.toHaveBeenCalled();
  });

  it('says the error as an alert and drops it on the next key press', async () => {
    const { change, fixture, submit } = await setup();
    submit('wrong-pw', 'new-secret-pw', 'new-secret-pw');
    change.error(new Error('Your current password is incorrect.'));
    fixture.detectChanges();
    expect(screen.getByRole('alert')).toBe(screen.getByTestId('account-error'));

    type('current-password', 'wrong-pw2');
    fixture.detectChanges();

    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([
    [
      'a mismatched confirmation',
      ['old-pw', 'new-secret-pw', 'different-pw'],
      'don’t match',
      'confirm-password',
    ],
    [
      'reusing the current password',
      ['same-secret-pw', 'same-secret-pw', 'same-secret-pw'],
      'different from the current one',
      'new-password',
    ],
    [
      'a too-short new password',
      ['old-pw', 'short', 'short'],
      'at least 8 characters',
      'new-password',
    ],
    [
      'an empty field before a mismatch',
      ['', 'new-secret-pw', 'different-pw'],
      'Fill in every field',
      'current-password',
    ],
  ] as const)(
    'refuses %s without sending anything',
    async (_what, [current, next, confirm], message, wrongField) => {
      const { changePassword, submit } = await setup();

      submit(current, next, confirm);

      expect(screen.getByRole('alert')).toHaveTextContent(message);
      expect(field(wrongField)).toHaveFocus();
      expect(changePassword).not.toHaveBeenCalled();
    },
  );

  it('reads the error out again when the button is pressed again', async () => {
    const { submit } = await setup();
    submit('old-pw', 'new-secret-pw', 'different-pw');
    button().focus();

    fireEvent.click(button());

    expect(field('confirm-password')).toHaveFocus();
    expect(field('confirm-password')).toHaveAccessibleDescription(
      /don’t match/,
    );
  });

  it('describes every field by the error only while it shows', async () => {
    const { fixture, submit } = await setup();
    const fields = ['current-password', 'new-password', 'confirm-password'];
    for (const id of fields) {
      expect(field(id)).not.toHaveAttribute('aria-describedby');
    }

    submit('old-pw', 'new-secret-pw', 'different-pw');
    for (const id of fields) {
      expect(field(id)).toHaveAccessibleDescription(/don’t match/);
    }

    type('confirm-password', 'new-secret-pw');
    fixture.detectChanges();
    for (const id of fields) {
      expect(field(id)).not.toHaveAttribute('aria-describedby');
    }
  });

  it('sends nothing once another account is active', async () => {
    const { activeUserId, changePassword, submit } = await setup();

    activeUserId.set('@bob:example.org');
    submit('alice-pw', 'new-secret-pw', 'new-secret-pw');

    expect(changePassword).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
