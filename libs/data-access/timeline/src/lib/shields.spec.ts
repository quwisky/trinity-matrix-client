import { MatrixEvent, type Room } from 'matrix-js-sdk';
import {
  EventShieldColour,
  EventShieldReason,
  UserVerificationStatus,
} from 'matrix-js-sdk/lib/crypto-api';
import { type CryptoBackend } from 'matrix-js-sdk/lib/common-crypto/CryptoBackend';
import { type MessageShield } from './message-presentation';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { holdKeysAtOwnReset } from '@trinity/util/matrix';
import { describe, expect, it, vi } from 'vitest';
import {
  resolveShieldsInto,
  shieldCopy,
  shieldKey,
  shieldSubject,
  toShield,
  TrustRechecks,
  unencryptedShieldFor,
} from './shields';

/** An encrypted event; only getId/isDecryptionFailure are read by the resolver. */
function event(
  id: string,
  decryptionFailure = false,
  decrypted = false,
): MatrixEvent {
  return {
    getId: () => id,
    isDecryptionFailure: () => decryptionFailure,
    getClearContent: () => (decrypted ? {} : null),
  } as unknown as MatrixEvent;
}

const NOT_STALE = { force: false, isStale: () => false };

/** A shield literal; `explanation` rides along with `reason` from the same code. */
function shield(level: 'grey' | 'red', name: string): MessageShield {
  return {
    level,
    reasonKey: `timeline.shield.${name}.reason`,
    explanationKey: `timeline.shield.${name}.explanation`,
  };
}

describe('shieldKey', () => {
  it('fingerprints a shield and distinguishes none from any', () => {
    expect(shieldKey(null)).toBe('');
    expect(shieldKey(shield('red', 'why'))).toBe(
      'red:timeline.shield.why.reason',
    );
    // Level and reason both participate, so a change in either re-projects.
    expect(shieldKey(shield('grey', 'why'))).not.toBe(
      shieldKey(shield('red', 'why')),
    );
  });
});

/**
 * Reason codes that deliberately have no wording of their own, by numeric value so this
 * file needn't name a deprecated constant:
 *   0 UNKNOWN               — is the fallback, by definition
 *   5 MISMATCHED_SENDER_KEY — deprecated; unused since matrix-sdk-crypto landed in v37
 *   6 SENT_IN_CLEAR         — deprecated; per the SDK, "has never been used"
 */
const FALLBACK_REASONS = new Set<number>([0, 5, 6]);

/** Every reason the SDK still emits, read off the enum so an SDK upgrade that adds one
 *  fails the coverage test below instead of silently landing on the generic wording. */
const LIVE_REASONS = Object.values(EventShieldReason).filter(
  (value): value is EventShieldReason =>
    typeof value === 'number' && !FALLBACK_REASONS.has(value),
);

describe('shield wording', () => {
  // The icon and its one-line reason say something is off; the explanation says what it
  // means. Both need to be specific for every reason — including the null/unknown case,
  // which is what the fail-closed path renders.
  const ALL: (EventShieldReason | null)[] = [...LIVE_REASONS, null];
  const english = JSON.parse(
    readFileSync(
      join(
        import.meta.dirname,
        '../../../../../apps/trinity/src/assets/i18n/timeline/en.json',
      ),
      'utf8',
    ),
  ) as { shield: Record<string, Record<string, string>> };
  const text = (key: string): string => {
    const [, , name, part] = key.split('.');
    return english.shield[name][part];
  };
  const reasonText = (reason: EventShieldReason | null) =>
    text(shieldCopy(reason).reasonKey);
  const explanationText = (reason: EventShieldReason | null) =>
    text(shieldCopy(reason).explanationKey);

  it('covers every reason the SDK still emits', () => {
    // Guards an SDK upgrade: a new reason code lands on the generic fallback until
    // someone writes copy for it, and this is what says so.
    expect(LIVE_REASONS).toHaveLength(6);

    for (const reason of LIVE_REASONS) {
      expect(reasonText(reason)).not.toBe(reasonText(null));
      expect(explanationText(reason)).not.toBe(explanationText(null));
    }
  });

  it('explains every reason distinctly', () => {
    const texts = ALL.map((reason) => explanationText(reason));

    for (const text of texts) {
      expect(text.length).toBeGreaterThan(20);
    }
    expect(new Set(texts).size).toBe(ALL.length);
    expect(new Set(ALL.map((r) => reasonText(r))).size).toBe(ALL.length);
  });

  // A shield means "we could not confirm who sent this", never "someone else read it" —
  // overstating that would frighten users away from a room that is working correctly.
  it('never claims the message was intercepted or exposed', () => {
    for (const reason of ALL) {
      expect(explanationText(reason)).not.toMatch(
        /intercept|read by|eavesdrop|compromised|leaked/i,
      );
    }
  });

  // The two most serious codes accuse someone of something, so they must say what to do
  // rather than leave the reader with a bare warning.
  it('tells the reader what to do about an identity change', () => {
    expect(explanationText(EventShieldReason.VERIFICATION_VIOLATION)).toMatch(
      /verify them again/i,
    );
    expect(explanationText(EventShieldReason.MISMATCHED_SENDER)).toMatch(
      /face value|don’t trust|treat/i,
    );
  });
});

describe('toShield', () => {
  it('maps NONE and missing info to no shield', () => {
    expect(toShield(null)).toBeNull();
    expect(
      toShield({
        shieldColour: EventShieldColour.NONE,
        shieldReason: null,
      } as never),
    ).toBeNull();
  });

  it('carries the matching explanation alongside the reason', () => {
    const mapped = toShield({
      shieldColour: EventShieldColour.GREY,
      shieldReason: EventShieldReason.UNSIGNED_DEVICE,
    } as never);

    expect(mapped).toMatchObject(shieldCopy(EventShieldReason.UNSIGNED_DEVICE));
  });

  it('maps RED to red and anything else to grey', () => {
    expect(
      toShield({
        shieldColour: EventShieldColour.RED,
        shieldReason: EventShieldReason.UNKNOWN_DEVICE,
      } as never),
    ).toMatchObject({ level: 'red' });
    expect(
      toShield({
        shieldColour: EventShieldColour.GREY,
        shieldReason: EventShieldReason.UNVERIFIED_IDENTITY,
      } as never),
    ).toMatchObject({ level: 'grey' });
  });
});

/** The other reads of the crypto API: nobody was verified. */
const KNOWN = {
  getUserVerificationStatus: async () =>
    new UserVerificationStatus(false, false, true),
  getUserCrossSigningKeys: async () => null,
};

describe('resolveShieldsInto', () => {
  describe('on a message of a person who no longer counts as verified', () => {
    const violation = async () =>
      ({
        shieldColour: EventShieldColour.RED,
        shieldReason: EventShieldReason.VERIFICATION_VIOLATION,
      }) as never;
    const message = Object.assign(event('$a'), {
      getSender: () => '@bob:hs',
    });
    const resolve = async (
      person: () => Promise<UserVerificationStatus>,
      key = 'K',
    ): Promise<MessageShield | null | undefined> => {
      const shields = new Map<MatrixEvent, MessageShield | null>();
      const crypto = {
        getEncryptionInfoForEvent: violation,
        getUserVerificationStatus: person,
        getUserCrossSigningKeys: async () => ({
          master_key: { keys: { [`ed25519:${key}`]: key } } as never,
        }),
      };
      holdKeysAtOwnReset(crypto, Promise.resolve({ '@bob:hs': 'K' }));
      await resolveShieldsInto(crypto, [message], shields, NOT_STALE);
      return shields.get(message);
    };

    it('says so, still in red, when only the own reset did it', async () => {
      expect(
        await resolve(
          async () => new UserVerificationStatus(false, true, true),
        ),
      ).toEqual({
        level: 'red',
        reasonKey: 'timeline.shield.ownIdentityReset.reason',
        explanationKey: 'timeline.shield.ownIdentityReset.explanation',
      });
    });

    it.each([
      [
        'their identity was replaced',
        async () => new UserVerificationStatus(false, true, true),
        'L',
      ],
      [
        'their status cannot be read',
        () => Promise.reject(new Error('store closed')),
        'K',
      ],
    ])('says their identity changed when %s', async (_case, person, key) => {
      expect(await resolve(person, key)).toMatchObject({
        level: 'red',
        reasonKey: 'timeline.shield.verificationViolation.reason',
      });
    });
  });

  describe('on a message whose key arrives after it', () => {
    const RED = {
      shieldColour: EventShieldColour.RED,
      shieldReason: EventShieldReason.UNSIGNED_DEVICE,
    };

    /** A real event, since the SDK gives a failed decryption clear content of its own. */
    async function undecryptable() {
      const message = new MatrixEvent({
        type: 'm.room.encrypted',
        event_id: '$late',
        room_id: '!r:hs',
        sender: '@bob:hs',
        content: { algorithm: 'm.megolm.v1.aes-sha2', ciphertext: 'x' },
      });
      const decryptEvent = vi
        .fn()
        .mockRejectedValueOnce(new Error('no key yet'))
        .mockResolvedValue({
          clearEvent: { type: 'm.room.message', content: { body: 'hi' } },
        });
      const decrypt = () =>
        message.attemptDecryption(
          { decryptEvent } as unknown as CryptoBackend,
          {
            isRetry: true,
          },
        );
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      await decrypt();
      expect(message.isDecryptionFailure()).toBe(true);
      return { message, decrypt };
    }

    it('asks again once the message decrypts', async () => {
      const { message, decrypt } = await undecryptable();
      const shields = new Map<MatrixEvent, MessageShield | null>();
      const crypto = {
        ...KNOWN,
        getEncryptionInfoForEvent: vi.fn(async (e: MatrixEvent) =>
          e.isDecryptionFailure() ? null : (RED as never),
        ),
      };

      await resolveShieldsInto(crypto, [message], shields, NOT_STALE);
      expect(shields.has(message)).toBe(false);

      await decrypt();
      await resolveShieldsInto(crypto, [message], shields, NOT_STALE);
      expect(shields.get(message)).toMatchObject({ level: 'red' });
    });

    it('drops an answer given before the message decrypted', async () => {
      const { message, decrypt } = await undecryptable();
      const shields = new Map<MatrixEvent, MessageShield | null>();
      const crypto = {
        ...KNOWN,
        getEncryptionInfoForEvent: vi.fn(async () => {
          await decrypt();
          return null;
        }),
      };

      await resolveShieldsInto(crypto, [message], shields, NOT_STALE);

      expect(message.isDecryptionFailure()).toBe(false);
      expect(shields.has(message)).toBe(false);
    });

    it('keeps a mark it already has while the message is unreadable', async () => {
      const { message } = await undecryptable();
      const shields = new Map([[message, shield('grey', 'unknown')]]);
      const crypto = {
        ...KNOWN,
        getEncryptionInfoForEvent: async () => null,
      };

      await resolveShieldsInto(crypto, [message], shields, {
        ...NOT_STALE,
        force: true,
      });

      expect(shields.get(message)).toMatchObject({ level: 'grey' });
    });
  });

  it('stores the resolved shield and reports a change', async () => {
    const shields = new Map<MatrixEvent, MessageShield | null>();
    const crypto = {
      getEncryptionInfoForEvent: vi.fn().mockResolvedValue({
        shieldColour: EventShieldColour.RED,
        shieldReason: EventShieldReason.UNKNOWN_DEVICE,
      }),
    };

    const a = event('$a');
    const changed = await resolveShieldsInto(
      crypto as never,
      [a],
      shields,
      NOT_STALE,
    );

    expect(changed).toBe(true);
    expect(shields.get(a)).toMatchObject({ level: 'red' });
  });

  // The one that matters: `events` is already filtered to ENCRYPTED events, and a null
  // shield renders as no decoration at all — identical to a fully authenticated message.
  // A transient crypto/store error must not silently make an unverified message look
  // trustworthy.
  it('fails closed when the crypto probe throws, rather than showing no shield', async () => {
    const shields = new Map<MatrixEvent, MessageShield | null>();
    const crypto = {
      getEncryptionInfoForEvent: vi
        .fn()
        .mockRejectedValue(new Error('store unavailable')),
    };

    const a = event('$a');
    const changed = await resolveShieldsInto(
      crypto as never,
      [a],
      shields,
      NOT_STALE,
    );

    expect(changed).toBe(true);
    expect(shields.get(a)).not.toBeNull(); // NOT "looks authenticated"
    expect(shields.get(a)).toMatchObject({ level: 'grey' });
  });

  it('does not let a probe failure break the rest of the batch', async () => {
    const shields = new Map<MatrixEvent, MessageShield | null>();
    const crypto = {
      getEncryptionInfoForEvent: vi
        .fn()
        .mockRejectedValueOnce(new Error('boom'))
        .mockResolvedValueOnce({
          shieldColour: EventShieldColour.NONE,
          shieldReason: null,
        }),
    };

    const bad = event('$bad');
    const good = event('$good');
    await resolveShieldsInto(crypto as never, [bad, good], shields, NOT_STALE);

    expect(shields.get(bad)).toMatchObject({ level: 'grey' });
    // Not decrypted yet: a "no shield" answer is not kept, so it is asked again.
    expect(shields.has(good)).toBe(false);
  });

  it('keeps a "no shield" answer for a decrypted event, and reports it once', async () => {
    const shields = new Map<MatrixEvent, MessageShield | null>();
    const crypto = {
      getEncryptionInfoForEvent: vi.fn().mockResolvedValue({
        shieldColour: EventShieldColour.NONE,
        shieldReason: null,
      }),
    };
    const a = event('$a', false, true);
    const resolve = () =>
      resolveShieldsInto(crypto as never, [a], shields, NOT_STALE);

    expect(await resolve()).toBe(true);
    expect(shields.has(a)).toBe(true);
    expect(shields.get(a)).toBeNull();
    expect(await resolve()).toBe(false);
  });

  it('checks an event on its own even when another with the same id was checked', async () => {
    const shields = new Map<MatrixEvent, MessageShield | null>();
    const crypto = {
      getEncryptionInfoForEvent: vi.fn((e: MatrixEvent) =>
        Promise.resolve(
          e === forged
            ? {
                shieldColour: EventShieldColour.RED,
                shieldReason: EventShieldReason.UNKNOWN_DEVICE,
              }
            : null,
        ),
      ),
    };
    const trusted = event('$t', false, true);
    const forged = event('$t', false, true);

    await resolveShieldsInto(
      crypto as never,
      [trusted, forged],
      shields,
      NOT_STALE,
    );

    expect(crypto.getEncryptionInfoForEvent).toHaveBeenCalledTimes(2);
    expect(shields.get(trusted)).toBeNull();
    expect(shields.get(forged)).toMatchObject({ level: 'red' });
  });

  it('bails without touching state when the caller navigated away mid-resolve', async () => {
    const shields = new Map<MatrixEvent, MessageShield | null>();
    const crypto = {
      getEncryptionInfoForEvent: vi.fn().mockResolvedValue({
        shieldColour: EventShieldColour.RED,
        shieldReason: null,
      }),
    };

    const changed = await resolveShieldsInto(
      crypto as never,
      [event('$a')],
      shields,
      {
        force: false,
        isStale: () => true,
      },
    );

    expect(changed).toBe(false);
    expect(shields.size).toBe(0);
  });

  it('probes in parallel but never more than 8 at once', async () => {
    let inFlight = 0;
    let peak = 0;
    const crypto = {
      getEncryptionInfoForEvent: vi.fn(async () => {
        inFlight++;
        peak = Math.max(peak, inFlight);
        await new Promise((r) => setTimeout(r, 1));
        inFlight--;
        return { shieldColour: EventShieldColour.RED, shieldReason: null };
      }),
    };
    const events = Array.from({ length: 30 }, (_, i) => event(`$${i}`));
    const shields = new Map<MatrixEvent, MessageShield | null>();

    await resolveShieldsInto(crypto as never, events, shields, NOT_STALE);

    expect(crypto.getEncryptionInfoForEvent).toHaveBeenCalledTimes(30);
    expect(peak).toBe(8);
    expect(shields.size).toBe(30);
  });

  it('fails closed for each failing probe in a parallel batch', async () => {
    const bad = event('$bad');
    const good = event('$good');
    const crypto = {
      getEncryptionInfoForEvent: vi.fn(async (e: MatrixEvent) => {
        if (e === bad) throw new Error('boom');
        return { shieldColour: EventShieldColour.RED, shieldReason: null };
      }),
    };
    const shields = new Map<MatrixEvent, MessageShield | null>();
    await resolveShieldsInto(crypto as never, [bad, good], shields, NOT_STALE);
    expect(shields.get(bad)).toMatchObject({ level: 'grey' });
    expect(shields.get(good)).toMatchObject({ level: 'red' });
  });

  it('stops probing once stale instead of draining the queue', async () => {
    let stale = false;
    const crypto = {
      getEncryptionInfoForEvent: vi.fn(async () => {
        await Promise.resolve();
        stale = true;
        return { shieldColour: EventShieldColour.RED, shieldReason: null };
      }),
    };
    const events = Array.from({ length: 40 }, (_, i) => event(`$${i}`));
    const shields = new Map<MatrixEvent, MessageShield | null>();
    await resolveShieldsInto(crypto as never, events, shields, {
      force: false,
      isStale: () => stale,
    });
    expect(crypto.getEncryptionInfoForEvent).toHaveBeenCalledTimes(8);
    expect(shields.size).toBe(0);
  });

  it('lets an older pass finish after a newer one without overwriting it', async () => {
    const shields = new Map<MatrixEvent, MessageShield | null>();
    const a = event('$a');
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let token = 1;
    const older = resolveShieldsInto(
      {
        getEncryptionInfoForEvent: async () => {
          await gate;
          return { shieldColour: EventShieldColour.GREY, shieldReason: null };
        },
      } as never,
      [a],
      shields,
      { force: true, isStale: () => token !== 1 },
    );
    token = 2;
    await resolveShieldsInto(
      {
        getEncryptionInfoForEvent: async () => ({
          shieldColour: EventShieldColour.RED,
          shieldReason: null,
        }),
      } as never,
      [a],
      shields,
      { force: true, isStale: () => token !== 2 },
    );
    release();
    await older;
    expect(shields.get(a)).toMatchObject({ level: 'red' });
  });

  it('keeps the rest of the pass going when one event throws outside the probe', async () => {
    const crypto = {
      getEncryptionInfoForEvent: vi.fn(async () => ({
        shieldColour: EventShieldColour.RED,
        shieldReason: null,
      })),
    };
    const events = Array.from({ length: 30 }, (_, i) => event(`$${i}`));
    const shields = new Map<MatrixEvent, MessageShield | null>();
    await expect(
      resolveShieldsInto(crypto as never, events, shields, {
        ...NOT_STALE,
        canWrite: (e) => {
          if (e === events[0]) throw new Error('unexpected');
          return true;
        },
      }),
    ).resolves.toBe(true);
    expect(crypto.getEncryptionInfoForEvent).toHaveBeenCalledTimes(30);
    expect(shields.size).toBe(29);
  });

  it('skips writes the caller no longer allows', async () => {
    const crypto = {
      getEncryptionInfoForEvent: vi.fn().mockResolvedValue({
        shieldColour: EventShieldColour.RED,
        shieldReason: null,
      }),
    };
    const a = event('$a');
    const b = event('$b');
    const shields = new Map<MatrixEvent, MessageShield | null>();
    await resolveShieldsInto(crypto as never, [a, b], shields, {
      ...NOT_STALE,
      canWrite: (e) => e === b,
    });
    expect(shields.has(a)).toBe(false);
    expect(shields.has(b)).toBe(true);
  });
});

/** A message-or-state event as the unencrypted-shield lookup reads it. */
function sent(
  id: string,
  o: {
    encrypted?: boolean;
    status?: string | null;
    state?: boolean;
    redacted?: boolean;
    ts?: number;
    replacement?: MatrixEvent;
  } = {},
): MatrixEvent {
  // A valid edit of this message, filled in on the test's own object.
  const replacement =
    o.replacement &&
    Object.assign(o.replacement, {
      getRelation: () => ({ rel_type: 'm.replace', event_id: id }),
      getOriginalContent: () => ({
        'm.new_content': { msgtype: 'm.text', body: '' },
      }),
      getClearContent: () => ({}),
    });
  return {
    getId: () => id,
    getSender: () => '@a:hs',
    getType: () => 'm.room.message',
    isRelation: () => false,
    getTs: () => o.ts ?? 0,
    isState: () => o.state ?? false,
    isRedacted: () => o.redacted ?? false,
    isEncrypted: () => o.encrypted ?? false,
    replacingEvent: () => replacement ?? null,
    status: o.status ?? null,
  } as unknown as MatrixEvent;
}

/** The two looks of a "Not encrypted" mark; the wording is the same, the tone is not. */
const RED = {
  level: 'unencrypted',
  reasonKey: 'timeline.shield.unencrypted.reason',
  explanationKey: 'timeline.shield.unencrypted.explanation',
};
const GREY = {
  level: 'unencrypted-history',
  reasonKey: 'timeline.shield.unencrypted.reason',
  explanationKey: 'timeline.shield.unencryptedHistory.explanation',
};

describe('unencryptedShieldFor', () => {
  const older = sent('$older', { ts: 999 });
  const encryption = {
    getType: () => 'm.room.encryption',
    getStateKey: () => '',
    getUnsigned: () => ({}),
    getTs: () => 1_000,
  };
  const lookup = unencryptedShieldFor(
    {
      getLiveTimeline: () => ({
        getEvents: () => [older, encryption],
        getNeighbouringTimeline: () => null,
      }),
    } as unknown as Room,
    true,
  );

  it('maps the unencrypted mark to the red shield', () => {
    expect(lookup(sent('$later', { ts: 2_000 }))).toEqual(RED);
  });

  it('maps the unencrypted-history mark to the quieter grey shield', () => {
    expect(lookup(older)).toEqual(GREY);
  });

  it('gives an unmarked message no shield', () => {
    expect(lookup(sent('$sealed', { encrypted: true, ts: 2_000 }))).toBeNull();
  });
});

describe('shieldSubject', () => {
  it('is the latest edit when there is one, and the event itself otherwise', () => {
    const edit = sent('$edit');
    const edited = sent('$orig', { replacement: edit });
    const plain = sent('$plain');

    expect(shieldSubject(edited)).toBe(edit);
    expect(shieldSubject(plain)).toBe(plain);
  });

  it('is the event itself when its edit came from someone else', () => {
    const edit = { ...sent('$edit'), getSender: () => '@m:hs' } as MatrixEvent;
    const edited = sent('$orig', { replacement: edit });

    expect(shieldSubject(edited)).toBe(edited);
  });
});

describe('TrustRechecks', () => {
  it('collects named users, and everyone for a key change or no names', () => {
    const t = new TrustRechecks();
    t.note(['@a:hs'], '@me:hs');
    t.note(['@b:hs'], '@me:hs');
    expect(t.take()?.senders).toEqual(new Set(['@a:hs', '@b:hs']));
    expect(t.take()).toBeNull();
    t.note(undefined, '@me:hs');
    expect(t.take()?.senders).toBe('all');
  });

  it('checks everyone when the own user is named', () => {
    const t = new TrustRechecks();
    t.note(['@a:hs', '@me:hs'], '@me:hs');
    expect(t.take()?.senders).toBe('all');
  });

  it('keeps a widened pass covering everyone when a newer one takes over', () => {
    const t = new TrustRechecks();
    t.note(['@a:hs'], '@me:hs');
    const a = t.take();
    t.widen(a?.pass ?? 0);
    t.note(['@b:hs'], '@me:hs');
    expect(t.take()?.senders).toBe('all');
  });

  it('lets a newer pass take over the senders of one still running', () => {
    const t = new TrustRechecks();
    t.note(['@a:hs'], '@me:hs');
    const a = t.take();
    t.note(['@b:hs'], '@me:hs');
    const b = t.take();
    expect(b?.senders).toEqual(new Set(['@a:hs', '@b:hs']));
    expect(t.isCurrent(a?.pass ?? 0)).toBe(false);
    expect(t.isCurrent(b?.pass ?? 0)).toBe(true);
  });

  it('forgets a settled pass, so the next one covers only its own senders', () => {
    const t = new TrustRechecks();
    t.note(['@a:hs'], '@me:hs');
    t.settle(t.take()?.pass ?? 0);
    t.note(['@b:hs'], '@me:hs');
    expect(t.take()?.senders).toEqual(new Set(['@b:hs']));
  });

  it('refuses an older check only the results a newer pass has checked', () => {
    const t = new TrustRechecks();
    const began = t.pass;
    const a = event('$a');
    const b = event('$b');
    t.note(['@a:hs'], '@me:hs');
    const pass = t.take()?.pass ?? 0;
    expect(t.mayWrite(a, pass, pass)).toBe(true);
    expect(t.mayWrite(a, 0, began)).toBe(false);
    expect(t.mayWrite(b, 0, began)).toBe(true);
    expect(t.mayWrite(a, 0, t.pass)).toBe(true);
  });

  it('drops everything on reset and invalidates a running pass', () => {
    const t = new TrustRechecks();
    t.note(['@a:hs'], '@me:hs');
    const a = t.take();
    t.note(['@b:hs'], '@me:hs');
    t.reset();
    expect(t.take()).toBeNull();
    expect(t.isCurrent(a?.pass ?? 0)).toBe(false);
  });
});
