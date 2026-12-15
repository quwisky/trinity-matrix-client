import { Injectable, inject } from '@angular/core';
import { Capacitor, type PluginListenerHandle } from '@capacitor/core';
import { PushNotifications } from '@capacitor/push-notifications';
import { Observable, catchError, defer, from, map, of, switchMap } from 'rxjs';
import { PushHandoffBridge } from '@trinity/capacitor-push';
import { commonTranslator } from '@trinity/runtime/i18n';

export type NativePushRegistrationEvent =
  | { readonly kind: 'ready' }
  | { readonly kind: 'registered'; readonly token: string }
  | { readonly kind: 'registration-failed'; readonly message: string }
  | {
      readonly kind: 'activated';
      readonly data: Readonly<Record<string, unknown>>;
    };

/**
 * `requested`: the OS was asked for a token, which arrives as a `registered` or
 * `registration-failed` event. `unavailable`: this host cannot request one (an Android
 * build without Firebase), so nothing was asked and no event follows.
 */
export type NativePushRegisterOutcome = 'requested' | 'unavailable';

/** Platform adapter for the OS token-registration half of Matrix push. */
@Injectable({ providedIn: 'root' })
export class NativePushRegistrationService {
  private readonly handoff = inject(PushHandoffBridge);
  private readonly translate = commonTranslator();

  readonly platform = nativePushPlatform();

  supported(): boolean {
    return (
      this.platform !== null && Capacitor.isPluginAvailable('PushNotifications')
    );
  }

  requestPermission(): Observable<boolean> {
    return defer(() => {
      if (!this.supported()) return of(false);
      return from(PushNotifications.requestPermissions()).pipe(
        map(({ receive }) => receive === 'granted'),
      );
    });
  }

  prepareChannel(): Observable<void> {
    return defer(() => {
      if (this.platform !== 'android') return of(void 0);
      return from(
        PushNotifications.createChannel({
          id: 'messages',
          // The plugin requires a name; native renames the channel from device resources on each push.
          name: this.translate('notification.messagesChannel.name'),
          importance: 5,
          visibility: 1,
        }),
      );
    });
  }

  /**
   * Own native push callbacks for exactly one Application Runtime session. Emits `ready`
   * only after all three listener handles resolve, so registration cannot race the token
   * callback. Unsubscription removes only these handles, never another consumer's.
   */
  listen(): Observable<NativePushRegistrationEvent> {
    return new Observable((subscriber) => {
      let active = true;
      const handles: PluginListenerHandle[] = [];
      const pending = [
        PushNotifications.addListener('registration', ({ value }) =>
          subscriber.next({ kind: 'registered', token: value }),
        ),
        PushNotifications.addListener('registrationError', ({ error }) =>
          subscriber.next({ kind: 'registration-failed', message: error }),
        ),
        PushNotifications.addListener(
          'pushNotificationActionPerformed',
          (action) => {
            const legacyData = (action as unknown as { data?: unknown }).data;
            const data = action.notification?.data ?? legacyData;
            subscriber.next({
              kind: 'activated',
              data:
                data && typeof data === 'object'
                  ? (data as Readonly<Record<string, unknown>>)
                  : {},
            });
          },
        ),
      ];

      void Promise.allSettled(pending).then((results) => {
        handles.push(
          ...results.flatMap((result) =>
            result.status === 'fulfilled' ? [result.value] : [],
          ),
        );
        const rejected = results.find(
          (result): result is PromiseRejectedResult =>
            result.status === 'rejected',
        );
        if (!active) {
          for (const handle of handles) removeListener(handle);
          return;
        }
        if (rejected) {
          subscriber.error(rejected.reason);
          return;
        }
        subscriber.next({ kind: 'ready' });
      });

      return () => {
        active = false;
        for (const handle of handles) removeListener(handle);
      };
    });
  }

  /** Cold. Asks the OS for a push token, unless this host cannot request one. */
  register(): Observable<NativePushRegisterOutcome> {
    return this.registrationAvailable().pipe(
      switchMap((available) =>
        available
          ? from(PushNotifications.register()).pipe(
              map((): NativePushRegisterOutcome => 'requested'),
            )
          : of<NativePushRegisterOutcome>('unavailable'),
      ),
    );
  }

  /**
   * The plugin's Android `register()` calls Firebase unguarded, so without
   * `google-services.json` it crashes the app; only the host can tell. A host that cannot
   * answer (no plugin, or the call failed) counts as "cannot register". iOS can always ask.
   */
  private registrationAvailable(): Observable<boolean> {
    if (this.platform !== 'android') return of(true);
    return this.handoff
      .registrationAvailable()
      .pipe(catchError(() => of(false)));
  }
}

function removeListener(handle: PluginListenerHandle): void {
  void handle.remove().catch(() => undefined);
}

function nativePushPlatform(): 'android' | 'ios' | null {
  const platform = Capacitor.getPlatform();
  return platform === 'android' || platform === 'ios' ? platform : null;
}
