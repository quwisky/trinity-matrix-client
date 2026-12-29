import { TrnDialogRef } from '@trinity/components/overlay';
import type { AdminRoom } from '@trinity/data-access/server-admin';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { fireEvent, render, screen } from '@trinity/testing';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { DeleteRoomDialogComponent } from './delete-room-dialog.component';

const COINS = '!coins:one.example';
const NAME = 'Free coins 4 u';

async function openDialog(room: Partial<AdminRoom> = {}) {
  const close = vi.fn();
  const view = await render(DeleteRoomDialogComponent, {
    inputs: {
      room: {
        roomId: COINS,
        name: NAME,
        alias: '#coins:one.example',
        members: 312,
        encrypted: false,
        avatarMxc: null,
        creator: null,
        version: null,
        joinRule: null,
        localMembers: 9,
        blocked: false,
        ...room,
      },
      server: 'one.example',
    },
    providers: [
      provideI18nTesting(['common', 'serverAdmin']),
      { provide: TrnDialogRef, useValue: { close, closed: of(undefined) } },
    ],
  });
  return {
    close,
    confirm: async (typed: string) => {
      fireEvent.input(field(), { target: { value: typed } });
      screen.getByRole('button', { name: 'Delete room' }).click();
      await view.fixture.whenStable();
    },
    settle: () => view.fixture.whenStable(),
  };
}

const field = () => screen.getByRole<HTMLInputElement>('textbox');
const block = () =>
  screen.getByRole('checkbox', { name: 'Block it from being joined again' });

describe('DeleteRoomDialogComponent', () => {
  it('names the room, by its ID too, and says what goes and what stays', async () => {
    await openDialog();

    expect(
      screen.getByRole('heading', {
        name: 'Delete “Free coins 4 u” from one.example?',
      }),
    ).toBeVisible();
    expect(screen.getByText(/This removes/).textContent?.trim()).toBe(
      `The room's ID: ${COINS}\n\nThis removes 9 people on one.example from the room and deletes the server's copy, along with any reports about its messages. People on other servers keep theirs. This can't be undone.`,
    );
    expect(field()).toHaveAccessibleName(
      "Type “Free coins 4 u” or the room's ID to confirm.",
    );
  });

  it('counts one person as one', async () => {
    await openDialog({ localMembers: 1 });

    expect(screen.getByText(/This removes 1 person on/)).toBeVisible();
  });

  it('closes with the choice to block, on until it is turned off', async () => {
    const { close, confirm } = await openDialog();
    expect(block()).toBeChecked();

    await confirm(NAME);
    expect(close).toHaveBeenLastCalledWith({ block: true });

    block().click();
    await confirm(NAME);
    expect(close).toHaveBeenLastCalledWith({ block: false });
  });

  it.each([
    ['nothing', ''],
    ['another case', 'free coins 4 u'],
    ['a space after it', `${NAME} `],
    ['its address', '#coins:one.example'],
  ])('stays open for %s', async (_case, typed) => {
    const { close, confirm } = await openDialog();

    await confirm(typed);

    expect(close).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(
      "That doesn't match the room's name.",
    );
    expect(field()).toHaveAccessibleDescription(
      "That doesn't match the room's name.",
    );
    expect(field()).toHaveFocus();
  });

  it('does not complain before Delete is pressed', async () => {
    const { settle } = await openDialog();

    fireEvent.blur(field());
    await settle();

    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each(['Free\u200bcoins ', '\u202eFree coins', NAME])(
    'takes the ID in place of a name that may be impossible to type: %j',
    async (name) => {
      const { close, confirm } = await openDialog({ name });

      await confirm(COINS);

      expect(close).toHaveBeenCalledOnce();
    },
  );

  it('asks for the ID of a room without a name', async () => {
    const { close, confirm } = await openDialog({ name: null });
    expect(
      screen.getByRole('heading', {
        name: `Delete “${COINS}” from one.example?`,
      }),
    ).toBeVisible();
    expect(screen.queryByText(/The room's ID/)).toBeNull();
    expect(field()).toHaveAccessibleName(`Type “${COINS}” to confirm.`);

    await confirm('#coins:one.example');
    expect(screen.getByRole('alert')).toHaveTextContent(
      "That doesn't match the room's ID.",
    );
    expect(close).not.toHaveBeenCalled();

    await confirm(COINS);
    expect(close).toHaveBeenCalledExactlyOnceWith({ block: true });
  });

  it('closes without a choice when it is cancelled', async () => {
    const { close } = await openDialog();

    screen.getByRole('button', { name: 'Cancel' }).click();

    expect(close).toHaveBeenCalledExactlyOnceWith();
  });
});
