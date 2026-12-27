import { Injectable, inject } from '@angular/core';
import {
  HostNotificationPresentationService,
  type HostCapabilitySupport,
  type HostOperationOutcome,
} from '@trinity/runtime/host';
import { Observable, defer } from 'rxjs';
import type {
  NotificationDestination,
  NotificationIntent,
} from './notification-intent';

/** Delivers typed intents and returns typed activations through Host Capabilities. */
@Injectable({ providedIn: 'root' })
export class NotificationPresenterService {
  private readonly host = inject(HostNotificationPresentationService);

  readonly activated: Observable<NotificationDestination> = this.host.activated;

  support(): Observable<HostCapabilitySupport> {
    return defer(() => this.host.support());
  }

  requestPermission(request: {
    readonly userActivated: boolean;
  }): Observable<HostOperationOutcome> {
    return defer(() => this.host.requestPermission(request));
  }

  present(intent: NotificationIntent): Observable<HostOperationOutcome> {
    return defer(() =>
      this.host.present({
        title: intent.title,
        body: intent.body,
        tag: intent.tag,
        silent: intent.silent,
        ...(intent.privacy === 'generic' ? { generic: true } : {}),
        ...(intent.privacy === 'lock-screen' ? { hideOnLockScreen: true } : {}),
        destination: intent.destination,
      }),
    );
  }

  /** Take back the notifications shown for one account, or for all of them. */
  withdraw(accountId?: string): Observable<HostOperationOutcome> {
    return defer(() => this.host.withdraw(accountId));
  }
}
