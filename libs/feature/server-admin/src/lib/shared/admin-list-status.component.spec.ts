import { Component, inject } from '@angular/core';
import {
  ServerAdminError,
  type AdminPage,
} from '@trinity/data-access/server-admin';
import { provideI18nTesting } from '@trinity/runtime/i18n-testing';
import { render, screen } from '@trinity/testing';
import { Subject } from 'rxjs';
import { describe, expect, it } from 'vitest';
import { AdminListStatusComponent } from './admin-list-status.component';
import { KeepListFocusDirective } from './keep-list-focus.directive';
import { PagedList } from './paged-list';

/** Records what a list asks for; the test answers it. */
class Requests {
  readonly sent: {
    readonly from: string | null;
    readonly answer$: Subject<AdminPage<string>>;
  }[] = [];
}

@Component({
  template: `
    <div tabindex="0" data-testid="results" [trnKeepListFocus]="list">
      @if (list.items().length) {
        <ul>
          @for (name of list.items(); track name) {
            <li>
              <button>{{ name }}</button>
            </li>
          }
        </ul>
      }
      <trn-server-admin-list-status
        [list]="list"
        section="rooms"
        icon="hash"
        [failure]="isFailed() ? 'That failed.' : null"
      />
    </div>
  `,
  imports: [AdminListStatusComponent, KeepListFocusDirective],
})
class ListComponent {
  private readonly requests = inject(Requests);
  readonly list = new PagedList<string>(
    (from) => {
      const answer$ = new Subject<AdminPage<string>>();
      this.requests.sent.push({ from, answer$ });
      return answer$;
    },
    (name) => name,
  );

  protected isFailed(): boolean {
    const error = this.list.error();
    return error !== null && !(error instanceof ServerAdminError);
  }
}

async function openList() {
  const { fixture } = await render(ListComponent, {
    providers: [provideI18nTesting(['common', 'serverAdmin']), Requests],
  });
  const { sent } = fixture.debugElement.injector.get(Requests);
  const { list } = fixture.componentInstance;
  list.reload();
  await fixture.whenStable();
  const last = () => sent[sent.length - 1].answer$;
  return {
    list,
    askedFrom: () => sent.map(({ from }) => from),
    answer: async (next: string | null, ...items: string[]) => {
      last().next({ items, next });
      await fixture.whenStable();
    },
    fail: async (error: unknown = new Error('x')) => {
      last().error(error);
      await fixture.whenStable();
    },
    press: async (name: string) => {
      const button = screen.getByRole('button', { name });
      button.focus();
      button.click();
      await fixture.whenStable();
      return button;
    },
    settle: () => fixture.whenStable(),
  };
}

const button = (name: string) => screen.queryByRole('button', { name });
const row = (name: string) => screen.getByRole('button', { name });

describe('AdminListStatusComponent', () => {
  it('says that it loads, and then that there is nothing', async () => {
    const { answer } = await openList();
    expect(screen.getByRole('status')).toHaveTextContent('Loading rooms…');
    expect(button('Load more')).toBeNull();

    await answer(null);

    expect(screen.getByTestId('server-admin-rooms-empty')).toHaveTextContent(
      'No rooms found',
    );
  });

  it('says that the server has no such list', async () => {
    const { fail } = await openList();

    await fail(new ServerAdminError('unsupported'));

    expect(screen.getByRole('status')).toHaveTextContent(
      "This server doesn't offer a list of rooms.",
    );
    expect(screen.queryByRole('button')).toBeNull();
  });

  describe('Load more without a row so far', () => {
    it('keeps its place and focus while it loads and finds nothing again', async () => {
      const { askedFrom, answer, press } = await openList();
      await answer('250');
      expect(screen.getByText('Nothing found so far')).toBeVisible();
      expect(screen.queryByRole('status')).toBeNull();

      const more = await press('Load more');
      expect(more).toHaveFocus();
      expect(more).toHaveAttribute('aria-disabled', 'true');
      expect(screen.getByRole('status')).toHaveTextContent('Loading rooms…');
      more.click();
      expect(askedFrom()).toEqual([null, '250']);

      await answer('500');
      expect(button('Load more')).toBe(more);
      expect(more).toHaveFocus();
      expect(more).not.toHaveAttribute('aria-disabled');
      expect(screen.getByText('Nothing found so far')).toBeVisible();
    });

    it('moves focus to the first row it finds', async () => {
      const { answer, press } = await openList();
      await answer('250');

      await press('Load more');
      await answer(null, 'Lounge', 'Garden');

      expect(row('Lounge')).toHaveFocus();
    });

    it('leads to Try again when it fails, which asks for the same page', async () => {
      const { askedFrom, answer, fail, press } = await openList();
      await answer('250');
      await press('Load more');
      await fail();
      expect(screen.getByRole('alert')).toHaveTextContent('That failed.');

      await press('Try again');

      expect(askedFrom()).toEqual([null, '250', '250']);
    });
  });

  it('asks for the same page again after a failure below rows, which stay', async () => {
    const { askedFrom, answer, fail, press } = await openList();
    await answer('50', 'Lounge');
    const more = await press('Load more');
    await fail();
    expect(screen.getByRole('alert')).toHaveTextContent('That failed.');
    expect(row('Lounge')).toBeVisible();
    expect(more).toHaveFocus();

    await press('Load more');
    expect(askedFrom()).toEqual([null, '50', '50']);
    await answer(null, 'Garden');

    expect(row('Lounge')).toBeVisible();
    expect(row('Garden')).toHaveFocus();
  });

  it('keeps Load more unavailable while other rows are on their way', async () => {
    const { list, askedFrom, answer, settle } = await openList();
    await answer('50', 'Lounge');

    list.reload({ keepItems: true });
    await settle();

    expect(row('Lounge')).toBeVisible();
    expect(button('Load more')).toHaveAttribute('aria-disabled', 'true');
    button('Load more')!.click();
    expect(askedFrom()).toEqual([null, null]);
  });

  it('moves focus from a row that is replaced to the first new one', async () => {
    const { list, answer, settle } = await openList();
    await answer(null, 'Lounge', 'Garden');
    row('Garden').focus();

    list.reload({ keepItems: true });
    await settle();
    expect(row('Garden')).toHaveFocus();
    await answer(null, 'Cellar', 'Attic', 'Hall');

    expect(row('Cellar')).toHaveFocus();
  });

  it.each([
    ['the next one', 'Garden', 'Hall'],
    ['the one before when it was the last', 'Attic', 'Hall'],
  ])('moves focus from a row that is gone to %s', async (_case, gone, next) => {
    const { list, answer, settle } = await openList();
    await answer(null, 'Lounge', 'Garden', 'Hall', 'Attic');
    row(gone).focus();

    list.remove(gone);
    await settle();

    expect(row(next)).toHaveFocus();
  });
});
