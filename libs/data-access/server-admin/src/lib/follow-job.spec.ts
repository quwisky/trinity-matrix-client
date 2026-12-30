import { firstValueFrom, of, toArray } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { followJob } from './follow-job';

describe('followJob', () => {
  afterEach(() => void vi.useRealTimers());

  it('ends on an answer of any kind other than running', async () => {
    vi.useFakeTimers();
    const seen = firstValueFrom(
      followJob(() => of({ kind: 'anything' })).pipe(toArray()),
    );

    vi.advanceTimersByTime(2000);

    expect(await seen).toEqual([{ kind: 'running' }, { kind: 'anything' }]);
  });
});
