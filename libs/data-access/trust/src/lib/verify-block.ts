import type { TrustHealthSnapshot } from './trust-health.service';

/** What stands where Verify would be: a reason, and the trust flow that fixes it, if any. */
export interface VerifyBlock {
  /** A `common` key. */
  readonly reasonKey: `verifyBlock.${string}.reason`;
  readonly action: {
    /** A `common` key. */
    readonly labelKey: `verifyBlock.${string}.action`;
    readonly flow: 'setup' | 'unlock' | 'verify';
  } | null;
}

const ENTER_RECOVERY_KEY: VerifyBlock = {
  reasonKey: 'verifyBlock.enterRecoveryKey.reason',
  action: { labelKey: 'verifyBlock.enterRecoveryKey.action', flow: 'unlock' },
};
const VERIFY_THIS_DEVICE: VerifyBlock = {
  reasonKey: 'verifyBlock.verifyThisDevice.reason',
  action: { labelKey: 'verifyBlock.verifyThisDevice.action', flow: 'verify' },
};
const SET_UP_ENCRYPTION: VerifyBlock = {
  reasonKey: 'verifyBlock.setUpEncryption.reason',
  action: { labelKey: 'verifyBlock.setUpEncryption.action', flow: 'setup' },
};
// No action: the only one this device could offer is replacing the identity.
const KEYS_ON_ANOTHER_DEVICE: VerifyBlock = {
  reasonKey: 'verifyBlock.keysOnAnotherDevice.reason',
  action: null,
};

/**
 * Why a device without its user-signing key cannot verify people, and the existing flow
 * that brings the key here. With recovery (`ready` included: secret storage counts as
 * ready without the keys being on this device) that is the recovery key, unless recovery
 * does not hold the keys: then the key would be refused, and only another device helps.
 */
export function deriveVerifyBlock(
  snapshot: Pick<
    TrustHealthSnapshot,
    'status' | 'thisDeviceVerified' | 'identityElsewhere' | 'recoveryHoldsKeys'
  >,
): VerifyBlock {
  switch (snapshot.status) {
    case 'ready':
    case 'needs-recovery':
      if (snapshot.recoveryHoldsKeys) {
        return ENTER_RECOVERY_KEY;
      }
      return snapshot.thisDeviceVerified
        ? KEYS_ON_ANOTHER_DEVICE
        : VERIFY_THIS_DEVICE;
    case 'needs-verification':
      return VERIFY_THIS_DEVICE;
    case 'needs-setup':
      return snapshot.thisDeviceVerified && snapshot.identityElsewhere
        ? KEYS_ON_ANOTHER_DEVICE
        : SET_UP_ENCRYPTION;
  }
}
