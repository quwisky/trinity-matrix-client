import { TestBed } from '@angular/core/testing';
import { MockProvider } from 'ng-mocks';
import {
  lastValueFrom,
  type Observable,
  of,
  switchMap,
  tap,
  throwError,
} from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import {
  TrnSurfaceService,
  TrnToastService,
} from '@trinity/components/overlay';
import { TimelineActionsService } from '@trinity/data-access/timeline';
import { CreatePollService } from './create-poll.service';
import { type NewPoll } from './create-poll-dialog.component';

function setup(
  result: NewPoll | null,
  createResult: Observable<void> = of(undefined),
) {
  const openAndWait$ = vi.fn(() => of(result));
  const written = vi.fn();
  const createPoll: TimelineActionsService['createPoll'] = (poll) =>
    poll.pipe(
      tap(written),
      switchMap(() => createResult),
    );
  const show = vi.fn();
  TestBed.configureTestingModule({
    providers: [
      CreatePollService,
      MockProvider(TrnSurfaceService, {
        openAndWait$: openAndWait$ as TrnSurfaceService['openAndWait$'],
      }),
      MockProvider(TimelineActionsService, { createPoll }),
      MockProvider(TrnToastService, { show }),
    ],
  });
  return {
    svc: TestBed.inject(CreatePollService),
    written,
    openAndWait$,
    show,
  };
}

describe('CreatePollService', () => {
  it('creates the poll returned by the dialog', async () => {
    const { svc, written, openAndWait$ } = setup({
      question: 'Best fruit?',
      options: ['Apple', 'Pear'],
      maxSelections: 2,
    });
    await lastValueFrom(svc.open$());
    expect(openAndWait$).toHaveBeenCalledWith(
      expect.any(Function),
      expect.objectContaining({
        autoFocus: '[data-testid=poll-question]',
      }),
    );
    expect(written).toHaveBeenCalledExactlyOnceWith({
      question: 'Best fruit?',
      options: ['Apple', 'Pear'],
      maxSelections: 2,
    });
  });

  it('hands on no poll when the dialog is cancelled', async () => {
    const { svc, written } = setup(null);
    await lastValueFrom(svc.open$());
    expect(written).toHaveBeenCalledExactlyOnceWith(null);
  });

  it('toasts when creating the poll fails', async () => {
    const { svc, show } = setup(
      { question: 'Q', options: ['A', 'B'], maxSelections: 1 },
      throwError(() => new Error('boom')),
    );
    await lastValueFrom(svc.open$(), { defaultValue: undefined });
    expect(show).toHaveBeenCalledWith(
      'Could not create the poll.',
      expect.objectContaining({ variant: 'danger' }),
    );
  });
});
