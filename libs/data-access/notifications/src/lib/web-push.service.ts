import {
  Injectable,
  Injector,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { MatrixClientService } from '@trinity/data-access/matrix-client';
import {
  WebPushSubscriptionService,
  type WebPushSubscription,
} from '@trinity/platform-native';
import { Observable, defer, firstValueFrom } from 'rxjs';
import { DEFAULT_APP_ID, PUSH_CONFIG } from './push-config';

/**
 * `needs-install`: an iOS browser tab, where Web Push exists only for the app on the Home
 * Screen. `unavailable`: no VAPID key in the build, a native or desktop host, or a browser
 * without Web Push; the feature is then hidden and does nothing.
 */
export type WebPushAvailability = 'available' | 'needs-install' | 'unavailable';

/** `denied`: the browser's notification permission is refused, so it cannot be switched on. */
export type WebPushState = 'off' | 'on' | 'denied';

/**
 * Web Push for the installed web app (#2582): one browser push subscription, and a Matrix
 * pusher for it on every signed-in account. The service worker shows the pushes; it gets
 * no token, so a pusher sends event ids only and the notification is generic.
 *
 * The pusher follows Sygnal's `webpush` convention, which a gateway can implement as it
 * stands: `pushkey` is the subscription's `p256dh` key, `data` carries `endpoint` and
 * `auth`, `data.events_only` drops count-only updates, and `data.default_payload` is
 * copied into every push.
 */
@Injectable({ providedIn: 'root' })
export class WebPushService {
  private readonly matrix = inject(MatrixClientService);
  private readonly browser = inject(WebPushSubscriptionService);
  private readonly config = inject(PUSH_CONFIG, { optional: true });
  private readonly injector = inject(Injector);

  /** Clients whose sign-out removed their pusher. Never given one again. */
  private readonly signingOut = new WeakSet<object>();
  /**
   * The pushkey each client's pusher was last set with, so a round posts only what is missing.
   * A new sign-in, which changes the push tag, has a new client.
   */
  private applied = new WeakMap<object, string>();
  /** One change at a time: a sign-out removes only after the round in flight. */
  private queue: Promise<void> = Promise.resolve();

  readonly availability: WebPushAvailability = this.readAvailability();

  private readonly _state = signal<WebPushState>(
    this.availability === 'available' && this.browser.storedPushkey() !== null
      ? 'on'
      : 'off',
  );
  readonly state = this._state.asReadonly();

  /**
   * While subscribed: keep every account's pusher on this browser's current subscription
   * (at startup, when an account is added, and after the browser replaced an expired
   * subscription), and close the worker's notification while the app is in front. When a
   * later deployment dropped the VAPID key, remove what the earlier one registered.
   */
  run(): Observable<never> {
    return new Observable<never>(() => {
      const available = this.availability === 'available';
      // A stored pushkey without the feature: an earlier deployment had a VAPID key.
      if (!available && this.browser.storedPushkey() === null) return undefined;
      const accounts = effect(
        () => {
          this.matrix.accountIds();
          untracked(() => void this.enqueue(() => this.refresh()));
        },
        { injector: this.injector },
      );
      const shown = available
        ? this.browser.clearShownWhileVisible().subscribe()
        : undefined;
      return () => {
        accounts.destroy();
        shown?.unsubscribe();
      };
    });
  }

  /**
   * Subscribe this browser and register a pusher on every account. Call from a user
   * gesture: it may ask for notification permission. Errors when a homeserver refuses the
   * pusher, leaving Web Push off; a refused permission completes with `denied` instead.
   */
  enable(): Observable<void> {
    return defer(() =>
      this.enqueue(async () => {
        const vapidPublicKey = this.vapidPublicKey();
        if (!vapidPublicKey) return;
        const subscription = await firstValueFrom(
          this.browser.subscribe(vapidPublicKey),
        );
        if (!subscription) {
          this._state.set(this.refusedState());
          return;
        }
        try {
          await this.setPushers(subscription, this.browser.storedPushkey());
        } catch (error) {
          await this.tearDown(subscription.p256dh);
          throw error;
        }
        this.browser.storePushkey(subscription.p256dh);
        this._state.set('on');
        await this.writeWorkerSettings();
      }),
    );
  }

  /** Remove every account's pusher and end the browser subscription. */
  disable(): Observable<void> {
    return defer(() => this.enqueue(() => this.tearDown()));
  }

  /**
   * Remove pusher(s) before the access token goes: with a `userId` that account's, without
   * one everything, as {@link disable} does.
   */
  unregister(userId?: string): Observable<void> {
    return defer(() => {
      const client = userId ? this.matrix.clientFor(userId) : null;
      if (userId && !client) return Promise.resolve();
      if (client) {
        this.signingOut.add(client);
        this.applied.delete(client);
      }
      return this.enqueue(async () => {
        const pushkey = this.browser.storedPushkey();
        if (pushkey === null) return;
        if (client) {
          await client
            .removePusher(pushkey, this.appId())
            .catch(() => undefined);
          return;
        }
        await this.tearDown();
      });
    });
  }

  private readAvailability(): WebPushAvailability {
    if (!this.config?.vapidPublicKey) return 'unavailable';
    const support = this.browser.support();
    return support === 'supported'
      ? 'available'
      : support === 'needs-install'
        ? 'needs-install'
        : 'unavailable';
  }

  /** A prompt that was dismissed is not a block: only `denied` says so. */
  private refusedState(): WebPushState {
    return this.browser.permission() === 'denied' ? 'denied' : 'off';
  }

  private vapidPublicKey(): string | null {
    return this.availability === 'available'
      ? (this.config?.vapidPublicKey ?? null)
      : null;
  }

  private appId(): string {
    return `${this.config?.appId ?? DEFAULT_APP_ID}.web`;
  }

  private enqueue(task: () => Promise<void>): Promise<void> {
    const result = this.queue.then(task);
    this.queue = result.catch(() => undefined);
    return result;
  }

  private stayingAccounts(): ReturnType<MatrixClientService['all']> {
    return this.matrix
      .all()
      .filter((account) => !this.signingOut.has(account.client));
  }

  /**
   * Bring the pushers in line with the browser's subscription. Never prompts: a permission
   * that is no longer granted switches Web Push off. A homeserver failure is left for the
   * next run.
   */
  private async refresh(): Promise<void> {
    const vapidPublicKey = this.vapidPublicKey();
    const previous = this.browser.storedPushkey();
    if (previous === null || this.stayingAccounts().length === 0) return;
    if (!vapidPublicKey) {
      await this.tearDown();
      return;
    }
    if (this.browser.permission() !== 'granted') {
      await this.tearDown();
      this._state.set(this.refusedState());
      return;
    }
    try {
      // Returns the live subscription, or a new one when the browser let the old one expire.
      const subscription = await firstValueFrom(
        this.browser.subscribe(vapidPublicKey),
      );
      if (!subscription) return;
      await this.setPushers(subscription, previous);
      this.browser.storePushkey(subscription.p256dh);
      await this.writeWorkerSettings();
    } catch {
      // Still switched on; the next start or account change tries again.
    }
  }

  /**
   * Set a pusher for `subscription` on every staying account that lacks it, first removing
   * the one a replaced subscription left behind. Rejects with the first homeserver error.
   *
   * `default_payload` is what a Sygnal-style gateway copies into each push: the account's
   * push tag, so a tap can open the room in the right account.
   */
  private async setPushers(
    subscription: WebPushSubscription,
    previous: string | null,
  ): Promise<void> {
    const gatewayUrl = this.config?.gatewayUrl;
    if (!gatewayUrl) return;
    const appId = this.appId();
    const pushkey = subscription.p256dh;
    let failure: unknown = null;
    for (const account of this.stayingAccounts()) {
      const client = account.client;
      if (this.applied.get(client) === pushkey) continue;
      if (previous !== null && previous !== pushkey) {
        await client.removePusher(previous, appId).catch(() => undefined);
      }
      // A value, not an inline literal: the spec allows extra `data` keys, the SDK type doesn't.
      const data = {
        url: gatewayUrl,
        format: 'event_id_only',
        endpoint: subscription.endpoint,
        auth: subscription.auth,
        // No push for a notify without an event (an unread count that only went down).
        events_only: true,
        default_payload: {
          trinity_user_id: this.matrix.pushTag(account.userId),
        },
      };
      await client
        .setPusher({
          app_id: appId,
          pushkey,
          kind: 'http',
          app_display_name: 'Trinity Chat',
          device_display_name: client.getDeviceId() ?? 'Trinity Chat',
          lang: 'en',
          data,
          // Accounts on one homeserver share the pushkey; see PushService.applyPushers.
          append: true,
        })
        .then(
          () => this.applied.set(client, pushkey),
          (error: unknown) => (failure ??= error),
        );
    }
    if (failure !== null) throw failure;
  }

  private async tearDown(
    pushkey = this.browser.storedPushkey(),
  ): Promise<void> {
    this.browser.storePushkey(null);
    this.applied = new WeakMap();
    this._state.set('off');
    if (pushkey !== null) {
      const appId = this.appId();
      for (const account of this.matrix.all()) {
        await account.client
          .removePusher(pushkey, appId)
          .catch(() => undefined);
      }
    }
    await firstValueFrom(this.browser.unsubscribe()).catch(() => undefined);
  }

  private writeWorkerSettings(): Promise<void> {
    // Best effort: without them the worker shows its English text.
    return firstValueFrom(this.browser.writeWorkerSettings()).catch(
      () => undefined,
    );
  }
}
