import { TestBed } from '@angular/core/testing';
import { TranslocoService } from '@jsverse/transloco';
import { TrnToastService } from '@trinity/components/overlay';
import { ExternalLinksService } from '@trinity/platform-native';
import { Subject } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { provideLinkOpenFailure } from './link-open-failure';

describe('provideLinkOpenFailure', () => {
  afterEach(() => vi.useRealTimers());

  it('says when no app could open a link, one message at a time', () => {
    vi.useFakeTimers();
    const notOpened = new Subject<void>();
    const show = vi.fn();
    TestBed.configureTestingModule({
      providers: [
        { provide: ExternalLinksService, useValue: { notOpened } },
        { provide: TrnToastService, useValue: { show } },
        {
          provide: TranslocoService,
          useValue: { translate: (key: string) => key },
        },
        provideLinkOpenFailure(),
      ],
    });
    TestBed.inject(TrnToastService);
    expect(show).not.toHaveBeenCalled();

    notOpened.next();

    expect(show).toHaveBeenCalledExactlyOnceWith('notice.linkNotOpened', {
      duration: 4000,
      variant: 'danger',
    });

    notOpened.next();
    expect(show).toHaveBeenCalledOnce();

    vi.advanceTimersByTime(4000);
    notOpened.next();
    expect(show).toHaveBeenCalledTimes(2);
  });
});
