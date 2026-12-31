import { TestBed } from '@angular/core/testing';
import { firstValueFrom, of, throwError, type Observable } from 'rxjs';
import { afterEach, describe, expect, it } from 'vitest';
import { BUILD_INFO } from '../build-info';
import {
  BUG_REPORT_ACCOUNT_SOURCE,
  BugReportFactsService,
  type BugReportAccount,
  type BugReportFacts,
} from './bug-report';

function readFacts(
  accounts?: () => Observable<readonly BugReportAccount[]>,
): Promise<BugReportFacts> {
  TestBed.configureTestingModule({
    providers: [
      {
        provide: BUILD_INFO,
        useValue: { version: '1.2.3', commit: 'abc1234', builtAt: '' },
      },
      ...(accounts
        ? [{ provide: BUG_REPORT_ACCOUNT_SOURCE, useValue: { accounts } }]
        : []),
    ],
  });
  return firstValueFrom(TestBed.inject(BugReportFactsService).facts());
}

describe('BugReportFactsService', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('names the build, the platform and each homeserver’s software once', async () => {
    const synapse = {
      software: { name: 'Synapse', version: '1.140.0' },
      syncStarts: [],
    };

    expect(
      await readFacts(() =>
        of([synapse, { software: null, syncStarts: [] }, synapse]),
      ),
    ).toEqual({
      version: 'Trinity Chat v1.2.3 · abc1234',
      platform: expect.any(String),
      homeservers: ['Synapse 1.140.0'],
      syncStarts: [],
    });
  });

  it('formats sync starts per account', async () => {
    const start = (
      startedAt: number,
      mode: string,
      msToFirstRooms: number | null,
      msToFirstServerResponse: number | null,
    ) => ({ startedAt, mode, msToFirstRooms, msToFirstServerResponse });
    const account = (syncStarts: BugReportAccount['syncStarts']) => ({
      software: null,
      syncStarts,
    });

    expect(
      (
        await readFacts(() =>
          of([
            account([
              start(1, 'classic', null, 1400),
              start(2, 'sliding-resumed', 120, 900),
            ]),
            account([]),
          ]),
        )
      ).syncStarts,
    ).toEqual(['sliding-resumed 120/900 ms, classic –/1400 ms']);
  });

  it('reports only the newest five starts of an account', async () => {
    const starts = Array.from({ length: 20 }, (_, i) => ({
      startedAt: i,
      mode: `start-${i}`,
      msToFirstRooms: null,
      msToFirstServerResponse: null,
    }));

    const [described] = (
      await readFacts(() => of([{ software: null, syncStarts: starts }]))
    ).syncStarts;

    expect(described.split(', ').map((s) => s.split(' ')[0])).toEqual([
      'start-19',
      'start-18',
      'start-17',
      'start-16',
      'start-15',
    ]);
  });

  it('leaves the homeservers out without an account source', async () => {
    expect((await readFacts()).homeservers).toEqual([]);
  });

  it('leaves the homeservers out when the account source fails', async () => {
    const failing = () => throwError(() => new Error('registry unreadable'));

    expect((await readFacts(failing)).homeservers).toEqual([]);
  });
});
