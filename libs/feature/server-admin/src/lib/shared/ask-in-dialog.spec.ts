import { TestBed } from '@angular/core/testing';
import { TrnSurfaceService } from '@trinity/components/overlay';
import type { AdminUser } from '@trinity/data-access/server-admin';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { screen, waitFor } from '@trinity/testing';
import { NEVER } from 'rxjs';
import { describe, expect, it } from 'vitest';
import { RemoveContentDialogComponent } from '../users/remove-content-dialog.component';
import { ResetPasswordDialogComponent } from '../users/reset-password-dialog.component';
import type { AccountQuestion } from './account-question';
import { askInDialog$ } from './ask-in-dialog';

const question: AccountQuestion = {
  header: 'Sure?',
  message: "This can't be undone.",
  confirmText: 'Go on',
};
const user: AdminUser = {
  userId: '@deals:one.example',
  displayName: 'Crypto Deals',
  avatarMxc: null,
  admin: false,
  deactivated: false,
  locked: false,
  suspended: false,
  createdAt: null,
  bridgeId: null,
};

describe('askInDialog$', () => {
  it.each([
    [
      'a field',
      ResetPasswordDialogComponent,
      { question },
      () => screen.getByLabelText('New password'),
    ],
    [
      'the control inside a checkbox',
      RemoveContentDialogComponent,
      { question, user, fileCount: 1 },
      () => screen.getByRole('checkbox', { name: 'Messages' }),
    ],
  ])('opens with the focus on %s', async (_case, dialog, inputs, control) => {
    TestBed.configureTestingModule({
      providers: [provideI18nTesting(['common', 'serverAdmin'])],
    });
    const asking = askInDialog$(
      TestBed.inject(TrnSurfaceService),
      dialog,
      inputs,
      NEVER,
    ).subscribe();

    await waitFor(() => expect(control()).toHaveFocus());

    asking.unsubscribe();
    TestBed.inject(TrnSurfaceService).closeAll();
  });
});
