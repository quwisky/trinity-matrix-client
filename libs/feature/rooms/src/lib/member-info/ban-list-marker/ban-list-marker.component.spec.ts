import { signal } from '@angular/core';
import {
  PolicyListsService,
  type PolicyListMatch,
} from '@trinity/data-access/room-administration';
import { render, screen } from '@trinity/testing';
import { MockProvider } from 'ng-mocks';
import { Subject } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { BanListMarkerComponent } from './ban-list-marker.component';

const MATCH: PolicyListMatch = {
  listId: '!list:lists.example',
  listName: 'Community bans',
  kind: 'user',
  entity: '@bob:hs',
  reason: 'spam',
};

async function build(
  found: PolicyListMatch | null,
  inputs: { canBan?: boolean; accountId?: string | null } = {},
) {
  const match = signal(found);
  const projection = new Subject<void>();
  const matchUser = vi.fn(() => match());
  const ban = vi.fn<(reason: string) => void>();
  const view = await render(BanListMarkerComponent, {
    inputs: { userId: '@bob:hs', ...inputs },
    on: { ban },
    providers: [
      MockProvider(PolicyListsService, {
        matchUser,
        runProjection: () => projection,
      }),
    ],
  });
  return { ...view, match, matchUser, projection, ban };
}

const marker = () => screen.queryByTestId('ban-list-marker');

describe('BanListMarkerComponent', () => {
  it('shows nothing for someone no watched list names', async () => {
    await build(null);

    expect(marker()).toBeNull();
  });

  it('names the list and its reason', async () => {
    await build(MATCH);

    expect(screen.getByTestId('ban-list-marker-text').textContent).toBe(
      'On ban list: Community bans — spam',
    );
    expect(
      screen.getByText(
        'From a list you watch. Trinity Chat has not checked it and does nothing on its own.',
      ),
    ).toBeVisible();
  });

  it('leaves the reason out when the list gave none, and names an unnamed list by its ID', async () => {
    await build({ ...MATCH, listName: null, reason: null });

    expect(screen.getByTestId('ban-list-marker-text').textContent).toBe(
      'On ban list: !list:lists.example',
    );
  });

  it("says when it is the member's server that is listed", async () => {
    await build({ ...MATCH, kind: 'server', entity: 'hs' });

    expect(screen.getByTestId('ban-list-marker-text').textContent).toBe(
      'Their server is on ban list: Community bans — spam',
    );
  });

  it('shows a reason that looks like markup as plain text', async () => {
    const { container } = await build({
      ...MATCH,
      reason: '<img src=x onerror=alert(1)> <b>bold</b>',
    });

    expect(container.querySelector('img, b')).toBeNull();
    expect(screen.getByTestId('ban-list-marker-text').textContent).toContain(
      '<img src=x onerror=alert(1)> <b>bold</b>',
    );
  });

  it("asks for the lists of the account the member's room belongs to", async () => {
    const { matchUser } = await build(MATCH, { accountId: '@other:hs' });

    expect(matchUser).toHaveBeenCalledWith('@bob:hs', '@other:hs');
  });

  it('offers no ban to someone who cannot ban here', async () => {
    await build(MATCH);

    expect(screen.queryByRole('button')).toBeNull();
  });

  it('offers the ban with the reason to someone who can, and does nothing until asked', async () => {
    const { ban } = await build(MATCH, { canBan: true });
    expect(ban).not.toHaveBeenCalled();

    screen.getByRole('button', { name: 'Ban…' }).click();

    expect(ban).toHaveBeenCalledExactlyOnceWith('spam');
  });

  it('follows the lists: appears when a rule arrives and goes when it is removed', async () => {
    const { match, fixture } = await build(null);

    match.set(MATCH);
    fixture.detectChanges();
    expect(marker()).not.toBeNull();

    match.set(null);
    fixture.detectChanges();
    expect(marker()).toBeNull();
  });

  it('holds the lists projection while shown', async () => {
    const { projection, fixture } = await build(MATCH);
    expect(projection.observed).toBe(true);

    fixture.destroy();
    expect(projection.observed).toBe(false);
  });
});
