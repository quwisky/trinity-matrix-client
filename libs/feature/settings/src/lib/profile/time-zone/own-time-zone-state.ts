import {
  DestroyRef,
  Injectable,
  computed,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  IdentityService,
  type OwnTimeZone,
} from '@trinity/data-access/identity';
import {
  EMPTY,
  type Observable,
  catchError,
  finalize,
  forkJoin,
  map,
  of,
  switchMap,
} from 'rxjs';
import { keepSameClock, zoneLabel } from './time-zone-labels';

export type OwnTimeZoneView =
  /** The homeserver stores no profile fields, or that is not known yet. */
  | { readonly kind: 'hidden' }
  | { readonly kind: 'failed' }
  | {
      readonly kind: 'loaded';
      /** The shared zone, or null when none is readable. */
      readonly timeZone: string | null;
      /** The profile holds a value this runtime cannot read; it is still public. */
      readonly hasUnreadableValue: boolean;
      /** False when the homeserver forbids changing the field. */
      readonly canChange: boolean;
    };

/**
 * The time zone on the signed-in user's profile. Page-scoped: provide it on the page, not
 * in root.
 */
@Injectable()
export class OwnTimeZoneState {
  private readonly identity = inject(IdentityService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly viewState = signal<OwnTimeZoneView>({ kind: 'hidden' });
  private readonly loadingState = signal(false);

  readonly view = this.viewState.asReadonly();
  readonly loading = this.loadingState.asReadonly();

  /** The device's zone as a label, while the shared one keeps another clock; else null. */
  readonly differingDeviceZone = computed(() => {
    const view = this.view();
    if (view.kind !== 'loaded' || view.timeZone === null) {
      return null;
    }
    const deviceTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return keepSameClock(view.timeZone, deviceTimeZone, Date.now())
      ? null
      : zoneLabel(deviceTimeZone);
  });

  constructor() {
    this.load();
  }

  load(): void {
    if (this.loading()) {
      return;
    }
    this.loadingState.set(true);
    this.identity
      .supportsTimeZone()
      .pipe(
        switchMap((isSupported) =>
          isSupported ? this.readView() : of({ kind: 'hidden' } as const),
        ),
        // Support itself is unknown, so the last view stays.
        catchError(() => EMPTY),
        takeUntilDestroyed(this.destroyRef),
        finalize(() => this.loadingState.set(false)),
      )
      .subscribe((view) => this.viewState.set(view));
  }

  /** Keeps what a save left on the profile. */
  apply(own: OwnTimeZone): void {
    this.viewState.update((view) =>
      view.kind === 'loaded' ? { ...view, ...own } : view,
    );
  }

  private readView(): Observable<OwnTimeZoneView> {
    return forkJoin([
      this.identity.lookupOwnTimeZone(),
      this.identity.canChangeTimeZone(),
    ]).pipe(
      map(
        ([own, canChange]) => ({ kind: 'loaded', ...own, canChange }) as const,
      ),
      catchError(() => of({ kind: 'failed' } as const)),
    );
  }
}
