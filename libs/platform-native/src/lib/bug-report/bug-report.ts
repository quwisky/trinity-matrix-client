import { Injectable, InjectionToken, inject } from '@angular/core';
import {
  catchError,
  defaultIfEmpty,
  defer,
  map,
  of,
  take,
  type Observable,
} from 'rxjs';
import { BUILD_INFO, type BuildInfo } from '../build-info';
import { describePlatform, readPlatformFacts } from './platform-description';

/** Where "Open bug report on GitHub" goes; null leaves the GitHub step out. */
export interface BugReportConfig {
  readonly issueRepositoryUrl: string | null;
}

export const BUG_REPORT_CONFIG = new InjectionToken<BugReportConfig>(
  'BUG_REPORT_CONFIG',
  { providedIn: 'root', factory: () => ({ issueRepositoryUrl: null }) },
);

/** How one sync start went; structurally the data-access snapshot store's record. */
export interface BugReportSyncStart {
  readonly startedAt: number;
  readonly mode: string;
  readonly msToFirstRooms: number | null;
  readonly msToFirstServerResponse: number | null;
}

/** One signed-in account as a bug report sees it: what its server runs and how its syncs started. */
export interface BugReportAccount {
  /** What the server says it runs, or null when it did not answer. */
  readonly software: { readonly name: string; readonly version: string } | null;
  /** Recorded sync starts; empty while the sliding sync switch is off or the account isn't running. */
  readonly syncStarts: readonly BugReportSyncStart[];
}

/** Supplies the signed-in accounts for a bug report; implemented by the app. */
export interface BugReportAccountSource {
  /** Active account first. Must complete. */
  accounts(): Observable<readonly BugReportAccount[]>;
}

export const BUG_REPORT_ACCOUNT_SOURCE =
  new InjectionToken<BugReportAccountSource>('BUG_REPORT_ACCOUNT_SOURCE');

/** What the GitHub form is pre-filled with. Never carries a server name. */
export interface BugReportFacts {
  readonly version: string;
  readonly platform: string;
  readonly homeservers: readonly string[];
  /** Per account with records: `<mode> <rooms|–>/<server|–> ms`, newest first, joined by `, `. */
  readonly syncStarts: readonly string[];
}

/** `Trinity Chat v0.4.0 · 261efbe9`, the shape the issue template's version field asks for. */
export function buildLabel(build: BuildInfo | null): string {
  return build?.version
    ? `Trinity Chat v${build.version} · ${build.commit || 'unknown'}`
    : 'Trinity Chat (version unknown)';
}

/** The issue form's facts: the build, the platform and each server's software, never its name. */
export function bugReportFacts(
  build: BuildInfo | null,
  platform: string,
  accounts: readonly BugReportAccount[],
): BugReportFacts {
  const homeservers = accounts.flatMap(({ software }) =>
    software ? [`${software.name} ${software.version}`] : [],
  );
  const syncStarts = accounts.flatMap(({ syncStarts: starts }) =>
    starts.length === 0 ? [] : [describeSyncStarts(starts)],
  );
  return {
    version: buildLabel(build),
    platform,
    homeservers: [...new Set(homeservers)],
    syncStarts,
  };
}

/** Starts per account in a report; the issue URL also has to fit the user's description. */
const REPORTED_STARTS = 5;

function describeSyncStarts(starts: readonly BugReportSyncStart[]): string {
  const millis = (value: number | null): string => value?.toString() ?? '–';
  return [...starts]
    .sort((a, b) => b.startedAt - a.startedAt)
    .slice(0, REPORTED_STARTS)
    .map(
      (start) =>
        `${start.mode} ${millis(start.msToFirstRooms)}/${millis(start.msToFirstServerResponse)} ms`,
    )
    .join(', ');
}

/** Reads the facts a bug report pre-fills on GitHub. */
@Injectable({ providedIn: 'root' })
export class BugReportFactsService {
  private readonly build = inject(BUILD_INFO, { optional: true });
  private readonly source = inject(BUG_REPORT_ACCOUNT_SOURCE, {
    optional: true,
  });

  /**
   * The build, this platform and each signed-in homeserver's software. Cold; never errors:
   * an account source that fails or completes empty leaves the homeservers out.
   */
  facts(): Observable<BugReportFacts> {
    return defer(() => {
      const platform = describePlatform(readPlatformFacts());
      return defer(
        () => this.source?.accounts() ?? of<readonly BugReportAccount[]>([]),
      ).pipe(
        take(1),
        defaultIfEmpty([] as readonly BugReportAccount[]),
        catchError(() => of<readonly BugReportAccount[]>([])),
        map((accounts) => bugReportFacts(this.build, platform, accounts)),
      );
    });
  }
}
