import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  input,
  linkedSignal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed, toObservable } from '@angular/core/rxjs-interop';
import { TranslocoDirective } from '@jsverse/transloco';
import { TrnActionAvailability, TrnButton } from '@trinity/components/controls';
import { TrnSurfaceService } from '@trinity/components/overlay';
import {
  AdminSignInService,
  type AdminSignInPage,
} from '@trinity/data-access/auth';
import { serverNameOfUserId } from '@trinity/data-access/room-administration';
import { ServerAdminSessionsService } from '@trinity/data-access/server-admin';
import { reportMatrixRequestFailure } from '@trinity/util/matrix';
import {
  EMPTY,
  Observable,
  Subject,
  catchError,
  exhaustMap,
  switchMap,
  tap,
} from 'rxjs';
import { ServerAdminNavigation } from '../server-admin-navigation';

/** How far the sign-in has got. */
interface Attempt {
  readonly isRunning: boolean;
  readonly hasFailed: boolean;
  /** On another site than the server, so it opens only once that is confirmed. */
  readonly page: AdminSignInPage | null;
}

const NOT_STARTED: Attempt = { isRunning: false, hasFailed: false, page: null };

/** Why an account needs a separate sign-in to manage its server, and the button for it. */
@Component({
  selector: 'trn-server-admin-sign-in',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './admin-sign-in.component.html',
  host: { class: 'block' },
  imports: [TranslocoDirective, TrnActionAvailability, TrnButton],
})
export class AdminSignInComponent {
  private readonly adminSignIn = inject(AdminSignInService);
  private readonly sessions = inject(ServerAdminSessionsService);
  private readonly nav = inject(ServerAdminNavigation);
  private readonly dialogs = inject(TrnSurfaceService);
  private readonly injector = inject(Injector);
  private readonly notice = viewChild<ElementRef<HTMLElement>>('notice');

  protected readonly pressed$ = new Subject<void>();
  protected readonly attempt = linkedSignal<string, Attempt>({
    source: () => this.accountId(),
    computation: () => NOT_STARTED,
  });
  protected readonly server = computed(() =>
    serverNameOfUserId(this.accountId()),
  );
  /** Whether it was the server that ended an earlier access. */
  protected readonly isEnded = computed(() =>
    this.sessions.endedByServer().has(this.accountId()),
  );

  readonly accountId = input.required<string>();

  constructor() {
    toObservable(this.accountId)
      .pipe(
        switchMap((accountId) =>
          this.pressed$.pipe(exhaustMap(() => this.signIn(accountId))),
        ),
        takeUntilDestroyed(),
      )
      .subscribe();
  }

  private signIn(accountId: string): Observable<unknown> {
    const { page } = this.attempt();
    this.attempt.set({ isRunning: true, hasFailed: false, page });
    return (page ? this.open(page) : this.findAndOpen(accountId)).pipe(
      catchError((error: unknown) => {
        reportMatrixRequestFailure('open the admin sign-in page', error);
        this.attempt.set({ ...NOT_STARTED, hasFailed: true });
        return EMPTY;
      }),
    );
  }

  private findAndOpen(accountId: string): Observable<unknown> {
    return this.adminSignIn
      .find(accountId)
      .pipe(
        switchMap((page) =>
          page.outside ? this.askFirst(page) : this.open(page),
        ),
      );
  }

  private askFirst(page: AdminSignInPage): Observable<never> {
    this.attempt.set({ ...NOT_STARTED, page });
    afterNextRender(
      () => {
        if (!this.dialogs.openState()) this.notice()?.nativeElement.focus();
      },
      { injector: this.injector },
    );
    return EMPTY;
  }

  /** Also completes when the person closed the page without signing in. */
  private open(page: AdminSignInPage): Observable<void> {
    return this.adminSignIn
      .open(page, this.nav.path())
      .pipe(tap({ complete: () => this.attempt.set(NOT_STARTED) }));
  }
}
