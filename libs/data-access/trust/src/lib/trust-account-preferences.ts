import type {
  PreferenceDescriptor,
  PreferenceValue,
} from '@trinity/runtime/preferences';
import {
  DEHYDRATION_KEY_OWED_PREFERENCE,
  REHYDRATION_UNFINISHED_PREFERENCE,
} from './trust-dehydration';
import { DEVICE_CONFIRMATION_PREFERENCE } from './trust-device-confirmation.service';
import { SLOT_FORECAST_PREFERENCE } from './trust-slot-forecast';

/** Trust's account-scoped device preferences, which a deleted account forgets. */
export const TRUST_ACCOUNT_PREFERENCES: readonly PreferenceDescriptor<PreferenceValue>[] =
  [
    DEVICE_CONFIRMATION_PREFERENCE,
    SLOT_FORECAST_PREFERENCE,
    REHYDRATION_UNFINISHED_PREFERENCE,
    DEHYDRATION_KEY_OWED_PREFERENCE,
  ];
