import { TrnDialogRef } from '@trinity/components/overlay';
import type { AdminUser } from '@trinity/data-access/server-admin';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { fireEvent, render, screen } from '@trinity/testing';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { accountQuestion } from '../shared/account-question';
import { RemoveContentDialogComponent } from './remove-content-dialog.component';

const ID = '@deals:one.example';
const MISMATCH = "That doesn't match their user ID.";
const NOTHING = 'Choose messages, files or both.';

const USER: AdminUser = {
  userId: ID,
  displayName: 'Crypto Deals',
  avatarMxc: null,
  admin: false,
  deactivated: false,
  locked: false,
  suspended: false,
  createdAt: null,
  bridgeId: null,
  manageable: 'yes',
};

async function openDialog(fileCount: number | null = 37) {
  const close = vi.fn();
  const view = await render(RemoveContentDialogComponent, {
    inputs: {
      question: {
        header: 'Remove what Crypto Deals posted?',
        message: "This can't be undone.",
        confirmText: 'Remove',
      },
      user: USER,
      fileCount,
    },
    providers: [
      provideI18nTesting(['common', 'serverAdmin']),
      { provide: TrnDialogRef, useValue: { close, closed: of(undefined) } },
    ],
  });
  const settle = () => view.fixture.whenStable();
  return {
    close,
    settle,
    confirm: async (typed = ID) => {
      fireEvent.input(field(), { target: { value: typed } });
      screen.getByRole('button', { name: 'Remove' }).click();
      await settle();
    },
  };
}

const field = () => screen.getByRole<HTMLInputElement>('textbox');
const messages = () => screen.getByRole('checkbox', { name: 'Messages' });
const files = () => screen.getByRole('checkbox', { name: 'Files' });

describe('RemoveContentDialogComponent', () => {
  it('asks about the user, for their ID, and says what each box removes', async () => {
    await openDialog();

    expect(
      screen.getByRole('heading', { name: 'Remove what Crypto Deals posted?' }),
    ).toBeVisible();
    expect(screen.getByText("This can't be undone.")).toBeVisible();
    expect(field()).toHaveAccessibleName(`To go on, type their user ID: ${ID}`);
    expect(messages()).toHaveAccessibleDescription(
      'In the rooms your server still lists for them, including ones they left, up to their newest 10,000 in each. Their name and picture go from those rooms too. Reactions stay, and so do stickers and polls in unencrypted rooms.',
    );
    expect(files()).toHaveAccessibleDescription(
      '37 files they uploaded, including any profile picture. Other servers may keep copies.',
    );
  });

  it('closes with both, on until one is turned off', async () => {
    const { close, confirm } = await openDialog();
    expect(messages()).toBeChecked();
    expect(files()).toBeChecked();

    await confirm();
    expect(close).toHaveBeenLastCalledWith({ messages: true, files: true });

    messages().click();
    await confirm();
    expect(close).toHaveBeenLastCalledWith({ messages: false, files: true });

    messages().click();
    files().click();
    await confirm();
    expect(close).toHaveBeenLastCalledWith({ messages: true, files: false });
  });

  it('leaves files out when they have uploaded none', async () => {
    const { close, confirm } = await openDialog(0);

    expect(files()).not.toBeChecked();
    expect(files()).toBeDisabled();
    expect(files()).toHaveAccessibleDescription('They have uploaded no files.');

    await confirm();
    expect(close).toHaveBeenCalledExactlyOnceWith({
      messages: true,
      files: false,
    });
  });

  it('offers the files without a number when they could not be counted', async () => {
    const { close, confirm } = await openDialog(null);

    expect(files()).toBeChecked();
    expect(files()).toHaveAccessibleDescription(
      'The files they uploaded, including any profile picture. Other servers may keep copies.',
    );

    await confirm();
    expect(close).toHaveBeenCalledExactlyOnceWith({
      messages: true,
      files: true,
    });
  });

  it.each([
    ['nothing', ''],
    ['their name', 'Crypto Deals'],
    ['a space after the ID', `${ID} `],
  ])('stays open for %s', async (_case, typed) => {
    const { close, confirm } = await openDialog();

    await confirm(typed);

    expect(close).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(MISMATCH);
    expect(field()).toHaveAccessibleDescription(MISMATCH);
    expect(field()).toHaveAttribute('aria-invalid', 'true');
    expect(field()).toHaveFocus();
  });

  it('does not complain before Remove is pressed', async () => {
    const { settle } = await openDialog();

    fireEvent.input(field(), { target: { value: '@dea' } });
    fireEvent.blur(field());
    messages().click();
    files().click();
    await settle();

    expect(screen.queryByRole('alert')).toBeNull();
    expect(field()).not.toHaveAttribute('aria-invalid');
  });

  it.each([37, 0])(
    'stays open with neither box on, with %s files',
    async (fileCount) => {
      const { close, confirm, settle } = await openDialog(fileCount);
      messages().click();
      if (fileCount > 0) files().click();

      await confirm();

      expect(close).not.toHaveBeenCalled();
      expect(screen.getByRole('alert')).toHaveTextContent(NOTHING);
      for (const box of [messages(), files()]) {
        expect(box).toHaveAttribute('aria-invalid', 'true');
        expect(box).toHaveAccessibleDescription(
          expect.stringMatching(new RegExp(`\\S ${NOTHING}$`)),
        );
      }

      messages().click();
      await settle();

      for (const box of [messages(), files()]) {
        expect(box).not.toHaveAttribute('aria-invalid');
        expect(box).not.toHaveAccessibleDescription(
          expect.stringContaining(NOTHING),
        );
      }
    },
  );

  it('closes without a choice when it is cancelled', async () => {
    const { close } = await openDialog();

    screen.getByRole('button', { name: 'Cancel' }).click();

    expect(close).toHaveBeenCalledExactlyOnceWith();
  });
});

describe('the question to remove what a user posted', () => {
  const lines = (user: Partial<AdminUser> = {}) =>
    accountQuestion((key) => key, 'removeContent', {
      ...USER,
      ...user,
    }).message.split('\n\n');
  const MESSAGE = 'serverAdmin.question.removeContent.message';
  const CAN_POST = 'serverAdmin.warning.canStillPost';
  const SUSPENDED = 'serverAdmin.warning.suspendedRemoval';

  it.each([false, null])(
    'warns that they can still post with suspended: %s, without their ID',
    (suspended) => {
      expect(lines({ suspended })).toEqual([MESSAGE, CAN_POST]);
    },
  );

  it.each([false, true])(
    'warns that a suspension can get in the way, with locked: %s',
    (locked) => {
      expect(lines({ suspended: true, locked })).toEqual([MESSAGE, SUSPENDED]);
    },
  );

  it.each<[string, Partial<AdminUser>]>([
    ['locked', { locked: true }],
    ['deactivated', { deactivated: true }],
    ['deactivated while suspended', { deactivated: true, suspended: true }],
  ])('warns of neither for a user who is %s', (_case, user) => {
    expect(lines(user)).toEqual([MESSAGE]);
  });

  it('keeps that warning to the removal', () => {
    const { message } = accountQuestion((key) => key, 'lock', {
      ...USER,
      suspended: true,
    });
    expect(message).not.toContain(SUSPENDED);
  });

  it('keeps the warnings about an admin and a bridge', () => {
    expect(lines({ admin: true, bridgeId: 'irc' })).toEqual([
      MESSAGE,
      CAN_POST,
      'serverAdmin.warning.admin',
      'serverAdmin.warning.bridge',
    ]);
  });
});
