import { describe, expect, it } from 'vitest';
import {
  keyBackupHelp,
  resetRow,
  securityCard,
  verificationRow,
  type SecurityState,
} from './security-status';

function state(overrides: Partial<SecurityState> = {}): SecurityState {
  return {
    status: 'ready',
    setupElsewhere: false,
    keyBackupActive: true,
    deviceVerified: true,
    stale: false,
    ...overrides,
  };
}

const STATUSES = [
  'unknown',
  'ready',
  'needs-setup',
  'needs-recovery',
  'needs-verification',
] as const satisfies readonly SecurityState['status'][];

describe('securityCard', () => {
  it.each([
    ['ready', false, true, false, 'protected', 'ok', null],
    ['ready', false, false, false, 'noBackup', 'attention', 'save-keys'],
    ['ready', false, null, false, 'protectedHere', 'ok', null],
    ['needs-setup', false, false, false, 'needsSetup', 'attention', 'set-up'],
    ['needs-setup', true, false, false, 'setupElsewhere', 'attention', null],
    [
      'needs-recovery',
      false,
      false,
      false,
      'needsRecovery',
      'attention',
      'unlock',
    ],
    [
      'needs-verification',
      false,
      false,
      false,
      'needsVerification',
      'attention',
      'verify',
    ],
    ['unknown', false, null, false, 'unavailable', 'unknown', null],
    ['unknown', false, null, true, 'stale', 'unknown', null],
  ] as const)(
    'shows %s (elsewhere %s, backup %s, stale %s) as %s',
    (status, setupElsewhere, keyBackupActive, stale, name, look, action) => {
      expect(
        securityCard(state({ status, setupElsewhere, keyBackupActive, stale })),
      ).toEqual({
        name,
        look,
        action,
      });
    },
  );

  it.each(STATUSES)(
    'never offers set-up when the identity is on another device (%s)',
    (status) => {
      const card = securityCard(state({ status, setupElsewhere: true }));

      expect(card.action).not.toBe('set-up');
    },
  );

  it('never offers set-up while the status needs verification', () => {
    expect(
      securityCard(state({ status: 'needs-verification' })).action,
    ).not.toBe('set-up');
  });

  it('offers no action while the status is unknown', () => {
    for (const keyBackupActive of [true, false, null]) {
      for (const stale of [true, false]) {
        expect(
          securityCard(state({ status: 'unknown', keyBackupActive, stale }))
            .action,
        ).toBeNull();
      }
    }
  });
});

describe('verificationRow', () => {
  it.each([
    ['ready', true, 'verified'],
    ['ready', false, 'not-verified'],
    ['ready', null, 'unavailable'],
    ['needs-setup', false, 'not-verified'],
    ['needs-verification', false, 'not-verified'],
    ['needs-recovery', false, 'alternative'],
    ['needs-recovery', true, 'verified'],
  ] as const)(
    'shows status %s with device verified %s as %s',
    (status, deviceVerified, row) => {
      expect(verificationRow(state({ status, deviceVerified }))).toBe(row);
    },
  );

  it.each([true, false, null])(
    'shows unavailable while the status is unknown (device verified %s)',
    (deviceVerified) => {
      expect(
        verificationRow(state({ status: 'unknown', deviceVerified })),
      ).toBe('unavailable');
    },
  );
});

describe('keyBackupHelp', () => {
  it.each([
    ['needs-setup', false, 'setUp'],
    ['needs-setup', true, 'elsewhere'],
    ['needs-verification', false, 'elsewhere'],
    ['needs-recovery', false, 'unlock'],
    ['ready', false, 'saveKeys'],
  ] as const)(
    'helps a status %s with setup elsewhere %s with %s',
    (status, setupElsewhere, help) => {
      expect(
        keyBackupHelp(
          state({ status, setupElsewhere, keyBackupActive: false }),
        ),
      ).toBe(help);
    },
  );

  it.each([true, null])(
    'offers nothing while key backup is %s',
    (keyBackupActive) => {
      expect(
        keyBackupHelp(state({ status: 'needs-setup', keyBackupActive })),
      ).toBeNull();
    },
  );

  it.each(STATUSES)(
    'never offers set-up recovery when the identity is elsewhere (%s)',
    (status) => {
      const help = keyBackupHelp(
        state({ status, setupElsewhere: true, keyBackupActive: false }),
      );

      expect(help).not.toBe('setUp');
    },
  );

  it('offers nothing while the status is unknown', () => {
    expect(
      keyBackupHelp(state({ status: 'unknown', keyBackupActive: false })),
    ).toBeNull();
  });
});

describe('resetRow', () => {
  it.each([
    ['ready', 'lost-key'],
    ['needs-recovery', 'lost-key'],
    ['needs-setup', 'identity'],
    ['needs-verification', 'identity'],
    ['unknown', null],
  ] as const)('shows status %s as %s', (status, row) => {
    expect(resetRow(status)).toBe(row);
  });
});
