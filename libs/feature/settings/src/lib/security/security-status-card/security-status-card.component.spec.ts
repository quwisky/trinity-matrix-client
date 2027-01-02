import { fireEvent, render, screen } from '@trinity/testing';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { describe, expect, it, vi } from 'vitest';
import type { SecurityCard, SecurityCardName } from '../security-status';
import { SecurityStatusCardComponent } from './security-status-card.component';

const CARDS: readonly (readonly [
  SecurityCardName,
  Pick<SecurityCard, 'look' | 'action'>,
  title: string,
  body: string,
  button: readonly [label: string, testId: string] | null,
])[] = [
  [
    'protected',
    { look: 'ok', action: null },
    'Your messages are protected',
    'They are encrypted, and your recovery key opens them on a new device.',
    null,
  ],
  [
    'protectedHere',
    { look: 'ok', action: null },
    'Your messages are protected',
    'They are encrypted on this device.',
    null,
  ],
  [
    'noBackup',
    { look: 'attention', action: 'save-keys' },
    'Your message keys aren’t backed up',
    'Save them to a file, so you can still read your messages on a new device.',
    ['Save keys to a file', 'security-save-keys'],
  ],
  [
    'needsSetup',
    { look: 'attention', action: 'set-up' },
    'Protect your messages',
    'Set up recovery, so you can still read your encrypted messages if you lose this device.',
    ['Set up recovery', 'security-setup'],
  ],
  [
    'setupElsewhere',
    { look: 'attention', action: null },
    'Finish on your other device',
    'This device is verified, but it can’t set up recovery. Do that on the device where you first set up encryption.',
    null,
  ],
  [
    'needsRecovery',
    { look: 'attention', action: 'unlock' },
    'Finish setting up this device',
    'Enter your recovery key to read your older encrypted messages here.',
    ['Enter recovery key', 'security-unlock'],
  ],
  [
    'needsVerification',
    { look: 'attention', action: 'verify' },
    'Verify this device',
    'Your account is already protected on another device. Verify this one with it to read and send encrypted messages here.',
    ['Verify with another device', 'security-verify-device'],
  ],
  [
    'unavailable',
    { look: 'unknown', action: null },
    'Can’t check right now',
    'The status of your encryption isn’t available.',
    null,
  ],
  [
    'stale',
    { look: 'unknown', action: null },
    'Can’t check right now',
    'The last known status may be outdated.',
    null,
  ],
];

const NO_BACKUP: SecurityCard = {
  name: 'noBackup',
  look: 'attention',
  action: 'save-keys',
};

async function setup(card: SecurityCard, busy = false) {
  const pressed = vi.fn();
  const view = await render(SecurityStatusCardComponent, {
    inputs: { card, busy },
    on: { pressed },
    providers: [provideI18nTesting(['common', 'settings'])],
  });
  return { ...view, pressed };
}

describe('SecurityStatusCardComponent', () => {
  it.each(CARDS)(
    'says where %s stands and offers only its action',
    async (name, rest, title, body, button) => {
      await setup({ name, ...rest });

      expect(
        screen.getByRole('heading', { level: 2, name: title }),
      ).toBeTruthy();
      expect(screen.getByText(body)).toBeTruthy();
      expect(
        screen
          .queryAllByRole('button')
          .map((b) => [b.textContent?.trim(), b.dataset['testid']]),
      ).toEqual(button ? [button] : []);
    },
  );

  it('reports the pressed action', async () => {
    const { pressed } = await setup(NO_BACKUP);

    fireEvent.click(screen.getByTestId('security-save-keys'));

    expect(pressed).toHaveBeenCalledExactlyOnceWith('save-keys');
  });

  it('keeps Save keys from being pressed while a file is being written', async () => {
    const { pressed } = await setup(NO_BACKUP, true);
    const button = screen.getByTestId('security-save-keys');

    fireEvent.click(button);

    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(pressed).not.toHaveBeenCalled();
  });

  it.each([
    ['needsSetup', 'set-up'],
    ['needsRecovery', 'unlock'],
    ['needsVerification', 'verify'],
  ] as const)(
    'lets %s be pressed while a file is being written',
    async (name, action) => {
      const { pressed } = await setup(
        { name, look: 'attention', action },
        true,
      );
      const button = screen.getByRole('button');

      fireEvent.click(button);

      expect(button.getAttribute('aria-disabled')).toBeNull();
      expect(pressed).toHaveBeenCalledExactlyOnceWith(action);
    },
  );

  it('says nothing on opening and announces a later change once', async () => {
    const { fixture } = await setup(NO_BACKUP);
    const status = screen.getByRole('status');
    expect(status.textContent?.trim()).toBe('');

    fixture.componentRef.setInput('card', { ...NO_BACKUP });
    await fixture.whenStable();
    expect(status.textContent?.trim()).toBe('');

    fixture.componentRef.setInput('card', {
      name: 'stale',
      look: 'unknown',
      action: null,
    });
    await fixture.whenStable();
    expect(status.textContent?.trim()).toBe(
      'Can’t check right now. The last known status may be outdated.',
    );
    expect(screen.getAllByRole('status')).toHaveLength(1);
  });
});
