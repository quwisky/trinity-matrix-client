import { Injectable, computed, inject, signal, type Type } from '@angular/core';
import { TranslocoService } from '@jsverse/transloco';
import { NavigationStart, Router } from '@angular/router';
import {
  ENCRYPTION_DIALOG_COMPONENTS,
  SETTINGS_DIALOG_COMPONENT,
  type ApplicationDialogLoader,
  type EncryptionDialogKind,
} from '../application-dialog-loaders';
import {
  SERVER_ADMIN_HISTORY,
  WorkspaceBackService,
  sameWorkspaceApplicationSurface,
  type ServerAdminHistory,
  type WorkspaceApplicationSurface,
  type WorkspaceApplicationSurfaceOutcome,
  type WorkspaceApplicationSurfacePresenter,
  type WorkspaceApplicationSurfaceRequest,
  type WorkspaceSurface,
} from '@trinity/application/workspace';
import {
  TrnDialogRef,
  TrnSurfaceService,
  TrnToastService,
} from '@trinity/components/overlay';
import { isTrustDialogResult } from '@trinity/data-access/trust';
import { MD_QUERY, matchesQuery } from '@trinity/util/ui';
import { ServerAdminHistoryAdapter } from './server-admin-history.adapter';
import {
  Observable,
  Subject,
  catchError,
  defaultIfEmpty,
  defer,
  filter,
  finalize,
  from,
  map,
  merge,
  of,
  shareReplay,
  switchMap,
  take,
  takeUntil,
  tap,
} from 'rxjs';

interface ActiveApplicationDialog {
  readonly surface: WorkspaceApplicationSurface;
  readonly ref: TrnDialogRef<unknown>;
  readonly dismissible: boolean;
}

type ServerAdminSurface = Extract<
  WorkspaceApplicationSurface,
  { kind: 'server-admin' }
>;

function routeFor(surface: WorkspaceApplicationSurface): string {
  switch (surface.kind) {
    case 'settings':
      return surface.section ? `/settings/${surface.section}` : '/settings';
    case 'trust':
      return `/encryption/${surface.flow}`;
    case 'server-admin':
      return surface.section ? `/admin/${surface.section}` : '/admin';
    case 'system-status':
    case 'account-menu':
      // Not routed: its owner presents it over whatever route is showing.
      return '/';
  }
}

/** Whether two requests for the same surface also mean the same account and device. */
function sameTarget(
  left: WorkspaceApplicationSurfaceRequest,
  right: WorkspaceApplicationSurfaceRequest,
): boolean {
  return (
    left.context?.accountId === right.context?.accountId &&
    left.context?.deviceId === right.context?.deviceId
  );
}

/** Host adapter combining Router, placement policy, lazy features, and UI dialogs. */
@Injectable({ providedIn: 'root' })
export class WorkspaceApplicationSurfacePresenterAdapter implements WorkspaceApplicationSurfacePresenter {
  private readonly transloco = inject(TranslocoService);
  private readonly router = inject(Router);
  private readonly dialog = inject(TrnSurfaceService);
  private readonly toast = inject(TrnToastService);
  private readonly back = inject(WorkspaceBackService);
  private readonly serverAdminHistory = inject(ServerAdminHistoryAdapter);
  private readonly encryptionLoaders = inject(ENCRYPTION_DIALOG_COMPONENTS, {
    optional: true,
  });
  private readonly settingsLoader = inject(SETTINGS_DIALOG_COMPONENT, {
    optional: true,
  });
  private readonly active = signal<readonly ActiveApplicationDialog[]>([]);
  private pending: {
    readonly request: WorkspaceApplicationSurfaceRequest;
    readonly command: Observable<WorkspaceApplicationSurfaceOutcome>;
  } | null = null;
  /** Emits on every navigation start and on teardown; releases work begun before it. */
  private readonly navigationStarts = new Subject<void>();
  /** Drops the dialog still loading when the same flow is asked for another account or device. */
  private readonly replaced = new Subject<void>();

  /** A trust flow (unlock or verify) is open as a dialog; a late redirect waits for it. */
  readonly trustDialogOpen = computed(() =>
    this.active().some(({ surface }) => surface.kind === 'trust'),
  );

  /** Application Runtime owns navigation observation and Back registration. */
  run(): Observable<void> {
    return new Observable((subscriber) => {
      const navigation = this.router.events
        .pipe(filter((event) => event instanceof NavigationStart))
        .subscribe({
          next: () => {
            this.navigationStarts.next();
            subscriber.next();
          },
          error: (error: unknown) => subscriber.error(error),
        });
      const unregister = this.back.register({
        surface: () => {
          const active = this.active().at(-1);
          return active
            ? ({ layer: 'application', surface: active.surface } as const)
            : null;
        },
        dismiss: (surface) => this.dismiss(surface),
        ownsTopmostOverlay: () => {
          const active = this.active().at(-1);
          return active ? this.dialog.isTopmost(active.ref) : false;
        },
      });
      return () => {
        this.navigationStarts.next();
        navigation.unsubscribe();
        unregister();
        this.closeDialogs();
        this.active.set([]);
        this.pending = null;
      };
    });
  }

  present(
    request: WorkspaceApplicationSurfaceRequest,
  ): Observable<WorkspaceApplicationSurfaceOutcome> {
    return defer(() => this.presentNow(request));
  }

  private presentNow(
    request: WorkspaceApplicationSurfaceRequest,
  ): Observable<WorkspaceApplicationSurfaceOutcome> {
    const { surface, context } = request;
    if (
      surface.kind === 'system-status' ||
      surface.kind === 'account-menu' ||
      !this.ownerIsActive(request) ||
      !this.canPresentOverActive(request)
    ) {
      return of({ kind: 'unavailable', surface });
    }
    if (surface.kind === 'settings') {
      // Every host opens Settings as a modal surface; the surface service picks a sheet or a
      // centred dialog. Direct `/settings` links still render the routed page.
      if (!this.settingsLoader) {
        return this.navigate(request);
      }
      return this.presentDialog(request, this.settingsLoader, true, {
        inputs: {
          ...(surface.section ? { initialSection: surface.section } : {}),
          ...(surface.part ? { initialPart: surface.part } : {}),
          ...(context?.sourceRoomId
            ? { initialSource: context.sourceRoomId }
            : {}),
        },
        ariaLabel: this.transloco.translate('surface.settings'),
        autoFocus: '[data-settings-autofocus]',
        detents: ['medium', 'large'],
      });
    }
    if (surface.kind === 'server-admin' && this.isShowingAdmin()) {
      if (this.isShowingAdminOf(surface)) {
        // Settings was opened from the area itself: closing it is all that is left to do.
        this.closeDialogs();
        return of({ kind: 'presented', surface });
      }
      return from(this.replaceAdminArea(surface));
    }
    if (surface.kind === 'server-admin' || surface.flow === 'setup') {
      return this.navigate(request);
    }
    const load = this.encryptionLoader(surface.flow);
    if (load && (context?.placement === 'nested' || matchesQuery(MD_QUERY))) {
      return this.presentDialog(request, load, false, {
        inputs: {
          asModal: true,
          ...(context?.offerReset ? { offerReset: true } : {}),
          ...(surface.flow === 'unlock' && context?.accountId
            ? { requestedAccountId: context.accountId }
            : {}),
          ...(surface.flow === 'verify' && this.canOpenSecuritySettings(request)
            ? { canOpenSecuritySettings: true }
            : {}),
          ...(surface.flow === 'verify' && context?.deviceId
            ? { deviceId: context.deviceId }
            : {}),
        },
        disableClose: true,
      });
    }
    if (context?.placement === 'nested') {
      this.showOpenFailure(surface);
      return of({ kind: 'unavailable', surface });
    }
    return this.navigate(request);
  }

  private presentDialog(
    request: WorkspaceApplicationSurfaceRequest,
    load: ApplicationDialogLoader,
    dismissible: boolean,
    options: Parameters<TrnSurfaceService['open']>[1],
  ): Observable<WorkspaceApplicationSurfaceOutcome> {
    const unavailable = {
      kind: 'unavailable',
      surface: request.surface,
    } as const;
    if (this.pending) {
      const { request: pending, command } = this.pending;
      if (!sameWorkspaceApplicationSurface(pending.surface, request.surface)) {
        return of(unavailable);
      }
      if (sameTarget(pending, request)) {
        return command;
      }
      this.replaced.next();
    }
    const task = defer(load).pipe(
      switchMap((component) =>
        defer(() => {
          if (
            !this.ownerIsActive(request) ||
            !this.canPresentOverActive(request)
          ) {
            return of(unavailable);
          }
          const ref = this.dialog.open(component, {
            ...options,
          });
          this.active.update((active) => [
            ...active,
            { surface: request.surface, ref, dismissible },
          ]);
          ref.closed
            .pipe(
              take(1),
              finalize(() => {
                this.active.update((active) =>
                  active.filter((dialog) => dialog.ref !== ref),
                );
              }),
            )
            .subscribe();
          ref.closed
            .pipe(
              take(1),
              takeUntil(this.navigationStarts),
              switchMap((result) => {
                const next = this.followUp(request, result);
                return next ? this.present(next) : of(null);
              }),
            )
            .subscribe((outcome) => {
              if (outcome?.kind !== 'presented') this.restoreOwner(request);
            });
          return of({ kind: 'presented', surface: request.surface } as const);
        }),
      ),
      catchError(() => {
        if (this.ownerIsActive(request)) {
          this.showOpenFailure(request.surface);
          this.restoreOwner(request);
        }
        return of(unavailable);
      }),
      takeUntil(merge(this.navigationStarts, this.replaced)),
      defaultIfEmpty(unavailable),
      finalize(() => {
        if (this.pending?.command === task) this.pending = null;
      }),
      shareReplay({ bufferSize: 1, refCount: false }),
    );
    this.pending = { request, command: task };
    return task;
  }

  private navigate(
    request: WorkspaceApplicationSurfaceRequest,
  ): Observable<WorkspaceApplicationSurfaceOutcome> {
    const returnTo = request.context?.returnTo;
    const queryParams = {
      ...(returnTo ? { returnTo: routeFor(returnTo) } : {}),
      ...(request.surface.kind === 'trust' &&
      request.surface.flow === 'unlock' &&
      request.context?.offerReset
        ? { reset: '1' }
        : {}),
      ...(request.surface.kind === 'trust' &&
      request.surface.flow !== 'verify' &&
      request.context?.accountId
        ? { account: request.context.accountId }
        : {}),
      ...(request.surface.kind === 'trust' &&
      request.surface.flow === 'verify' &&
      request.context?.deviceId
        ? { device: request.context.deviceId }
        : {}),
      ...(request.surface.kind === 'server-admin' && request.surface.accountId
        ? { account: request.surface.accountId }
        : {}),
    };
    return from(
      this.router.navigate([routeFor(request.surface)], {
        ...(Object.keys(queryParams).length > 0 ? { queryParams } : {}),
        ...(request.surface.kind === 'settings' && request.surface.part
          ? { fragment: request.surface.part }
          : {}),
        ...(request.surface.kind === 'server-admin'
          ? {
              state: {
                [SERVER_ADMIN_HISTORY]: {
                  depth: 0,
                  cold: false,
                } satisfies ServerAdminHistory,
              },
            }
          : {}),
      }),
    ).pipe(
      tap((accepted) => {
        // Settings asked from a dialog: left open, it would cover the page just reached.
        if (accepted) this.closeDialogs();
      }),
      map((accepted) => ({
        kind: accepted ? ('presented' as const) : ('unavailable' as const),
        surface: request.surface,
      })),
    );
  }

  private isShowingAdmin(): boolean {
    const { root } = this.router.parseUrl(this.router.url);
    return root.children['primary']?.segments[0]?.path === 'admin';
  }

  private isShowingAdminOf({
    accountId,
    section,
  }: ServerAdminSurface): boolean {
    const { queryParamMap } = this.router.parseUrl(this.router.url);
    return section === null && queryParamMap.get('account') === accountId;
  }

  /**
   * A promise, as it must finish without its subscriber: on a phone the step back in history
   * can take away the Settings section that asked.
   */
  private async replaceAdminArea(
    surface: ServerAdminSurface,
  ): Promise<WorkspaceApplicationSurfaceOutcome> {
    const accepted = await this.serverAdminHistory.replaceArea(
      surface.section,
      surface.accountId,
    );
    if (accepted) this.closeDialogs();
    return { kind: accepted ? 'presented' : 'unavailable', surface };
  }

  private closeDialogs(): void {
    for (const active of this.active()) active.ref.close();
  }

  private dismiss(
    surface: WorkspaceSurface,
  ): Observable<'dismissed' | 'blocked'> {
    return defer(() => {
      const active = this.active().at(-1);
      if (
        surface.layer !== 'application' ||
        !active ||
        !sameWorkspaceApplicationSurface(active.surface, surface.surface) ||
        !active.dismissible
      ) {
        return of('blocked' as const);
      }
      active.ref.close();
      return of('dismissed' as const);
    });
  }

  private canPresentOverActive(
    request: WorkspaceApplicationSurfaceRequest,
  ): boolean {
    const active = this.active();
    if (active.length === 0) return true;
    const owner = active.at(-1)?.surface;
    return (
      active.length === 1 &&
      owner?.kind === 'settings' &&
      (request.surface.kind === 'server-admin' ||
        (request.surface.kind === 'trust' &&
          request.context?.placement === 'nested'))
    );
  }

  private encryptionLoader(
    flow: EncryptionDialogKind,
  ): (() => Observable<Type<unknown>>) | undefined {
    return this.encryptionLoaders?.[flow];
  }

  /**
   * Settings beneath a trust dialog: the Settings dialog it is nested over, or the routed
   * Settings page it returns to at desktop width.
   */
  private settingsOwner(
    request: WorkspaceApplicationSurfaceRequest,
  ): { readonly section: string | null } | null {
    const returnTo = request.context?.returnTo;
    if (returnTo?.kind === 'settings') return returnTo;
    return request.context?.placement === 'nested' ? { section: null } : null;
  }

  /**
   * Whether closing a trust dialog can land in Security settings: it opens Settings there
   * from the top level, and returns there when Security is already beneath. Over another
   * Settings section closing would land there instead, so the dialog must not offer it.
   */
  private canOpenSecuritySettings(
    request: WorkspaceApplicationSurfaceRequest,
  ): boolean {
    const owner = this.settingsOwner(request);
    return owner === null || owner.section === 'security';
  }

  /**
   * The surface a trust dialog's close result asks for next. Trust pages cannot open
   * Settings themselves (the capability does not depend on Workspace), so they close with
   * a `TrustDialogResult` and this maps it. With Settings beneath, closing already
   * returns there.
   */
  private followUp(
    request: WorkspaceApplicationSurfaceRequest,
    result: unknown,
  ): WorkspaceApplicationSurfaceRequest | null {
    if (
      request.surface.kind !== 'trust' ||
      !isTrustDialogResult(result) ||
      this.settingsOwner(request) !== null
    ) {
      return null;
    }
    const restoreFocus = request.context?.restoreFocus;
    return {
      surface: { kind: 'settings', section: 'security' },
      ...(restoreFocus ? { context: { restoreFocus } } : {}),
    };
  }

  private ownerIsActive(request: WorkspaceApplicationSurfaceRequest): boolean {
    try {
      return request.context?.ownerActive?.() ?? true;
    } catch {
      return false;
    }
  }

  private restoreOwner(request: WorkspaceApplicationSurfaceRequest): void {
    if (request.context?.restoreFocus) {
      queueMicrotask(request.context.restoreFocus);
    }
  }

  private showOpenFailure(surface: WorkspaceApplicationSurface): void {
    this.toast.show(
      this.transloco.translate(
        surface.kind === 'settings'
          ? 'surface.settingsOpenFailed'
          : 'surface.encryptionOpenFailed',
      ),
      { duration: 5000, variant: 'danger' },
    );
  }
}
