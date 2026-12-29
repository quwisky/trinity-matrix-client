import { Injectable, signal, type WritableSignal } from '@angular/core';
import { Preferences } from '@capacitor/preferences';
import {
  combinePreferenceInitialization,
  preferenceInitializationDefaulted,
  preferenceInitializationReady,
  type PreferenceInitializationOutcome,
  type PreferenceInitializationRead,
} from './preference-initialization';

const DEFER_MEDIA_WHILE_SCROLLING_KEY =
  'trinity.flags.defer-media-while-scrolling';
const FLING_PLACEHOLDERS_KEY = 'trinity.flags.fling-placeholders';
const SLIDING_SYNC_KEY = 'trinity.flags.sliding-sync';
const RICH_TEXT_COMPOSER_KEY = 'trinity.flags.rich-text-composer';
const SERVER_ADMIN_KEY = 'trinity.flags.server-admin';

/** Timeline images load as their rows mount unless the user opts in to waiting. */
export const DEFAULT_DEFER_MEDIA_WHILE_SCROLLING = false;

/** Every timeline row renders in full during a fast scroll unless the user opts in. */
export const DEFAULT_FLING_PLACEHOLDERS = false;

/** Accounts sync with classic `/sync` unless the user opts in to sliding sync. */
export const DEFAULT_SLIDING_SYNC = false;

/** The composer is the markdown text box unless the user opts in to rich text. */
export const DEFAULT_RICH_TEXT_COMPOSER = false;

/** Settings offers no server administration unless the user opts in. */
export const DEFAULT_SERVER_ADMIN = false;

/**
 * User-toggleable experimental feature flags, persisted across launches.
 *
 * Non-secret UI preferences: they live in Capacitor `Preferences`, never in secure storage,
 * which is reserved for the access token.
 */
@Injectable({ providedIn: 'root' })
export class FeatureFlagsService {
  private readonly _deferMediaWhileScrolling = signal(
    DEFAULT_DEFER_MEDIA_WHILE_SCROLLING,
  );
  private readonly _flingPlaceholders = signal(DEFAULT_FLING_PLACEHOLDERS);
  private readonly _slidingSync = signal(DEFAULT_SLIDING_SYNC);
  private readonly _richTextComposer = signal(DEFAULT_RICH_TEXT_COMPOSER);
  private readonly _serverAdmin = signal(DEFAULT_SERVER_ADMIN);

  /**
   * Timeline images (and video posters) wait to load until their row is near the
   * viewport and the list is no longer scrolling fast. OFF by default (opt-in).
   */
  readonly deferMediaWhileScrolling =
    this._deferMediaWhileScrolling.asReadonly();

  /**
   * While the timeline moves faster than anyone reads, rows entering the window render as
   * blank placeholders of their known (or estimated) height; real rows mount once the scroll
   * slows or stops. OFF by default (opt-in).
   */
  readonly flingPlaceholders = this._flingPlaceholders.asReadonly();

  /**
   * Accounts on a homeserver that supports sliding sync sync with it; read when an account
   * starts, so a change applies at the next start. OFF by default (opt-in).
   */
  readonly slidingSync = this._slidingSync.asReadonly();

  /**
   * The composer shows formatting as it is written instead of as markdown. The message is
   * markdown either way. OFF by default (opt-in).
   */
  readonly richTextComposer = this._richTextComposer.asReadonly();

  /**
   * Settings offers server administration for accounts that are admins on their homeserver.
   * OFF by default (opt-in).
   */
  readonly serverAdmin = this._serverAdmin.asReadonly();

  /** Read the saved flags and apply them. Call once at app startup. */
  async init(): Promise<PreferenceInitializationOutcome> {
    const outcomes = await Promise.all([
      this.restore(
        DEFER_MEDIA_WHILE_SCROLLING_KEY,
        this._deferMediaWhileScrolling,
      ),
      this.restore(FLING_PLACEHOLDERS_KEY, this._flingPlaceholders),
      this.restore(SLIDING_SYNC_KEY, this._slidingSync),
      this.restore(RICH_TEXT_COMPOSER_KEY, this._richTextComposer),
      this.restore(SERVER_ADMIN_KEY, this._serverAdmin),
    ]);
    return combinePreferenceInitialization(outcomes);
  }

  /** Toggle + persist whether timeline images wait for a fast scroll to slow down. */
  setDeferMediaWhileScrolling(on: boolean): void {
    this._deferMediaWhileScrolling.set(on);
    this.persist(DEFER_MEDIA_WHILE_SCROLLING_KEY, on);
  }

  /** Toggle + persist whether rows flying past in a fast scroll render as placeholders. */
  setFlingPlaceholders(on: boolean): void {
    this._flingPlaceholders.set(on);
    this.persist(FLING_PLACEHOLDERS_KEY, on);
  }

  /** Toggle + persist whether accounts sync with sliding sync where the server supports it. */
  setSlidingSync(on: boolean): void {
    this._slidingSync.set(on);
    this.persist(SLIDING_SYNC_KEY, on);
  }

  /** Toggle + persist whether the composer edits rich text. */
  setRichTextComposer(on: boolean): void {
    this._richTextComposer.set(on);
    this.persist(RICH_TEXT_COMPOSER_KEY, on);
  }

  /** Toggle + persist whether Settings offers server administration. */
  setServerAdmin(on: boolean): void {
    this._serverAdmin.set(on);
    this.persist(SERVER_ADMIN_KEY, on);
  }

  /** Apply one stored flag, keeping its default when nothing valid is stored. */
  private async restore(
    key: string,
    flag: WritableSignal<boolean>,
  ): Promise<PreferenceInitializationOutcome> {
    const { value, outcome } = await this.read(key);
    if (value !== null) flag.set(value);
    return outcome;
  }

  private async read(
    key: string,
  ): Promise<PreferenceInitializationRead<boolean | null>> {
    try {
      const { value } = await Preferences.get({ key });
      if (value === null) {
        return { value: null, outcome: preferenceInitializationReady };
      }
      if (value !== 'true' && value !== 'false') {
        return {
          value: null,
          outcome: preferenceInitializationDefaulted('invalid-stored-value'),
        };
      }
      return {
        value: value === 'true',
        outcome: preferenceInitializationReady,
      };
    } catch {
      return {
        value: null,
        outcome: preferenceInitializationDefaulted('storage-unavailable'),
      };
    }
  }

  private persist(key: string, on: boolean): void {
    void Preferences.set({ key, value: String(on) }).catch(() => undefined);
  }
}
