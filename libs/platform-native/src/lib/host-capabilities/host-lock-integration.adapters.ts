import { Injectable, Provider, inject } from '@angular/core';
import { Capacitor } from '@capacitor/core';
import { AppLockPinBridge } from '@trinity/capacitor-app-lock';
import {
  HOST_LOCK_INTEGRATION_OPERATION,
  HostCapabilitiesService,
  type HostCapabilityManifest,
  type HostLockIntegrationOperation,
  type HostLockRequest,
  type HostLockState,
  type HostOperationOutcome,
} from '@trinity/runtime/host';
import { EMPTY, Observable, defer, map, share, switchMap, take } from 'rxjs';
import { getTrinityDesktopBridge } from '../trinity-desktop-bridge';

const NOT_SUPPORTED: HostOperationOutcome = {
  kind: 'unavailable',
  reason: 'not-supported',
};

type LockBridge = NonNullable<
  NonNullable<
    ReturnType<typeof getTrinityDesktopBridge>
  >['capabilities']['lockIntegration']
>;

function lockGranted(manifest: HostCapabilityManifest): boolean {
  return manifest.operations['lock-integration'].kind === 'supported';
}

/** Electron's part of App lock: menu item, OS lock and sleep, and the show hold. */
@Injectable({ providedIn: 'root' })
export class ElectronLockIntegrationAdapter implements HostLockIntegrationOperation {
  private readonly capabilities = inject(HostCapabilitiesService);

  private readonly granted: Observable<boolean> = defer(() =>
    this.capabilities.manifest(),
  ).pipe(take(1), map(lockGranted));

  // Requests and state are read before startup negotiates, so a failed negotiation must not end them.
  private readonly grantedOnceAnswered: Observable<boolean> = defer(() =>
    this.capabilities.answered(),
  ).pipe(map(lockGranted));

  readonly requests: Observable<HostLockRequest> =
    this.grantedOnceAnswered.pipe(
      switchMap((granted) => {
        const bridge = getTrinityDesktopBridge()?.capabilities.lockIntegration;
        return granted && bridge
          ? new Observable<HostLockRequest>((subscriber) =>
              bridge.subscribeRequests((request) => subscriber.next(request)),
            )
          : EMPTY;
      }),
      share(),
    );

  setState(state: HostLockState): Observable<HostOperationOutcome> {
    return this.send(
      (bridge) => bridge.setState({ ...state }),
      this.grantedOnceAnswered,
    );
  }

  coverPainted(): Observable<HostOperationOutcome> {
    return this.send((bridge) => bridge.coverPainted());
  }

  private send(
    command: (bridge: LockBridge) => void,
    granted = this.granted,
  ): Observable<HostOperationOutcome> {
    return granted.pipe(
      map((granted): HostOperationOutcome => {
        const bridge = getTrinityDesktopBridge()?.capabilities.lockIntegration;
        if (!granted || !bridge) return NOT_SUPPORTED;
        command(bridge);
        return { kind: 'completed' };
      }),
    );
  }
}

/** A phone's part of App lock: the hold over the web view on return from the background. */
@Injectable({ providedIn: 'root' })
export class CapacitorLockIntegrationAdapter implements HostLockIntegrationOperation {
  private readonly appLock = inject(AppLockPinBridge);

  readonly requests = EMPTY;

  setState({ enabled }: HostLockState): Observable<HostOperationOutcome> {
    return this.appLock.setReturnHold(enabled).pipe(map(holdOutcome));
  }

  coverPainted(): Observable<HostOperationOutcome> {
    return this.appLock.releaseReturnHold().pipe(map(holdOutcome));
  }
}

function holdOutcome(
  answer: 'completed' | 'unavailable',
): HostOperationOutcome {
  return answer === 'completed' ? { kind: 'completed' } : NOT_SUPPORTED;
}

/** Null in the web app, which has no App lock. */
export function lockIntegrationProvider(): Provider {
  return {
    provide: HOST_LOCK_INTEGRATION_OPERATION,
    useFactory: (): HostLockIntegrationOperation | null =>
      getTrinityDesktopBridge()
        ? inject(ElectronLockIntegrationAdapter)
        : Capacitor.isNativePlatform()
          ? inject(CapacitorLockIntegrationAdapter)
          : null,
  };
}
