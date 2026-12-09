import { TestBed } from '@angular/core/testing';
import { TranslocoService } from '@jsverse/transloco';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TrnAlertService } from '@trinity/components/overlay';
import type { InstallationResetOutcome } from '@trinity/data-access/accounts';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { firstValueFrom, of } from 'rxjs';
import {
  CLEAR_DATA_CONFIRMATION_WORD,
  clearDataMessage as clearDataMessageIn,
  clearDataMistypedMessage,
  confirmClearDataIntent as confirmClearDataIntentIn,
  installationResetFailureMessage as installationResetFailureKey,
  signedInWarning as signedInWarningIn,
} from './clear-all-data';
import type { AuthMessage } from '../auth-message';

const alertWith = (typed: string | null) =>
  ({ prompt$: vi.fn(() => of(typed)) }) as unknown as TrnAlertService;

let transloco: TranslocoService;
beforeEach(() => {
  TestBed.configureTestingModule({
    providers: [provideI18nTesting(['common', 'auth'])],
  });
  transloco = TestBed.inject(TranslocoService);
});

const text = (message: AuthMessage | null) =>
  message &&
  ('text' in message
    ? message.text
    : transloco.translate(message.key, message.params));
const signedInWarning = (userIds: readonly string[] | null) =>
  signedInWarningIn(transloco, userIds);
const clearDataMessage = (userIds: readonly string[] | null) =>
  clearDataMessageIn(transloco, userIds);
const confirmClearDataIntent = (
  alert: TrnAlertService,
  userIds: readonly string[] | null,
) => confirmClearDataIntentIn(alert, transloco, userIds);
const installationResetFailureMessage = (outcome: InstallationResetOutcome) =>
  text(installationResetFailureKey(outcome));

describe('clear-all-data copy', () => {
  it('asks for RESET TRINITY', () => {
    // That it must DIFFER from the encryption-reset flow's word is a cross-library
    // invariant — feature libs may not import each other — so it is asserted in
    // scripts/confirmation-words.spec.mjs, which can read both modules.
    expect(CLEAR_DATA_CONFIRMATION_WORD).toBe('RESET TRINITY');
  });

  it('leads with the permanent loss and ends with what survives', () => {
    const CLEAR_DATA_CONSEQUENCES = transloco.translate(
      'auth.erase.consequences',
    );
    const paragraphs = CLEAR_DATA_CONSEQUENCES.split('\n\n');

    expect(paragraphs).toHaveLength(4);
    expect(paragraphs[0]).toMatch(/permanently unreadable/i);
    // The service worker is unregistered, so the next load comes from the network — and
    // the person most likely to erase is the one whose app is broken, possibly offline.
    expect(CLEAR_DATA_CONSEQUENCES).toMatch(/online to use it again/i);
    expect(CLEAR_DATA_CONSEQUENCES).toMatch(/push registrations/i);
    expect(CLEAR_DATA_CONSEQUENCES).toMatch(/identity provider/i);
    expect(CLEAR_DATA_CONSEQUENCES).toMatch(/service workers/i);
    expect(CLEAR_DATA_CONSEQUENCES).toMatch(/offline PWA caches/i);
    // Someone doing this while panicking needs to know their conversations are not deleted.
    expect(paragraphs[3]).toMatch(/Nothing on the server is deleted/i);
  });

  it('warns about accounts it could not enumerate, rather than staying silent', () => {
    // null = the registry could not be read, which is one of the wedged states this
    // feature targets. Silence there is indistinguishable from "nothing is signed in".
    expect(signedInWarning(null)).toMatch(
      /Any accounts signed in on this device/,
    );
    expect(clearDataMessage(null)).toMatch(/will be signed out here/);
  });

  it('never claims to sign the user out everywhere', () => {
    // The server call is best-effort behind a short budget and may not happen at all — this
    // button's whole reason for existing is that the homeserver may be unreachable.
    const message = clearDataMessage(['@a:hs']);

    expect(message).not.toMatch(/everywhere/i);
    expect(message).toMatch(/may still be listed on your homeserver/i);
  });

  it('names every signed-in account, because /login?add is reachable while they are live', () => {
    expect(signedInWarning(['@a:hs', '@b:hs'])).toContain('@a:hs');
    expect(signedInWarning(['@a:hs', '@b:hs'])).toContain('@b:hs');
    expect(signedInWarning(['@a:hs', '@b:hs'])).toMatch(/2 accounts/);
    expect(signedInWarning(['@a:hs'])).toMatch(/This account is signed in/);
  });

  it('says nothing about accounts when none are signed in', () => {
    // The common wedged case — cannot sign in at all. A warning about "0 accounts" would
    // be noise on the one path where the reset is least frightening.
    expect(signedInWarning([])).toBe('');
    expect(clearDataMessage([])).not.toMatch(/signed in on this device/);
  });

  it('tells a mistyper exactly what to type, naming the same word', () => {
    const CLEAR_DATA_MISTYPED_MESSAGE = text(clearDataMistypedMessage());
    // Only ever asserted through login.page.spec's regex until now, so the message and the
    // word it must quote could drift apart — leaving someone who fat-fingered it reading
    // instructions for a word the gate no longer accepts.
    expect(CLEAR_DATA_MISTYPED_MESSAGE).toContain(CLEAR_DATA_CONFIRMATION_WORD);
    expect(CLEAR_DATA_MISTYPED_MESSAGE).toMatch(/Nothing was erased/);
  });

  it('always asks for the word', () => {
    expect(clearDataMessage([])).toMatch(/Type RESET TRINITY to confirm/);
    expect(clearDataMessage(['@a:hs'])).toMatch(
      /Type RESET TRINITY to confirm/,
    );
  });
});

describe('confirmClearDataIntent', () => {
  it('accepts the word regardless of case or surrounding space', async () => {
    await expect(
      firstValueFrom(confirmClearDataIntent(alertWith('  reset trinity '), [])),
    ).resolves.toBe('confirmed');
  });

  it('treats the OTHER flow’s word as a mistype, not a confirmation', async () => {
    await expect(
      firstValueFrom(confirmClearDataIntent(alertWith('RESET'), [])),
    ).resolves.toBe('mistyped');
  });

  it('distinguishes cancelling from mistyping', async () => {
    // They mean different things to the user: one needs an explanation, the other needs
    // silence. Collapsing them would either nag someone who changed their mind or leave
    // someone who fat-fingered it staring at a button that appears broken.
    await expect(
      firstValueFrom(confirmClearDataIntent(alertWith(null), [])),
    ).resolves.toBe('cancelled');
    await expect(
      firstValueFrom(confirmClearDataIntent(alertWith(''), [])),
    ).resolves.toBe('mistyped');
  });

  it('asks destructively, with the accounts named in the body', async () => {
    const alert = alertWith('RESET TRINITY');

    await firstValueFrom(confirmClearDataIntent(alert, ['@a:hs']));

    expect(alert.prompt$).toHaveBeenCalledWith(
      expect.objectContaining({
        header: 'Erase all Trinity data',
        variant: 'danger',
        confirmText: 'Erase everything',
        message: expect.stringContaining('@a:hs'),
      }),
    );
  });
});

describe('installationResetFailureMessage', () => {
  const issue = (recovery: 'retry' | 'restart-application') =>
    ({ scope: 'indexed-db', recovery }) as never;

  it('is null when the reset finished, so the caller restarts', () => {
    expect(installationResetFailureMessage({ kind: 'ready' })).toBeNull();
  });

  it('asks to try again when another account change holds the runtime', () => {
    expect(
      installationResetFailureMessage({
        kind: 'transition-in-progress',
        operation: 'sign-out' as never,
      }),
    ).toBe('Another account change is still in progress. Try again.');
  });

  it('says cleanup is still running when the outcome is uncertain', () => {
    expect(
      installationResetFailureMessage({
        kind: 'uncertain-cleanup',
        issues: [],
        pending: [],
      }),
    ).toMatch(/still running.*try again to check the same attempt/i);
  });

  it('asks for a restart only when some residue needs one', () => {
    expect(
      installationResetFailureMessage({
        kind: 'partial-cleanup',
        issues: [issue('retry'), issue('restart-application')],
      }),
    ).toBe(
      'Some cleanup could not be completed. Restart Trinity before trying again.',
    );
    expect(
      installationResetFailureMessage({
        kind: 'partial-cleanup',
        issues: [issue('retry')],
      }),
    ).toBe(
      'Some cleanup could not be completed. Try again to retry only the remaining safe work.',
    );
  });
});
