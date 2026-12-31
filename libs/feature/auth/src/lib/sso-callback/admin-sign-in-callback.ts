import { Location } from '@angular/common';
import { DestroyRef, computed, inject, signal } from '@angular/core';
import { Router, type ParamMap } from '@angular/router';
import {
  ADMIN_ACCESS_RECEIVER,
  AdminSignInService,
  AuthService,
  SignInTimedOutError,
  SignedInAsOtherError,
  type OidcStateStash,
} from '@trinity/data-access/auth';
import { TrnSurfaceService } from '@trinity/components/overlay';
import type { AdminGrant } from '@trinity/util/matrix';
import type { AuthMessage } from '../auth-message';
import {
  callbackErrorMessage,
  forgetRejectedClient,
  oidcGrantContext,
} from './oidc-callback';

/** Where an admin sign-in was started from. */
interface AdminOrigin {
  readonly path: string;
  readonly accountId: string | null;
}

/**
 * What the callback page does for a sign-in that asked for admin rights: it hands the access to
 * server administration and never establishes an account. Create it in an injection context.
 */
export class AdminSignInCallback {
  private readonly adminSignIn = inject(AdminSignInService);
  private readonly access = inject(ADMIN_ACCESS_RECEIVER);
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly location = inject(Location);
  private readonly surfaces = inject(TrnSurfaceService);
  private readonly destroyRef = inject(DestroyRef);
  /** The page in the history entry beneath; null on the web, where the answer loads the app. */
  private readonly beneath =
    this.router.currentNavigation()?.previousNavigation?.finalUrl?.toString() ??
    null;
  /** The step takes a moment, in which the button can be pressed again. */
  private isSteppingBack = false;

  private readonly origin = signal<AdminOrigin | null>(null);
  /** Whether the answer the page is handling is one to an admin sign-in. */
  readonly inCharge = computed(() => this.origin() !== null);

  constructor(private readonly report: (message: AuthMessage) => void) {}

  /** Takes over a callback whose state matched `stash`. */
  handle(stash: OidcStateStash, returnPath: string, params: ParamMap): void {
    const accountId = stash.expectedUserId;
    this.origin.set({ path: returnPath, accountId });
    if (params.get('error')) {
      const description = params.get('error_description');
      this.report(
        description
          ? { text: description }
          : { key: 'auth.ssoCallback.admin.failed' },
      );
      return;
    }
    const code = params.get('code');
    const context = oidcGrantContext(stash, params.get('iss'));
    if (!code || !context || !accountId) {
      // Only an expired sign-in has lost what it was started with.
      this.report({ key: 'auth.ssoCallback.admin.expired' });
      return;
    }
    // Goes on when the page is left: unsubscribing during the exchange would leave admin tokens
    // at the provider that nobody holds or revokes.
    this.adminSignIn.complete(code, context, accountId).subscribe({
      next: (grant) => this.begin(grant),
      error: (err: unknown) => {
        forgetRejectedClient(this.auth, context, err);
        this.report(messageOf(err, accountId));
      },
    });
  }

  /** Opens the admin page the sign-in was started from, as the same account. */
  returnToAdmin(): void {
    const origin = this.origin();
    if (!origin || this.isSteppingBack) return;
    const segments = origin.path === '' ? [] : origin.path.split('/');
    const page = this.router.createUrlTree(['/admin', ...segments], {
      queryParams: { account: origin.accountId },
    });
    // A step back with something open on top would close that and stay here.
    if (page.toString() === this.beneath && !this.surfaces.hasOpen()) {
      this.isSteppingBack = true;
      // Its own entry still knows what lies beneath it, which Close and Back go by.
      this.location.back();
    } else {
      void this.router.navigateByUrl(page, { replaceUrl: true });
    }
  }

  private begin(grant: AdminGrant): void {
    this.access.begin(grant);
    if (!this.destroyRef.destroyed) this.returnToAdmin();
  }
}

function messageOf(err: unknown, expected: string): AuthMessage {
  if (err instanceof SignedInAsOtherError) {
    return {
      key: 'auth.ssoCallback.admin.other',
      params: { signedIn: err.userId, expected },
    };
  }
  // The usual text warns of a new device, which an admin sign-in never adds.
  if (err instanceof SignInTimedOutError) {
    return { key: 'auth.ssoCallback.admin.failed' };
  }
  return callbackErrorMessage(err);
}
