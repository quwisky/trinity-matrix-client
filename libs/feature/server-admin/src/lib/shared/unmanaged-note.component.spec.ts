import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { render, screen } from '@trinity/testing';
import { describe, expect, it, vi } from 'vitest';
import { UnmanagedNoteComponent } from './unmanaged-note.component';

const renderNote = (inputs: { readonly canRetry?: boolean } = {}) => {
  const retry = vi.fn();
  return render(UnmanagedNoteComponent, {
    inputs,
    on: { retry },
    providers: [provideI18nTesting(['serverAdmin'])],
  }).then(() => retry);
};

describe('UnmanagedNoteComponent', () => {
  it('says why, without a button that could not help', async () => {
    await renderNote();

    expect(screen.getByTestId('server-admin-unmanaged')).toHaveTextContent(
      "Accounts and sign-up codes can't be managed here Trinity can't reach the admin interface of your server's sign-in service. It is turned off unless the server's owner turned it on.",
    );
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('asks to try again where that is possible', async () => {
    const retry = await renderNote({ canRetry: true });

    screen.getByRole('button', { name: 'Try again' }).click();

    expect(retry).toHaveBeenCalledOnce();
  });
});
